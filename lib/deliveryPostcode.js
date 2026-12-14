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
