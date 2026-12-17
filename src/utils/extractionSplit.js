// P59 (owner request 18 Dec 2026) — split a collection's extraction difference (actual − estimated)
// across its items by equipment size, using the delivery quote's size factors (active rate version),
// so a rack carries more of the extra cost than a bench. Same arithmetic as lib/extractionSplit.js
// (CRA cannot import lib/; scripts/ops-extraction-split-smoke.mjs checks the two agree).
//
//   per-unit share of item i = difference × factor_i ÷ Σ (quantity_j × factor_j)
//
// A saving never takes an item below $0 (owner, 18 Dec 2026). OTHER lines get nothing and do not count (as before). A product with no category, or one the rate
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
  const qty = list.map((it) => Number(it?.quantity || 0));
  const shares = list.map(() => 0);
  // Owner decision 18 Dec 2026 ("Cap at $0"): a saving never takes an item below $0 effective. An item
  // that would go below $0 stops at $0 and the rest of the saving is shared by size over the others;
  // if every item reaches $0, what is left of the saving is dropped. Extra cost is never capped.
  const open = new Set(list.map((_, i) => i).filter((i) => weights[i] > 0 && qty[i] > 0));
  let remaining = d;
  for (;;) {
    const weightedUnits = [...open].reduce((sum, i) => sum + qty[i] * weights[i], 0);
    if (!(weightedUnits > 0)) break;
    const capped = [];
    for (const i of open) {
      const share = (remaining * weights[i]) / weightedUnits;
      const floor = -Math.max(0, Number(list[i]?.purchase_price) || 0);
      if (remaining < 0 && share < floor) capped.push([i, floor]);
    }
    if (!capped.length) {
      for (const i of open) shares[i] = (remaining * weights[i]) / weightedUnits;
      break;
    }
    for (const [i, floor] of capped) {
      shares[i] = floor;
      remaining -= qty[i] * floor;
      open.delete(i);
    }
  }
  return shares.map((s) => (s === 0 ? 0 : s)); // never -0
}
