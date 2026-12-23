// src/utils/backorder.js — P62: the Backorder tick and the Backorders page. Display rules only; the
// server decides (lib/backorders.js).

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** How many of `quantity` aren't in stock for this product (0 = no backorder needed). */
export function shortfall(product, quantity) {
  if (!product) return 0;
  const have = Math.max(0, num(product.stock));
  return Math.max(0, Math.round((num(quantity) - have) * 1000) / 1000);
}

/** The product with the stock left for a row, after the rows above it for the same product. */
export function afterRowsAbove(product, rowsAbove) {
  if (!product) return product;
  const used = (rowsAbove || []).reduce((s, r) => s + (!r.is_custom && String(r.product_id) === String(product.sku) ? num(r.quantity) : 0), 0);
  return used ? { ...product, stock: Math.max(0, num(product.stock) - used) } : product;
}

/** Send `backordered: true` only while the line is really short — a stale tick is dropped. */
export function isBackordered(row, product) {
  if (row?.is_custom) return row.backordered === true; // P63: an Other item has no stock to compare with
  return row?.backordered === true && shortfall(product, row.quantity) > 0;
}

/** May this saved item be put on backorder? (Not started, open workorder; a product only once, an Other item again once it has arrived.) */
export function canRaiseBackorder(it, wo) {
  const saved = (wo?.items || []).find((x) => x.workorder_items_id === it.workorder_items_id) || it;
  return wo?.status === 'Work Ordered' && (it.is_custom ? !(num(it.backorder_qty) > 0) : it.product_id !== 'OTHER' && !it.backordered_at)
    && it.status === 'Not in Workshop' && saved.status === 'Not in Workshop';
}

export const placeText = (n) => {
  const v = Number(n);
  const t = v % 100;
  const s = t >= 11 && t <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[v % 10] || 'th';
  return `${v}${s} in line`;
};

export const sourceText = (a) => {
  if (a.is_custom) return 'Marked as arrived';
  if (a.source === 'collection') return a.collection_name ? `Collection: ${a.collection_name}` : 'Collection (since deleted)';
  return a.source === 'stock_edit' ? 'Stock update' : 'Returned stock';
};

/** Toast text after stock went to waiting backorders. '' when none did. */
export function filledText(list) {
  if (!Array.isArray(list) || !list.length) return '';
  return `Backorders filled: ${list.map((a) => `${a.quantity} × ${a.sku} to invoice #${a.invoice_id}`).join(', ')}`;
}
