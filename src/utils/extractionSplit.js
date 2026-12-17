// P54 (owner request 18 Dec 2026) — split a collection's extraction difference (actual − estimated)
// across its items by equipment size, using the delivery quote's size factors (active rate version),
// so a rack carries more of the extra cost than a bench. Same arithmetic as lib/extractionSplit.js
// (CRA cannot import lib/; scripts/ops-extraction-split-smoke.mjs checks the two agree).
//
//   per-unit share of item i = difference × factor_i ÷ Σ (quantity_j × factor_j)
//
// OTHER lines get nothing and do not count (as before). A product with no category, or one the rate
// card doesn't list, counts as 1.00 (a treadmill). With no factors at all (before migration 0021 or
// with no active rate version) every unit counts 1.00 — the old equal split.

const isOther = (sku) => String(sku || '').toUpperCase() === 'OTHER';

/** The weight one unit of this category carries; unknown / missing → 1. */
export function splitWeight(category, factors) {
  if (!factors || !category) return 1;
  const f = Number(factors[category]);
  return Number.isFinite(f) && f > 0 ? f : 1;
}

/**
 * Per-unit extraction share for each item, in the same order as `items`.
 * @param {Array<{product_sku:string, quantity:number|string, delivery_category?:string|null}>} items
 * @param {number} diff actual − estimated extraction
 * @param {Record<string, number>|null} factors category key → size factor
 * @returns {number[]}
 */
export function extractionShares(items, diff, factors) {
  const list = Array.isArray(items) ? items : [];
  const d = Number(diff) || 0;
  const weights = list.map((it) => (isOther(it?.product_sku) ? 0 : splitWeight(it?.delivery_category, factors)));
  const weightedUnits = list.reduce((sum, it, i) => sum + Number(it?.quantity || 0) * weights[i], 0);
  if (!(weightedUnits > 0)) return list.map(() => 0);
  return weights.map((w) => (d * w) / weightedUnits);
}
