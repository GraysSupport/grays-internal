import { Fragment } from 'react';

// P62 (owner, 23 Dec 2026): one way to show a workorder's items in the lists. Items on backorder are
// purple (amber already means Important, red means money owing); the note says it in words as well.
const BACKORDER = 'font-medium text-purple-700';
const owedOn = (it) => Number(it?.backorder_qty) || 0;

function formatQty(q) {
  const n = Number(q);
  if (Number.isNaN(n)) return String(q ?? '');
  return Number.isInteger(n) ? String(n) : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** "2 × Rower (Reco), 1 × Bench (AT)" with backordered items in purple. */
export default function WorkorderItemsText({ items }) {
  if (!Array.isArray(items) || !items.length) return '—';
  return items.map((it, i) => {
    const text = `${formatQty(it.quantity)} × ${it.product_name || it.product_id || ''}${it.condition ? ` (${it.condition})` : ''}`;
    const owed = owedOn(it);
    return (
      <Fragment key={i}>
        {i > 0 && ', '}
        {owed > 0 ? <span className={BACKORDER} title={`On backorder: ${formatQty(owed)} of ${formatQty(it.quantity)} still to come`}>{text}</span> : text}
      </Fragment>
    );
  });
}

/** The automatic note. Worked out from the items, never typed into the notes: it goes once the stock is in. */
export function BackorderNote({ items, detail = false }) {
  const waiting = (Array.isArray(items) ? items : []).filter((it) => it.status !== 'Canceled' && owedOn(it) > 0);
  if (!waiting.length) return null;
  return (
    <div className={BACKORDER}>
      Item(s) on backorder{detail && `: ${waiting.map((it) => `${formatQty(owedOn(it))} × ${it.product_name || it.product_id}`).join(', ')}`}
    </div>
  );
}
