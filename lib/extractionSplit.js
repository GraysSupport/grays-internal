// lib/extractionSplit.js — P59 (owner request 18 Dec 2026): split a collection's extraction
// difference (actual − estimated) across its items by equipment size, using the same size factors as
// the delivery quote (delivery_category_factor of the ACTIVE rate version), instead of equally per
// unit. Same arithmetic as src/utils/extractionSplit.js (CRA cannot import lib/);
// scripts/ops-extraction-split-smoke.mjs checks the two agree.
//
//   per-unit share of item i = difference × factor_i ÷ Σ (quantity_j × factor_j)
//
// OTHER lines get nothing and do not count (as before). No category / not on the rate card → 1.00.
// No factors at all (before migration 0021, or no active version) → every unit 1.00 = the old split.

const isOther = (sku) => String(sku || '').toUpperCase() === 'OTHER';

export function splitWeight(category, factors) {
  if (!factors || !category) return 1;
  const f = Number(factors[category]);
  return Number.isFinite(f) && f > 0 ? f : 1;
}

export function extractionShares(items, diff, factors) {
  const list = Array.isArray(items) ? items : [];
  const d = Number(diff) || 0;
  const weights = list.map((it) => (isOther(it?.product_sku) ? 0 : splitWeight(it?.delivery_category, factors)));
  const weightedUnits = list.reduce((sum, it, i) => sum + Number(it?.quantity || 0) * weights[i], 0);
  if (!(weightedUnits > 0)) return list.map(() => 0);
  return weights.map((w) => (d * w) / weightedUnits);
}

/**
 * The size factors and each SKU's category, read without ever erroring before migration 0021 (it is
 * safe inside an open transaction: the tables/column are checked with to_regclass/pg_attribute first,
 * so a missing one never aborts the apply).
 * @returns {Promise<{ factors: Record<string, number>|null, categoryBySku: Map<string, string> }>}
 */
export async function loadExtractionSplit(client, skus = []) {
  const ready = await client.query(
    `/* p59:split-ready */ SELECT to_regclass('public.delivery_category_factor') IS NOT NULL
            AND to_regclass('public.delivery_rate_version') IS NOT NULL AS factors_ready,
            EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.product')
                       AND attname = 'delivery_category' AND NOT attisdropped) AS category_ready`
  );
  const { factors_ready: factorsReady, category_ready: categoryReady } = ready.rows?.[0] || {};

  let factors = null;
  if (factorsReady === true) {
    const r = await client.query(
      `/* p59:split-factors */ SELECT f.category_key, f.factor
         FROM delivery_category_factor f
         JOIN delivery_rate_version v ON v.id = f.rate_version_id AND v.status = 'active'`
    );
    if (r.rows?.length) {
      factors = {};
      for (const row of r.rows) factors[row.category_key] = Number(row.factor);
    }
  }

  const categoryBySku = new Map();
  // Review I1: match SKUs regardless of case, as the page does (a product saved as 'Tec-X' must still
  // count as its category when the line says 'TEC-X').
  const wanted = [...new Set((skus || []).filter((s) => s && !isOther(s)).map((s) => String(s).toUpperCase()))];
  if (categoryReady === true && wanted.length) {
    const r = await client.query(
      `/* p59:split-categories */ SELECT sku, delivery_category FROM product WHERE UPPER(sku) = ANY($1)`,
      [wanted]
    );
    for (const row of r.rows || []) {
      if (row.delivery_category) categoryBySku.set(String(row.sku).toUpperCase(), row.delivery_category);
    }
  }
  return { factors, categoryBySku };
}

/** Attach each item's category (by SKU, case-insensitive) — the shape extractionShares expects. */
export function withCategories(items, categoryBySku) {
  return (items || []).map((it) => ({
    ...it,
    delivery_category: categoryBySku.get(String(it.product_sku || '').toUpperCase()) ?? null,
  }));
}
