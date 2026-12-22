// lib/workshopAccess.js — G17 (Nick, 19 Oct 2026): technicians, the workshop role and the WK
// workshop kiosk see the job, not the money.
//
// "Make sure they aren't able to see balances and don't enable them to view specific customer
//  details and change salesperson, target completion date as well as cancelling products,
//  adding products and modifying anything in the workorders."
//
// Decisions (Nick, 19 Oct 2026): they may still change ITEM STATUS (never to Canceled) and
// SERIALS / LOT STICKERS; they see the customer's name + suburb only; WK is restricted too.
//
// WHY THE CLAIMED USER ID COUNTS: before P7 the workorder, delivery and customer endpoints read no
// login token — pages identified themselves with X-User-Id / body.user_id — so a restriction had
// to follow the claimed id. Claiming to be a technician can only REDUCE what a caller may do, so
// trusting the claimed id for restriction is safe. Since P7 (Nov 2026, lib/apiLogin.js) those
// routes need a login and the router overwrites X-User-Id with the signed id, so on them the
// claim IS the login; the claimed-id branch stays for any caller outside those routes.
//
// Mirrored for display decisions in src/utils/workshopAccess.js (pinned equal by the smoke).

import { getAuthUser, hasAnyRole } from './rbac.js';

export const WORKSHOP_ROLES = ['technician', 'workshop'];
// Holding any of these as well means a manager who also repairs machines — full access.
export const FULL_ACCESS_ROLES = ['superadmin', 'admin', 'logistics', 'sales', 'staff'];
// The shared workshop kiosk is an `admin` login on prod, so it is restricted by id.
export const WORKSHOP_ACCOUNT_ID = 'WK';
// The item statuses a workshop login may set. Canceled restocks the item — not theirs to do.
export const WORKSHOP_ITEM_STATUSES = ['Not in Workshop', 'In Workshop', 'Completed'];

// Never sent to a workshop login: money, and how to reach the customer.
const HIDDEN_WORKORDER_FIELDS = [
  'outstanding_balance', 'delivery_charged', 'installation_cost', 'cash_to_removalist', 'free_delivery',
  'customer_id', 'customer_email', 'customer_phone',
];
// Delivery notes are written by logistics and can hold phone numbers, access codes, addresses.
const HIDDEN_DELIVERY_FIELDS = [...HIDDEN_WORKORDER_FIELDS, 'delivery_quoted', 'notes'];
// P62: backorder_expected names collections, which workshop logins don't see (G24).
const HIDDEN_ITEM_FIELDS = ['selling_price', 'custom_unit_price', 'backorder_expected'];

const ALLOWED_PUT_KEYS = new Set(['items', 'user_id']);
const ALLOWED_ITEM_KEYS = new Set(['workorder_items_id', 'status', 'item_sn']);

/** Pure: is this user a workshop login (restricted)? */
export function isWorkshopRestricted({ id, roles } = {}) {
  if (String(id || '').toUpperCase() === WORKSHOP_ACCOUNT_ID) return true;
  const set = Array.isArray(roles) ? roles : [];
  return hasAnyRole(set, WORKSHOP_ROLES) && !hasAnyRole(set, FULL_ACCESS_ROLES);
}

/** The user id the page says it is acting as (untrusted — used to RESTRICT only). */
function claimedUserId(req) {
  const raw = req?.headers?.['x-user-id'] || req?.body?.user_id || req?.query?.user_id || '';
  return String(raw).trim().toUpperCase().slice(0, 2);
}

const ROLE_LOOKUP = `
  SELECT u.access, COALESCE(array_agg(r.role) FILTER (WHERE r.role IS NOT NULL), '{}') AS roles
    FROM users u LEFT JOIN user_roles r ON r.user_id = u.id
   WHERE u.id = $1
   GROUP BY u.access
`;

/**
 * Is the caller a workshop login? Restricted if the signed token says so OR the claimed user id
 * belongs to one. Returns { restricted, id }.
 */
