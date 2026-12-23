// lib/warranty/tickets.js — W1: warranty ticket queries. Every change and its history row share a transaction.
// Nothing here is ever deleted, and stock, workorders, deliveries, customers and the website are only ever read.
import { TicketRefused, checkExpected, cleanNew, planUpdate, ticketNumber, NOTE_KINDS } from './rules.js';
import { queueAssigned } from './emails.js';
import { isWorkshopRestricted } from '../workshopAccess.js';

const LIST_LIMIT = 300;
const URGENT_FIRST = `CASE t.priority WHEN 'Urgent' THEN 0 WHEN 'High' THEN 1 ELSE 2 END`;
const WEBSITE_LOGIN = 'WB'; // the website's own login, not a person
export const two = (v) => String(v || '').trim().toUpperCase().slice(0, 2) || null;
export const toId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null; };
const like = (s) => `%${String(s).replace(/[\\%_]/g, '\\$&')}%`;

export async function warrantyReady(client) {
  const r = await client.query(`/* w1:ready */ SELECT to_regclass('public.warranty_tickets') IS NOT NULL AS ready`);
  return r.rows?.[0]?.ready === true;
}

export async function inTransaction(client, fn) {
  await client.query('BEGIN');
  try {
    const out = await fn();
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* the connection is already gone */ }
    throw err;
  }
}

export async function addEvents(client, ticketId, userId, events) {
  for (const e of events) {
    await client.query(
      `/* w1:event */ INSERT INTO warranty_ticket_events (ticket_id, kind, body, old_value, new_value, user_id) VALUES ($1, $2, $3, $4, $5, $6)`,
      [ticketId, e.kind, e.body ?? null, e.old_value ?? null, e.new_value ?? null, two(userId)]
    );
  }
}

/** Office logins a ticket can be assigned to (everyone except workshop logins and the website's login). */
export async function listPeople(client) {
  const { rows } = await client.query(
    `/* w1:people */ SELECT u.id, u.name, u.access::text AS access, COALESCE(array_agg(r.role) FILTER (WHERE r.role IS NOT NULL), '{}') AS roles
       FROM users u LEFT JOIN user_roles r ON r.user_id = u.id GROUP BY u.id, u.name, u.access ORDER BY u.name`
  );
  return rows
    .filter((u) => u.id !== WEBSITE_LOGIN && !isWorkshopRestricted({ id: u.id, roles: u.roles.length ? u.roles : [u.access] }))
    .map(({ id, name }) => ({ id, name }));
}
async function checkAssignee(client, id) {
  if (id && !(await listPeople(client)).some((p) => p.id === id)) throw new TicketRefused(400, 'Tickets can only be assigned to an office login');
}

// --- finding the order ------------------------------------------------------------------------

