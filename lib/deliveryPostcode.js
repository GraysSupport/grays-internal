// lib/deliveryPostcode.js — P41 (owner approved 14 Dec 2026): the delivery postcode picked from the
// postcode reference list (delivery_zone_postcode) is kept on the workorder (delivery_postcode) and
// copied onto its delivery (postcode). Migration 0024 adds both nullable columns; before it the
// postcode is ignored so nothing breaks (42703-safe).

/** '' / null / undefined → null. A 3–4 digit postcode → 4 digits ('800' → '0800'). Else throws. */
export function normalisePostcode(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (!/^\d{3,4}$/.test(s)) {
    const e = new Error('Postcode must be 4 digits (or blank)');
    e.code = 'BAD_POSTCODE';
    throw e;
  }
  return s.padStart(4, '0');
}

/** Which postcode columns exist yet? { workorder: workorder.delivery_postcode, delivery: delivery.postcode } */
export async function postcodeColumns(client) {
  const r = await client.query(
    `/* p41:postcode-cols */ SELECT
       EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.workorder') AND attname = 'delivery_postcode' AND NOT attisdropped) AS workorder,
       EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.delivery') AND attname = 'postcode' AND NOT attisdropped) AS delivery`
  );
  const row = r.rows?.[0] || {};
  return { workorder: row.workorder === true, delivery: row.delivery === true };
}

// P48 (owner approved 16 Dec 2026): staff can now correct the delivery place (suburb, state, postcode)
// after the workorder is created — on To Be Booked and on the workorder edit screen. A postcode that
// disagrees with the suburb or state is refused here, on the server; free text without a postcode is
// still allowed (the screen shows a note). Existing rows are never touched.

/** The states a delivery place may have (delivery_state_enum; Customer Collect has no place). */
export const DELIVERY_PLACE_STATES = ['VIC', 'NSW', 'ACT', 'TAS', 'QLD', 'WA', 'SA', 'NT', 'Customer Collect'];

/** Is `suburb` one of the comma-separated `localities` of a postcode row? (Case and spacing ignored.) */
export function suburbInLocalities(suburb, localities) {
  const want = String(suburb || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!want) return false;
  return String(localities || '').split(',').some((n) => n.trim().toLowerCase().replace(/\s+/g, ' ') === want);
}

/**
 * A postcode checked against the suburb + state it is saved with, using the postcode list
 * (delivery_zone_postcode, 0021). Returns a message when the postcode IS listed but never for that state,
 * or never with that suburb; null when it fits, when no postcode is given, when the postcode is not on
 * the list (it can't be checked — flagged default), or when the list itself is absent.
 */
export async function placePostcodeMismatch(client, { suburb, state, postcode }) {
  if (!postcode) return null;
  const has = await client.query(`/* p48:pc-list */ SELECT to_regclass('public.delivery_zone_postcode') IS NOT NULL AS has`);
  if (has.rows?.[0]?.has !== true) return null;
  const r = await client.query(`/* p48:pc-rows */ SELECT state, localities FROM delivery_zone_postcode WHERE postcode = $1`, [postcode]);
  const rows = r.rows || [];
  if (!rows.length) return null;
  const inState = state ? rows.filter((row) => row.state === state) : rows;
  if (!inState.length) {
    const states = [...new Set(rows.map((row) => row.state))].join(' / ');
    return `Postcode ${postcode} is in ${states}, not ${state} — pick the suburb from the list, or clear the postcode`;
  }
  if (suburb && String(suburb).trim() && !inState.some((row) => suburbInLocalities(suburb, row.localities))) {
    return `Postcode ${postcode} doesn't cover ${String(suburb).trim()} — pick the suburb from the list, or clear the postcode`;
  }
  return null;
}
