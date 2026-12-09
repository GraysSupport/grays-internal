// src/utils/ecomPopup.js — P19: the rows of GS's "Ecommerce checks pending" popup.
// Work Ordered workorders with E-Commerce unticked, plus Cancelled workorders whose website
// add-back needs a person (GET /api/workorder?resource=ecommerce-cancelled), marked `cancelled`.

export function ecomPopupRows(liveRows, cancelledRows) {
  const out = (liveRows || []).filter((w) => w?.ecommerce === false);
  const seen = new Set(out.map((w) => Number(w.workorder_id)));
  for (const w of Array.isArray(cancelledRows) ? cancelledRows : []) {
    if (!w || seen.has(Number(w.workorder_id))) continue;
    seen.add(Number(w.workorder_id));
    out.push({ ...w, cancelled: true });
  }
  return out;
}