export async function resolveWorkshopActor(req, client) {
  const auth = getAuthUser(req);
  if (auth && isWorkshopRestricted(auth)) return { restricted: true, id: auth.id };
  const claimed = claimedUserId(req);
  if (!claimed) return { restricted: false, id: auth?.id || null };
  if (claimed === WORKSHOP_ACCOUNT_ID) return { restricted: true, id: claimed };
  if (auth && String(auth.id).toUpperCase() === claimed) return { restricted: false, id: auth.id };
  let r;
  try {
    r = await client.query(ROLE_LOOKUP, [claimed]);
  } catch (err) {
    if (err?.code !== '42P01') throw err; // a database without user_roles: the single access value decides
    r = await client.query('SELECT access FROM users WHERE id = $1', [claimed]);
  }
  if (!r.rows.length) return { restricted: false, id: claimed };
  const { access, roles } = r.rows[0];
  const set = Array.isArray(roles) && roles.length ? roles : (access ? [access] : []);
  return { restricted: isWorkshopRestricted({ id: claimed, roles: set }), id: claimed };
}

const omit = (obj, keys) => {
  if (!obj || typeof obj !== 'object') return obj;
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
};

/** A workorder (single or list row) as a workshop login may see it. */
export function redactWorkorder(wo) {
  const out = omit(wo, HIDDEN_WORKORDER_FIELDS);
  if (Array.isArray(out.items)) out.items = out.items.map((i) => omit(i, HIDDEN_ITEM_FIELDS));
  // Payment events stay in the timeline, but any amount in their note does not.
  if (Array.isArray(out.activity)) {
    out.activity = out.activity.map((l) => {
      if (l.event_type === 'PAYMENT_UPDATED') return { ...l, notes_log: null };
      // P62: "came in from collection <name> #<id>" keeps the units and lots, not the collection.
      if (l.event_type === 'BACKORDER_ALLOCATED') return { ...l, notes_log: String(l.notes_log || '').replace(/ from collection [\s\S]* #\d+/, '') };
      return l;
    });
  }
  return out;
}

/**
 * G24 (owner, 2 Nov 2026): workshop logins see whether a delivery's workorder is paid, never the
 * amount. Null when there is no workorder balance (a delivery without a workorder) — saying
 * "Paid" there would be a guess. Under half a cent counts as paid (float remainders).
 */
export function balanceStatus(outstanding) {
  if (outstanding == null || outstanding === '') return null;
  const n = Number(outstanding);
  if (!Number.isFinite(n)) return null;
  return n >= 0.005 ? 'Outstanding' : 'Paid';
}

/** A delivery (single or list row) as a workshop login may see it. */
export function redactDelivery(d) {
  if (!d || typeof d !== 'object') return d;
  return { ...omit(d, HIDDEN_DELIVERY_FIELDS), balance_status: balanceStatus(d.outstanding_balance) };
}

// P9 (owner approved, Dec 2026): the only collection columns a workshop login receives — on the
// collection LIST, which feeds the dashboard's "Collections This Week / Next Week" counts. An
// allow-list (the list query is `SELECT c.*`), so free-text name, notes and description, extraction
// costs and any column added later never reach them. Everything else on /api/collections stays
// refused to workshop logins (G24).
const WORKSHOP_COLLECTION_FIELDS = ['id', 'collection_date', 'status'];

/** A collection list row as a workshop login may see it. */
export function redactCollection(c) {
  if (!c || typeof c !== 'object') return c;
  const out = {};
  for (const k of WORKSHOP_COLLECTION_FIELDS) if (k in c) out[k] = c[k];
  return out;
}

/**
 * What a workshop login's workorder save tries to change that it may not. Empty = allowed.
 * Allowed: items[].{workorder_items_id, status ∈ WORKSHOP_ITEM_STATUSES, item_sn} (+ user_id).
 */
export function workshopPutViolations(body) {
  const b = body && typeof body === 'object' ? body : {};
  const refused = Object.keys(b).filter((k) => !ALLOWED_PUT_KEYS.has(k));
  if (b.items != null) {
    if (!Array.isArray(b.items)) refused.push('items');
    else {
      for (const item of b.items) {
        for (const k of Object.keys(item || {})) {
          if (!ALLOWED_ITEM_KEYS.has(k)) refused.push(`items.${k}`);
        }
        if (item?.status != null && !WORKSHOP_ITEM_STATUSES.includes(item.status)) refused.push(`items.status=${item.status}`);
      }
    }
  }
  return [...new Set(refused)];
}

/** Answer 403 when the caller is a workshop login. Returns true when it answered. */
export async function refuseWorkshop(req, res, client, message) {
  const actor = await resolveWorkshopActor(req, client);
  if (!actor.restricted) return false;
  res.status(403).json({ error: message });
  return true;
}
