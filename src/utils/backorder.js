// src/utils/backorder.js — P62: the Backorder tick and the Backorders page. Display rules only; the
// server decides (lib/backorders.js).

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** How many of `quantity` aren't in stock for this product (0 = no backorder needed). */
export function shortfall(product, quantity) {
  if (!product) return 0;
  const have = Math.max(0, num(product.stock));
  return Math.max(0, Math.round((num(quantity) - have) * 1000) / 1000);
}

/** Send `backordered: true` only while the line is really short — a stale tick is dropped. */
export function isBackordered(row, product) {
  return row?.backordered === true && !row.is_custom && shortfall(product, row.quantity) > 0;
}

export const placeText = (n) => {
  const v = Number(n);
  const t = v % 100;
  const s = t >= 11 && t <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[v % 10] || 'th';
  return `${v}${s} in line`;
};

export const sourceText = (a) => {
  if (a.source === 'collection') return a.collection_name ? `Collection: ${a.collection_name}` : 'Collection (since deleted)';
  return a.source === 'stock_edit' ? 'Stock update' : 'Returned stock';
};

/** Toast text after stock went to waiting backorders. '' when none did. */
export function filledText(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return `Backorders filled: ${list.map((a) => `${a.quantity} × ${a.sku} to invoice #${a.invoice_id}`).join(', ')}`;
}
