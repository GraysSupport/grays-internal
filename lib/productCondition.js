// lib/productCondition.js — P34 (owner approved 10 Dec 2026): the condition codes a product can
// carry. Same set and order as the existing `condition_enum` used by workorder lines.
// The front end keeps its own copy in src/utils/productCondition.js (CRA cannot import lib/).
export const PRODUCT_CONDITIONS = ['New', 'Reco', 'CS', 'AT', 'CCG', 'NA'];

const BY_LOWER = new Map(PRODUCT_CONDITIONS.map((c) => [c.toLowerCase(), c]));

/** '' / null / undefined → null (clear). A known code (any case, trimmed) → that code. Else throws. */
export function normaliseCondition(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  if (!s) return null;
  const code = BY_LOWER.get(s.toLowerCase());
  if (!code) {
    const e = new Error(`Condition must be one of ${PRODUCT_CONDITIONS.join(', ')} (or blank)`);
    e.code = 'BAD_CONDITION';
    throw e;
  }
  return code;
}

/** Does product.condition exist yet? (Migration 0020 — Production gets it when the owner migrates.) */
export async function productHasCondition(client) {
  const r = await client.query(
    `/* p34:has-condition */ SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.product') AND attname = 'condition' AND NOT attisdropped) AS has`
  );
  return r.rows?.[0]?.has === true;
}
