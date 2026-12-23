// lib/warranty/rules.js — W1 (owner, 23 Dec 2026): what a warranty ticket may do. Pure: no database.
// Spec: docs/superpowers/specs/2026-12-23-warranty-tickets-design.md §4.

export const STATUSES = ['New', 'In progress', 'Waiting on customer', 'Waiting on parts', 'Resolved'];
// How important it is — a category, with no due dates (owner, 23 Dec 2026).
export const PRIORITIES = ['Urgent', 'High', 'Normal'];
export const COVERAGE = ['Not decided', 'Covered', 'Not covered', 'Goodwill'];
export const NOTE_KINDS = ['note', 'call', 'email'];
const MAX_TITLE = 120;
const MAX_ITEMS = 50;

export class TicketRefused extends Error {
  constructor(status, message, missing) { super(message); this.status = status; this.missing = missing; }
}
const bad = (m) => new TicketRefused(400, m);

export const ticketNumber = (id) => `WT-${String(id).padStart(4, '0')}`;

const clean = (v) => { const s = String(v ?? '').trim(); return s || null; };
function required(v, message) { const s = clean(v); if (!s) throw bad(message); return s; }
function oneOf(v, list, what) { if (!list.includes(v)) throw bad(`Unknown ${what}`); return v; }
function title(v) {
  const s = required(v, 'Give the ticket a title');
  if (s.length > MAX_TITLE) throw bad(`Keep the title to ${MAX_TITLE} characters`);
  return s;
}
export function quantity(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw bad('Each item needs a quantity of 1 or more');
  return n;
}

/** Validate a new ticket. Items from an order are checked against that order by the caller. */
export function cleanNew(body = {}) {
  const priority = oneOf(body.priority ?? 'Normal', PRIORITIES, 'importance');
  const picked = Array.isArray(body.order_items) ? body.order_items : [];
  const typed = Array.isArray(body.typed_items) ? body.typed_items : [];
  const heading = title(body.title);
  const description = required(body.description, 'Describe the issue');
  if (!picked.length && !typed.length) throw bad('Choose at least one item');
  if (picked.length + typed.length > MAX_ITEMS) throw bad(`A ticket can have up to ${MAX_ITEMS} items`);
  return {
    title: heading, description, priority,
    assigned_to: clean(body.assigned_to)?.toUpperCase() ?? null,
    invoice_ref: clean(body.invoice_ref),
    contact_name: required(body.contact_name, 'Enter the customer’s name'),
    contact_phone: clean(body.contact_phone), contact_email: clean(body.contact_email), site_address: clean(body.site_address),
    create_key: clean(body.create_key)?.slice(0, 80) ?? null,
    order_items: picked.map((p) => ({ workorder_items_id: Number(p.workorder_items_id), quantity: quantity(p.quantity), serial_number: clean(p.serial_number) })),
    typed_items: typed.map((t) => ({ name: required(t.name, 'Name each item'), quantity: quantity(t.quantity), serial_number: clean(t.serial_number) })),
  };
}

/** What still has to be filled in before a ticket can be Resolved. */
export function missingToResolve(t) {
  const missing = [];
  if (t.coverage === 'Not decided') missing.push('coverage');
  if (!clean(t.resolution)) missing.push('resolution');
  return missing;
}
const MISSING_TEXT = { coverage: 'make the warranty decision', resolution: 'write what the outcome was' };

const DETAIL_LABELS = { title: 'Title', description: 'Description', contact_name: 'Contact name', contact_phone: 'Phone', contact_email: 'Email', site_address: 'Site address', invoice_ref: 'Invoice number' };
const FIELDS = [...Object.keys(DETAIL_LABELS), 'status', 'priority', 'assigned_to', 'coverage', 'coverage_reason', 'resolution', 'reopen_reason'];

/**
 * Two people on one ticket: each save says what the fields it changes looked like when they were opened.
 * Refused only when someone else has changed one of THOSE fields since.
 * `serials`: serial numbers that clash, already worked out: [{ field: 'serial:<id>', label }].
 */
export function checkExpected(ticket, changes = {}, expected = {}, serials = []) {
  const names = { ...DETAIL_LABELS, status: 'Status', priority: 'Importance', assigned_to: 'Assigned to', coverage: 'Warranty decision', coverage_reason: 'Decision reason', resolution: 'Outcome' };
  const clash = Object.keys(changes).filter((k) => names[k] && (clean(expected?.[k]) !== clean(ticket[k])) && clean(changes[k]) !== clean(ticket[k]))
    .map((k) => ({ field: k, label: names[k] })).concat(serials);
  if (!clash.length) return;
  const err = new TicketRefused(409, `Someone else has just changed this ticket (${clash.map((c) => c.label).join(', ')}). Check it, then save again`);
  err.clash = clash.map((c) => c.field);
  throw err;
}

