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

const NAME_MAX = 30;
const NOTE = 'Item(s) on backorder';
const waitingItems = (items) => (Array.isArray(items) ? items : []).filter((it) => it.status !== 'Canceled' && owedOn(it) > 0);
const itemName = (it) => it.product_name || it.product_id;
const shorten = (name) => { const s = String(name || 'Collection'); return s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1).trimEnd()}…` : s; };
const byDate = (a, b) => String(a.collection_date || '9999').localeCompare(String(b.collection_date || '9999')) || a.collection_id - b.collection_id;

function whenText(e, withYear) {
  if (e.status === 'Completed') return 'arrived';
  const d = e.collection_date ? new Date(`${String(e.collection_date).slice(0, 10)}T00:00:00`) : null;
  if (!d || Number.isNaN(d.getTime())) return 'no date yet';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });
}

/** The collections these items are expected from (attached by the server), earliest first, each once. */
function sourcesOf(waiting) {
  const byId = new Map();
  for (const it of waiting) {
    for (const e of it.backorder_expected || []) {
      if (!byId.has(e.collection_id)) byId.set(e.collection_id, { ...e, units: [] });
      byId.get(e.collection_id).units.push(`${formatQty(e.quantity)} × ${itemName(it)}`);
    }
  }
  return [...byId.values()].sort(byDate);
}

/** " (Anytime Wyoming - 4 Jan, +1 more)", or '' when no collection has it. */
function sourceNote(waiting) {
  const [first, ...rest] = sourcesOf(waiting);
  return first ? ` (${shorten(first.name)} - ${whenText(first)}${rest.length ? `, +${rest.length} more` : ''})` : '';
}

/** Full names, dates and units for the tooltip, and what no collection has yet. Undefined when there is no source. */
function sourceTitle(waiting) {
  const sources = sourcesOf(waiting);
  if (!sources.length) return undefined;
  const missing = waiting
    .filter((it) => !it.is_custom) // P63: no collection ever brings an Other item
    .map((it) => [it, Math.round((owedOn(it) - (it.backorder_expected || []).reduce((s, e) => s + Number(e.quantity), 0)) * 1000) / 1000])
    .filter(([, n]) => n > 0)
    .map(([it, n]) => `${formatQty(n)} × ${itemName(it)}`);
  return `Expected from ${sources.map((e) => `${e.name || 'Collection'} - ${whenText(e, true)} (${e.units.join(', ')})`).join('; ')}`
    + (missing.length ? `. No collection yet for ${missing.join(', ')}` : '');
}

/** The automatic note as plain text (print). '' when nothing is on backorder. */
export function backorderNoteText(items) {
  const waiting = waitingItems(items);
  return waiting.length ? `${NOTE}${sourceNote(waiting)}` : '';
}

/** The note plus the full collection names behind "…" and "+1 more", for search. */
export function backorderSearchText(items) {
  return [backorderNoteText(items), sourceTitle(waitingItems(items))].filter(Boolean).join(' ');
}

/** The automatic note. Worked out from the items, never typed into the notes: it goes once the stock is in. */
export function BackorderNote({ items, detail = false }) {
  const waiting = waitingItems(items);
  if (!waiting.length) return null;
  if (!detail) return <div className={BACKORDER} title={sourceTitle(waiting)}>{backorderNoteText(items)}</div>;
  return (
    <div className={BACKORDER}>
      {NOTE}:{' '}
      {waiting.map((it, i) => (
        <Fragment key={it.workorder_items_id ?? i}>
          {i > 0 && ', '}
          <span title={sourceTitle([it])}>{`${formatQty(owedOn(it))} × ${itemName(it)}${sourceNote([it])}`}</span>
        </Fragment>
      ))}
    </div>
  );
}
