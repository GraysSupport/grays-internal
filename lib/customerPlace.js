// lib/customerPlace.js — P11 (owner approved 14 Dec 2026): a customer's own state + postcode
// (migration 0027, both nullable). Before this the portal only knew the state of each workorder's
// delivery, so "sales by state" was blurred by pickups and odd addresses.

export const CUSTOMER_STATES = ['VIC', 'NSW', 'ACT', 'TAS', 'QLD', 'WA', 'SA', 'NT'];

function bad(message) {
  const e = new Error(message);
  e.code = 'BAD_CUSTOMER_PLACE';
  return e;
}

/** ' vic ' → 'VIC'; '' / null → null; anything else → BAD_CUSTOMER_PLACE. */
export function normaliseCustomerState(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim().toUpperCase();
  if (!s) return null;
  if (!CUSTOMER_STATES.includes(s)) throw bad(`State must be one of ${CUSTOMER_STATES.join(', ')} (or blank)`);
  return s;
}

/** '3025' → '3025', '0800' → '0800'; '' / null → null; anything else (incl. a half-typed '302') → BAD_CUSTOMER_PLACE. */
export function normaliseCustomerPostcode(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  // Review I1: exactly 4 digits — never pad, so a half-typed postcode can't be saved as a wrong one.
  if (!/^\d{4}$/.test(s)) throw bad('Postcode must be 4 digits, e.g. 3025 or 0800 (or blank)');
  return s;
}

/**
 * From a customer form body → { sent, state, postcode }. `sent` is false when the body carries neither
 * key (the record's place is then left untouched). Throws BAD_CUSTOMER_PLACE on bad input. Whether the
 * postcode belongs to that state is checked against the postcode list by placeMismatch().
 */
export function readCustomerPlace(body = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(body || {}, k) && body[k] !== undefined;
  if (!has('state') && !has('postcode')) return { sent: false, state: null, postcode: null };
  const state = normaliseCustomerState(body.state);
  const postcode = normaliseCustomerPostcode(body.postcode);
  return { sent: true, state, postcode };
}

/** Do customers.state and customers.postcode exist yet? (Migration 0027.) */
export async function customerPlaceReady(client) {
  const r = await client.query(
    `/* p11:ready */ SELECT (SELECT count(*) FROM pg_attribute WHERE attrelid = to_regclass('public.customers') AND attname IN ('state', 'postcode') AND NOT attisdropped) = 2 AS ready`
  );
  return r.rows?.[0]?.ready === true;
}

/**
 * Postcode vs state, checked against the delivery postcode list (delivery_zone_postcode, 0021) — not a
 * hard-coded range, because border towns cross (e.g. Barooga NSW 3644). Returns an error message when
 * the postcode IS listed but never for that state; null when it fits, isn't listed, or the list is absent.
 */
export async function placeMismatch(client, { state, postcode }) {
  if (!state || !postcode) return null;
  const r = await client.query(
    `/* p11:pc-check */ SELECT to_regclass('public.delivery_zone_postcode') IS NOT NULL AS has`
  );
  if (r.rows?.[0]?.has !== true) return null;
  const m = await client.query(`/* p11:pc-states */ SELECT DISTINCT state FROM delivery_zone_postcode WHERE postcode = $1`, [postcode]);
  const states = m.rows.map((x) => x.state);
  if (!states.length || states.includes(state)) return null;
  return `Postcode ${postcode} is in ${states.join(' / ')}, not ${state}`;
}