/**
 * A ticket + the requested changes → what to save and the history to write.
 * @returns {{ set: object, events: Array<{kind, body?, old_value?, new_value?}>, resolved?: true, reopened?: true }}
 */
export function planUpdate(ticket, changes = {}) {
  for (const k of Object.keys(changes)) if (!FIELDS.includes(k)) throw bad(`Unknown field: ${k}`);
  const set = {};
  const events = [];
  const has = (k) => changes[k] !== undefined;
  const wanted = has('status') ? oneOf(changes.status, STATUSES, 'status') : ticket.status;

  if (ticket.status === 'Resolved') {
    if (wanted === 'Resolved') {
      if (Object.keys(changes).some((k) => k !== 'status')) throw new TicketRefused(409, 'This ticket is resolved. Reopen it to change it');
      return { set, events };
    }
    if (Object.keys(changes).some((k) => !['status', 'reopen_reason'].includes(k))) throw new TicketRefused(409, 'Reopen the ticket first, then make other changes');
    const reason = required(changes.reopen_reason, 'Say why the ticket is being reopened');
    return {
      set: { status: 'In progress' },
      events: [{ kind: 'status', old_value: 'Resolved', new_value: 'In progress', body: reason }],
      reopened: true,
    };
  }

  for (const [k, label] of Object.entries(DETAIL_LABELS)) {
    if (!has(k)) continue;
    const v = k === 'title' ? title(changes[k])
      : k === 'description' ? required(changes[k], 'Describe the issue')
        : k === 'contact_name' ? required(changes[k], 'Enter the customer’s name') : clean(changes[k]);
    if (v === (ticket[k] ?? null)) continue;
    set[k] = v;
    events.push({ kind: 'details', body: `${label} changed`, old_value: ticket[k] ?? null, new_value: v });
  }

  if (has('assigned_to')) {
    const who = clean(changes.assigned_to)?.toUpperCase() ?? null;
    if (who !== (ticket.assigned_to ?? null)) {
      set.assigned_to = who;
      events.push({ kind: 'assigned', old_value: ticket.assigned_to ?? null, new_value: who });
    }
  }

  if (has('priority') && oneOf(changes.priority, PRIORITIES, 'importance') !== ticket.priority) {
    set.priority = changes.priority;
    events.push({ kind: 'priority', old_value: ticket.priority, new_value: changes.priority });
  }

  if (has('coverage') || has('coverage_reason')) {
    const coverage = has('coverage') ? oneOf(changes.coverage, COVERAGE, 'warranty decision') : ticket.coverage;
    const reason = coverage === 'Not decided' ? null : clean(has('coverage_reason') ? changes.coverage_reason : ticket.coverage_reason);
    if (coverage !== 'Not decided' && !reason) throw bad('Give a reason for the warranty decision');
    if (coverage !== ticket.coverage || reason !== (ticket.coverage_reason ?? null)) {
      if (coverage !== ticket.coverage) set.coverage = coverage;
      if (reason !== (ticket.coverage_reason ?? null)) set.coverage_reason = reason;
      events.push({ kind: 'coverage', old_value: ticket.coverage, new_value: coverage, body: reason });
    }
  }

  if (has('resolution')) {
    const v = clean(changes.resolution);
    if (v !== (ticket.resolution ?? null)) { set.resolution = v; events.push({ kind: 'resolution', body: v, old_value: ticket.resolution ?? null, new_value: v }); }
  }

  let status = wanted;
  if (!has('status') && ticket.status === 'New' && set.assigned_to) status = 'In progress';
  if (status !== ticket.status) {
    if (status === 'New') throw new TicketRefused(409, 'A ticket that has been started can’t go back to New');
    if (status === 'Resolved') {
      const missing = missingToResolve({ ...ticket, ...set });
      if (missing.length) throw new TicketRefused(422, `Before resolving: ${missing.map((m) => MISSING_TEXT[m]).join(' and ')}`, missing);
    }
    set.status = status;
    events.push({ kind: 'status', old_value: ticket.status, new_value: status });
  }
  return { set, events, ...(status === 'Resolved' ? { resolved: true } : {}) };
}
