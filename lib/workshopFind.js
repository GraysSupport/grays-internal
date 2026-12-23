// lib/workshopFind.js — Workshop phone home (owner, 11 Dec 2026): one search box that takes a LOT
// number (starts with L, e.g. L00012 — "L0012" and "l12" find it too) or an INVOICE number (all
// digits, e.g. 19545), so a workshop user can find the item and add dispatch evidence from a phone.
//
//   GET /api/lots?resource=workshop-find&q=L00012   → the lot, where it is assigned, and — when it
//                                                     is In Stock and not yet on a workorder — the
//                                                     open workorder items it could go on
//   GET /api/lots?resource=workshop-find&q=19545    → the workorders on that invoice + their items
//                                                     and assigned lot numbers
//
// Read-only. Assigning a lot reuses POST /api/lots?action=assign (SKU match + cancelled guards);
// the evidence itself reuses /api/evidence (G18). Routed from lib/handlers/lots.js — no new
// serverless function. No money and no customer contact is returned (G17: workshop logins see
// the job, not the money).
import { getAuthUser, hasAnyRole } from './rbac.js';

export const WORKSHOP_FIND_ROLES = ['technician', 'workshop', 'superadmin', 'admin', 'logistics'];
export const WORKSHOP_ACCOUNT_ID = 'WK';
const MAX_DIGITS = 8;

/**
 * What was typed or scanned: { kind: 'lot', lot, digits } | { kind: 'invoice', invoice } | { kind: null }.
 * Mirrored for the screen in src/utils/workshopFind.js — keep the two in step (the smoke checks it).
 */
export function classifyQuery(raw) {
  const q = String(raw ?? '').replace(/\s+/g, '').toUpperCase();
  if (new RegExp(`^[0-9]{1,${MAX_DIGITS}}$`).test(q)) return { kind: 'invoice', invoice: q };
  const m = q.match(new RegExp(`^L([0-9]{1,${MAX_DIGITS}})$`));
  if (m) {
    const digits = m[1].replace(/^0+/, '');
    return digits ? { kind: 'lot', lot: q, digits } : { kind: null };
  }
  return { kind: null };
}

function gate(req) {
  const auth = getAuthUser(req);
  if (!auth) return { ok: false, status: 401, error: 'Authentication required' };
  const byId = String(auth.id || '').toUpperCase() === WORKSHOP_ACCOUNT_ID;
  if (!byId && !hasAnyRole(auth.roles, WORKSHOP_FIND_ROLES)) {
    return { ok: false, status: 403, error: 'This search is for the workshop and the office' };
  }
  return { ok: true, auth };
}

async function findLot(client, { lot, digits }) {
  // Exact first; else the same number with any zero padding (L12, L0012 → L00012).
  const r = await client.query(
    `/* wf:lot */
     SELECT pl.lot_id, pl.lot_number, pl.product_sku, pl.status, pl.serial_number, pl.workorder_items_id,
            p.name AS product_name, wi.workorder_id, wi.status::text AS item_status,
            w.invoice_id, w.status::text AS workorder_status
       FROM product_lots pl
       LEFT JOIN product p ON p.sku = pl.product_sku
       LEFT JOIN workorder_items wi ON wi.workorder_items_id = pl.workorder_items_id
       LEFT JOIN workorder w ON w.workorder_id = wi.workorder_id
      WHERE pl.lot_number = $1
         OR (pl.lot_number ~ '^L[0-9]+$' AND ltrim(substring(pl.lot_number from 2), '0') = $2)
      ORDER BY (pl.lot_number = $1) DESC, pl.lot_number
      LIMIT 1`,
    [lot, digits]
  );
  const row = r.rows[0];
  if (!row) return null;
  const assigned = row.workorder_items_id != null;
  const canAssign = !assigned && row.status === 'In Stock';
  let openItems = [];
  if (canAssign) {
    // Open workorder items for this product that still have room for a lot (one lot per unit).
    const o = await client.query(
      `/* wf:open-items */
       SELECT wi.workorder_items_id, wi.workorder_id, wi.quantity, wi.status::text AS item_status,
              COALESCE(wi.custom_description, p.name, wi.product_id) AS product_name,
              w.invoice_id, w.status::text AS workorder_status, w.date_created, w.estimated_completion
         FROM workorder_items wi
         JOIN workorder w ON w.workorder_id = wi.workorder_id
         LEFT JOIN product p ON p.sku = wi.product_id
        WHERE UPPER(wi.product_id) = UPPER($1)
          AND wi.status::text <> 'Canceled'
          AND w.status::text NOT IN ('Completed', 'Cancelled')
          AND (SELECT count(*) FROM product_lots x WHERE x.workorder_items_id = wi.workorder_items_id)
              < GREATEST(COALESCE(wi.quantity, 1), 1) - COALESCE((to_jsonb(wi)->>'backorder_qty')::numeric, 0) -- P62: units still on backorder take no lot yet
        ORDER BY w.date_created ASC, wi.workorder_items_id ASC
        LIMIT 50`,
      [row.product_sku]
    );
    openItems = o.rows;
  }
  return { kind: 'lot', lot: row, assigned, can_assign: canAssign, open_items: openItems };
}

async function findInvoice(client, { invoice }) {
  // invoice_id is free text ("19545", "19545/19546", "19545 & 19600"): match the whole number only.
  const w = await client.query(
    `/* wf:invoice */
     SELECT w.workorder_id, w.invoice_id, w.status::text AS workorder_status, w.date_created, w.estimated_completion
       FROM workorder w
      WHERE w.invoice_id = $1 OR w.invoice_id ~ ('(^|[^0-9])' || $1 || '([^0-9]|$)')
      ORDER BY w.workorder_id DESC
      LIMIT 10`,
    [invoice]
  );
  if (!w.rows.length) return null;
  const ids = w.rows.map((r) => Number(r.workorder_id));
  const it = await client.query(
    `/* wf:invoice-items */
     SELECT wi.workorder_items_id, wi.workorder_id, wi.product_id, wi.quantity, wi.status::text AS item_status,
            COALESCE(wi.custom_description, p.name, wi.product_id) AS product_name,
            COALESCE((SELECT json_agg(x.lot_number ORDER BY x.lot_number) FROM product_lots x
                       WHERE x.workorder_items_id = wi.workorder_items_id), '[]'::json) AS lots
       FROM workorder_items wi
       LEFT JOIN product p ON p.sku = wi.product_id
      WHERE wi.workorder_id = ANY($1::int[])
        AND wi.status::text <> 'Canceled'
      ORDER BY wi.workorder_items_id ASC`,
    [ids]
  );
  const workorders = w.rows.map((r) => ({
    ...r,
    items: it.rows.filter((i) => Number(i.workorder_id) === Number(r.workorder_id)),
  }));
  return { kind: 'invoice', invoice, workorders };
}

export async function handleWorkshopFind(req, res, client) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const g = gate(req);
  if (!g.ok) return res.status(g.status).json({ error: g.error });

  const q = classifyQuery(req.query?.q);
  if (!q.kind) {
    return res.status(400).json({
      error: 'Enter an invoice number (all digits, e.g. 19545) or a lot number (starts with L, e.g. L00012)',
    });
  }
  const found = q.kind === 'lot' ? await findLot(client, q) : await findInvoice(client, q);
  if (!found) {
    return res.status(404).json({
      error: q.kind === 'lot' ? `No lot ${q.lot} found` : `No workorder found for invoice ${q.invoice}`,
    });
  }
  return res.status(200).json(found);
}
