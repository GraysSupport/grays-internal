// lib/toBeBookedPopup.js — P43 (owner, 11 Dec 2026; queued 14 Dec 2026): a one-time
// "Recently completed — to be booked" popup for superadmin + logistics.
//
// Marking a workorder Completed creates its To Be Booked delivery (lib/handlers/workorder.js,
// date_created = NOW(), so the delivery row already carries the completed time — no new
// column). Each superadmin / logistics user sees every such delivery ONCE: opening it marks it
// seen for that user only (delivery_to_be_booked_seen), so each person clears their own list.
//
//   GET  /api/delivery?resource=to-be-booked-popup                       the caller's unseen list
//   POST /api/delivery?resource=to-be-booked-popup  { delivery_id }       opened from the popup
//   POST /api/delivery?resource=to-be-booked-popup&workorder_id=<id>      opened the workorder page
//
// Owner defaults (flagged in the P43 report): seen is PER USER; Customer Collect jobs are
// included; only deliveries created after go-live appear (ops_popup_go_live, stamped by
// migration 0023 — no flood of old jobs on the first load); a delivery leaves the list once it
// is no longer To Be Booked (someone booked it).
//
// Who: decided from the signed login token, never a client header or body user_id.
// 42P01-safe: before migration 0023 the list is empty and nothing is marked.

import { getAuthUser, hasAnyRole } from './rbac.js';
import { isWorkshopRestricted } from './workshopAccess.js';

export const TO_BE_BOOKED_POPUP_ROLES = ['superadmin', 'logistics'];
export const TO_BE_BOOKED_POPUP_KEY = 'to_be_booked';
const LIST_LIMIT = 200;

const isMissing = (e) => e?.code === '42P01' || e?.code === '42703';

/** Superadmin + logistics only; the WK kiosk / workshop-only logins never (G17). */
export function canSeeToBeBookedPopup(auth) {
  if (!auth || !auth.id) return false;
  if (isWorkshopRestricted(auth)) return false;
  return hasAnyRole(auth.roles, TO_BE_BOOKED_POPUP_ROLES);
}

/** To Be Booked deliveries created after go-live that THIS user hasn't opened yet. */
export async function listToBeBookedPopup(client, userId) {
  try {
    const r = await client.query(
      `SELECT d.delivery_id, d.workorder_id, d.invoice_id, d.delivery_suburb, d.delivery_state,
              d.delivery_type, d.date_created AS completed_at, c.name AS customer_name,
              COALESCE(it.items, '[]'::json) AS items
         FROM delivery d
         JOIN ops_popup_go_live g ON g.popup = '${TO_BE_BOOKED_POPUP_KEY}'
         LEFT JOIN customers c ON c.id = d.customer_id
         LEFT JOIN LATERAL (
           SELECT json_agg(json_build_object(
                    'product_id',   wi.product_id,
                    'product_name', COALESCE(NULLIF(wi.custom_description, ''), p.name, wi.product_id),
                    'quantity',     wi.quantity
                  ) ORDER BY wi.workorder_items_id) AS items
             FROM workorder_items wi
             LEFT JOIN product p ON p.sku = wi.product_id
            WHERE wi.workorder_id = d.workorder_id
              AND wi.status::text IS DISTINCT FROM 'Canceled'
         ) it ON TRUE
        WHERE d.delivery_status = 'To Be Booked'
          AND d.workorder_id IS NOT NULL
          AND d.date_created >= g.live_at
          AND NOT EXISTS (
            SELECT 1 FROM delivery_to_be_booked_seen s
             WHERE s.delivery_id = d.delivery_id AND s.user_id = $1
          )
        ORDER BY d.date_created ASC
        LIMIT ${LIST_LIMIT}`,
      [String(userId)]
    );
    return { available: true, rows: r.rows };
  } catch (e) {
    if (isMissing(e)) return { available: false, rows: [] };
    throw e;
  }
}

const toId = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : NaN; // Postgres int range
};

/**
 * This user opened a delivery (from the popup) or its workorder → it never pops up again for
 * them. Idempotent. Only To Be Booked deliveries are marked (nothing else is ever listed).
 */
export async function markToBeBookedSeen(client, userId, { deliveryId, workorderId } = {}) {
  const d = toId(deliveryId);
  const w = toId(workorderId);
  if (Number.isNaN(d) || Number.isNaN(w) || (d == null && w == null)) {
    return { ok: false, status: 400, error: 'Missing or invalid delivery_id / workorder_id' };
  }
  try {
    const r = await client.query(
      `INSERT INTO delivery_to_be_booked_seen (delivery_id, user_id, seen_at)
       SELECT d.delivery_id, $1, NOW()
         FROM delivery d
        WHERE d.delivery_status = 'To Be Booked'
          AND (d.delivery_id = $2::int OR d.workorder_id = $3::int)
       ON CONFLICT (delivery_id, user_id) DO NOTHING`,
      [String(userId), d, w]
    );
    return { ok: true, available: true, marked: r.rowCount || 0 };
  } catch (e) {
    if (isMissing(e)) return { ok: true, available: false, marked: 0 };
    throw e;
  }
}

/** Routed from lib/handlers/delivery.js. deps.getAuth lets the offline smoke inject a login. */
export async function handleToBeBookedPopup(req, res, client, deps = {}) {
  const { method } = req;
  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ error: 'Method not allowed for to-be-booked-popup' });
  }
  const auth = (deps.getAuth || getAuthUser)(req);
  if (!auth) return res.status(401).json({ error: 'Authentication required' });
  if (!canSeeToBeBookedPopup(auth)) {
    return res.status(403).json({ error: 'Only superadmin or logistics logins see this list' });
  }

  if (method === 'GET') {
    return res.status(200).json(await listToBeBookedPopup(client, auth.id));
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const r = await markToBeBookedSeen(client, auth.id, {
    deliveryId: body.delivery_id ?? req.query?.delivery_id,
    workorderId: body.workorder_id ?? req.query?.workorder_id,
  });
  if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
  return res.status(200).json(r);
}