/** Workorders by invoice number, workorder number or customer name (newest first). */
export async function findOrders(client, q) {
  const s = String(q || '').trim().replace(/^#/, '');
  if (s.length < 2) return [];
  const { rows } = await client.query(
    `/* w1:find-order */ SELECT w.workorder_id, w.invoice_id, w.status::text AS status, w.date_created, c.name AS customer_name,
            (SELECT string_agg(trim_scale(wi.quantity)::text || ' × ' || COALESCE(NULLIF(wi.custom_description, ''), p.name, wi.product_id), ', ' ORDER BY wi.workorder_items_id)
               FROM workorder_items wi LEFT JOIN product p ON p.sku = wi.product_id
              WHERE wi.workorder_id = w.workorder_id AND wi.status::text <> 'Canceled') AS items_text
       FROM workorder w LEFT JOIN customers c ON c.id = w.customer_id
      WHERE w.invoice_id ILIKE $1 OR c.name ILIKE $1 OR w.workorder_id::text = $2
      ORDER BY (w.invoice_id = $2) DESC, w.date_created DESC LIMIT 20`,
    [like(s), s]
  );
  return rows;
}

/** Everything a ticket copies from an order. No prices. */
export async function loadOrder(client, workorderId) {
  const id = toId(workorderId);
  if (!id) return null;
  const { rows } = await client.query(
    `/* w1:order */ SELECT w.workorder_id, w.invoice_id, w.status::text AS status, w.date_created, w.salesperson, w.customer_id,
            c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.address AS customer_address
       FROM workorder w LEFT JOIN customers c ON c.id = w.customer_id WHERE w.workorder_id = $1`,
    [id]
  );
  if (!rows.length) return null;
  const deliveries = await client.query(
    `/* w1:deliveries */ SELECT delivery_date::text AS delivery_date, delivery_status::text AS status, delivery_suburb, delivery_state::text AS delivery_state
       FROM delivery WHERE workorder_id = $1 ORDER BY delivery_date NULLS LAST, delivery_id`,
    [id]
  );
  const items = await client.query(
    `/* w1:order-items */ SELECT wi.workorder_items_id, CASE WHEN wi.is_custom THEN NULL ELSE wi.product_id END AS sku,
            COALESCE(NULLIF(wi.custom_description, ''), p.name, wi.product_id) AS name, wi.condition::text AS condition,
            wi.quantity::float AS quantity, wi.item_sn AS serial_number,
            COALESCE((SELECT json_agg(json_build_object('lot_number', l.lot_number, 'serial_number', l.serial_number) ORDER BY l.lot_number)
                        FROM product_lots l WHERE l.workorder_items_id = wi.workorder_items_id AND l.status::text <> 'Void'), '[]'::json) AS lots,
            COALESCE((SELECT json_agg(DISTINCT t.ticket_id) FROM warranty_ticket_items i JOIN warranty_tickets t ON t.ticket_id = i.ticket_id
                       WHERE i.workorder_items_id = wi.workorder_items_id AND t.status <> 'Resolved'), '[]'::json) AS open_tickets
       FROM workorder_items wi LEFT JOIN product p ON p.sku = wi.product_id
      WHERE wi.workorder_id = $1 AND wi.status::text <> 'Canceled' ORDER BY wi.workorder_items_id`,
    [id]
  );
  return {
    ...rows[0], deliveries: deliveries.rows,
    items: items.rows.map((i) => ({ ...i, open_tickets: i.open_tickets.map((t) => ({ ticket_id: t, number: ticketNumber(t) })) })),
  };
}

// --- reading ------------------------------------------------------------------------------------

const VIEWS = {
  mine: `t.status <> 'Resolved' AND t.assigned_to = $1`,
  unassigned: `t.status <> 'Resolved' AND t.assigned_to IS NULL`,
  urgent: `t.status <> 'Resolved' AND t.priority = 'Urgent'`,
  open: `t.status <> 'Resolved'`,
  resolved: `t.status = 'Resolved'`,
};
const ROW = `t.ticket_id, t.title, t.status, t.priority, t.coverage, t.contact_name, t.workorder_id,
  COALESCE(w.invoice_id, t.invoice_ref) AS invoice, t.assigned_to, u.name AS assigned_name, t.created_at, t.resolved_at,
  (SELECT string_agg(trim_scale(i.quantity)::text || ' × ' || i.name, ', ' ORDER BY i.id) FROM warranty_ticket_items i WHERE i.ticket_id = t.ticket_id) AS items_text`;
const FROM = `FROM warranty_tickets t LEFT JOIN workorder w ON w.workorder_id = t.workorder_id LEFT JOIN users u ON u.id = t.assigned_to`;
const numbered = (r) => ({ ...r, number: ticketNumber(r.ticket_id) });

export async function counts(client, userId) {
  const { rows } = await client.query(
    `/* w1:counts */ SELECT COUNT(*) FILTER (WHERE assigned_to = $1)::int AS mine,
            COUNT(*) FILTER (WHERE assigned_to = $1 AND priority = 'Urgent')::int AS mine_urgent,
            COUNT(*) FILTER (WHERE assigned_to IS NULL)::int AS unassigned,
            COUNT(*) FILTER (WHERE priority = 'Urgent')::int AS urgent, COUNT(*)::int AS open
       FROM warranty_tickets WHERE status <> 'Resolved'`,
    [two(userId)]
  );
  return rows[0];
}

/** A view, or — with a search — every ticket that matches, resolved ones included. */
export async function listTickets(client, { view = 'mine', q = '', userId }) {
  const s = String(q || '').trim().replace(/^#/, '');
  if (!s && !VIEWS[view]) throw new TicketRefused(400, 'Unknown list');
  const number = s.match(/^(?:wt-?)?0*(\d{1,9})$/i)?.[1] ?? null;
  const search = `($2::int = t.ticket_id OR t.title ILIKE $1 OR t.contact_name ILIKE $1 OR COALESCE(w.invoice_id, '') ILIKE $1 OR COALESCE(t.invoice_ref, '') ILIKE $1
    OR EXISTS (SELECT 1 FROM warranty_ticket_items i WHERE i.ticket_id = t.ticket_id
                AND (i.name ILIKE $1 OR i.sku ILIKE $1 OR i.serial_number ILIKE $1 OR array_to_string(i.lot_numbers, ' ') ILIKE $1)))`;
  const params = s ? [like(s), number] : view === 'mine' ? [two(userId)] : [];
  const order = !s && view === 'resolved' ? 't.resolved_at DESC' : `(t.status = 'Resolved'), ${URGENT_FIRST}, t.ticket_id`;
  const { rows } = await client.query(`/* w1:list */ SELECT ${ROW} ${FROM} WHERE ${s ? search : VIEWS[view]} ORDER BY ${order} LIMIT ${LIST_LIMIT + 1}`, params);
  return { tickets: rows.slice(0, LIST_LIMIT).map(numbered), more: rows.length > LIST_LIMIT };
}

export async function ticketsForWorkorder(client, workorderId) {
  const id = toId(workorderId);
  if (!id) return [];
  const { rows } = await client.query(`/* w1:for-workorder */ SELECT ${ROW} ${FROM} WHERE t.workorder_id = $1 ORDER BY t.ticket_id DESC`, [id]);
  return rows.map(numbered);
}

export async function getTicket(client, ticketId) {
  const id = toId(ticketId);
  if (!id) return null;
  const { rows } = await client.query(
    `/* w1:ticket */ SELECT t.*, COALESCE(w.invoice_id, t.invoice_ref) AS invoice, u.name AS assigned_name, cb.name AS created_name,
            w.date_created AS sale_date, w.salesperson
       ${FROM} LEFT JOIN users cb ON cb.id = t.created_by WHERE t.ticket_id = $1`,
    [id]
  );
  if (!rows.length) return null;
  const { create_key: _key, ...ticket } = rows[0];
  const items = await client.query(
    `/* w1:items */ SELECT id, workorder_items_id, sku, name, condition, quantity::float AS quantity, serial_number, lot_numbers FROM warranty_ticket_items WHERE ticket_id = $1 ORDER BY id`, [id]);
  const events = await client.query(
    `/* w1:events */ SELECT e.id, e.kind, e.body, e.old_value, e.new_value, e.user_id, u.name AS user_name, e.created_at
       FROM warranty_ticket_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.ticket_id = $1 ORDER BY e.id DESC`, [id]);
  const deliveries = ticket.workorder_id
    ? (await client.query(`/* w1:deliveries */ SELECT delivery_date::text AS delivery_date, delivery_status::text AS status FROM delivery WHERE workorder_id = $1 ORDER BY delivery_date NULLS LAST, delivery_id`, [ticket.workorder_id])).rows
    : [];
  return { ...numbered(ticket), items: items.rows, events: events.rows, deliveries };
}

// --- writing ------------------------------------------------------------------------------------

/** @returns {{id:number, existing:boolean}} existing = this form had already made its ticket */
export async function createTicket(client, body, { userId, env }) {
  const t = cleanNew(body);
  if (t.create_key) {
    const again = await client.query(`/* w1:same-form */ SELECT ticket_id FROM warranty_tickets WHERE create_key = $1`, [t.create_key]);
    if (again.rows.length) return { id: again.rows[0].ticket_id, existing: true };
  }
  await checkAssignee(client, t.assigned_to);
  const items = t.typed_items.map((i) => ({ ...i, workorder_items_id: null, sku: null, condition: null, lot_numbers: [] }));
  let order = null;
  if (body.workorder_id != null) {
    order = await loadOrder(client, body.workorder_id);
    if (!order) throw new TicketRefused(404, 'That workorder no longer exists');
  } else if (t.order_items.length) throw new TicketRefused(400, 'Choose the order these items are from');
  for (const pick of t.order_items) {
    const it = order.items.find((x) => x.workorder_items_id === pick.workorder_items_id);
    if (!it) throw new TicketRefused(409, 'An item is no longer on that workorder — choose the order again');
    if (pick.quantity > it.quantity) throw new TicketRefused(400, `Only ${it.quantity} × ${it.name} ${it.quantity === 1 ? 'was' : 'were'} on that workorder`);
    if (items.some((x) => x.workorder_items_id === it.workorder_items_id)) throw new TicketRefused(400, 'The same item is listed twice');
    items.push({ ...pick, sku: it.sku, name: it.name, condition: it.condition, lot_numbers: it.lots.map((l) => l.lot_number) });
  }
  return inTransaction(client, async () => {
    const ins = await client.query(
      `/* w1:create */ INSERT INTO warranty_tickets (create_key, title, description, status, priority, workorder_id, customer_id, invoice_ref,
              contact_name, contact_phone, contact_email, site_address, assigned_to, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT (create_key) DO NOTHING RETURNING ticket_id`,
      [t.create_key, t.title, t.description, t.assigned_to ? 'In progress' : 'New', t.priority, order?.workorder_id ?? null, order?.customer_id ?? null,
        order ? order.invoice_id : t.invoice_ref, t.contact_name, t.contact_phone, t.contact_email, t.site_address, t.assigned_to, two(userId)]
    );
    if (!ins.rows.length) return { id: (await client.query(`/* w1:same-form */ SELECT ticket_id FROM warranty_tickets WHERE create_key = $1`, [t.create_key])).rows[0].ticket_id, existing: true };
    const id = ins.rows[0].ticket_id;
    for (const i of items) {
      await client.query(
        `/* w1:create-item */ INSERT INTO warranty_ticket_items (ticket_id, workorder_items_id, sku, name, condition, quantity, serial_number, lot_numbers) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, i.workorder_items_id, i.sku, i.name, i.condition, i.quantity, i.serial_number, i.lot_numbers]
      );
    }
    await addEvents(client, id, userId, [{ kind: 'created' }, ...(t.assigned_to ? [{ kind: 'assigned', new_value: t.assigned_to }] : [])]);
    await queueAssigned(client, { ticketId: id, assignedTo: t.assigned_to, userId, env });
    return { id, existing: false };
  });
}

const COLUMNS = ['title', 'description', 'status', 'priority', 'coverage', 'coverage_reason', 'resolution',
  'invoice_ref', 'contact_name', 'contact_phone', 'contact_email', 'site_address', 'assigned_to'];

/** `body`: { changes: {...}, expected: { field: value when opened }, items?: [{ id, serial_number, expected }] } */
export async function updateTicket(client, ticketId, body, { userId, env }) {
  const id = toId(ticketId);
  if (!id) throw new TicketRefused(404, 'Ticket not found');
  await inTransaction(client, async () => {
    const cur = await client.query(`/* w1:lock */ SELECT * FROM warranty_tickets WHERE ticket_id = $1 FOR UPDATE`, [id]);
    const ticket = cur.rows[0];
    if (!ticket) throw new TicketRefused(404, 'Ticket not found');
    const serials = [];
    for (const given of Array.isArray(body?.items) ? body.items : []) {
      const serial = String(given.serial_number ?? '').trim() || null;
      const was = (await client.query(`/* w1:item */ SELECT id, name, serial_number FROM warranty_ticket_items WHERE id = $1 AND ticket_id = $2`, [toId(given.id), id])).rows[0];
      if (!was) throw new TicketRefused(400, 'That item is not on this ticket');
      if (was.serial_number !== serial) serials.push({ ...was, serial, clash: (String(given.expected ?? '').trim() || null) !== was.serial_number });
    }
    checkExpected(ticket, body?.changes, body?.expected, serials.filter((x) => x.clash).map((x) => ({ field: `serial:${x.id}`, label: `Serial number for ${x.name}` })));
    if (serials.length && ticket.status === 'Resolved') throw new TicketRefused(409, 'This ticket is resolved. Reopen it to change it');
    const plan = planUpdate(ticket, body?.changes || {});
    if (plan.set.assigned_to) await checkAssignee(client, plan.set.assigned_to);
    for (const x of serials) {
      await client.query(`/* w1:serial */ UPDATE warranty_ticket_items SET serial_number = $1 WHERE id = $2`, [x.serial, x.id]);
      plan.events.push({ kind: 'item', body: `Serial number for ${x.name}`, old_value: x.serial_number, new_value: x.serial });
    }
    if (!plan.events.length) return;

    const cols = COLUMNS.filter((c) => c in plan.set);
    const values = cols.map((c) => plan.set[c]);
    const sets = cols.map((c, i) => `${c} = $${i + 2}`);
    if (plan.resolved) { values.push(two(userId)); sets.push('resolved_at = now()', `resolved_by = $${values.length + 1}`); }
    if (plan.reopened) sets.push('resolved_at = NULL', 'resolved_by = NULL');
    await client.query(
      `/* w1:save */ UPDATE warranty_tickets SET ${['updated_at = now()', ...sets].join(', ')} WHERE ticket_id = $1`,
      [id, ...values]
    );
    await addEvents(client, id, userId, plan.events);
    if (plan.set.assigned_to) await queueAssigned(client, { ticketId: id, assignedTo: plan.set.assigned_to, userId, env });
  });
}

export async function addNote(client, ticketId, body, { userId }) {
  const id = toId(ticketId);
  const text = String(body?.text ?? '').trim();
  const kind = body?.kind ?? 'note';
  if (!NOTE_KINDS.includes(kind)) throw new TicketRefused(400, 'Unknown note type');
  if (!text) throw new TicketRefused(400, 'Write the note first');
  await inTransaction(client, async () => {
    const r = await client.query(`/* w1:touch */ UPDATE warranty_tickets SET updated_at = now() WHERE ticket_id = $1`, [id]);
    if (!r.rowCount) throw new TicketRefused(404, 'Ticket not found');
    await addEvents(client, id, userId, [{ kind, body: text }]);
  });
}
