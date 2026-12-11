// src/utils/workshopFind.js — the workshop phone home's search box (owner, 11 Dec 2026).
// Mirrors classifyQuery in lib/workshopFind.js (the server is the authority; the smoke checks the
// two agree). Pure and JSX-free so node can import it.

const MAX_DIGITS = 8;

/** { kind: 'lot', lot, digits } | { kind: 'invoice', invoice } | { kind: null } */
export function classifyQuery(raw) {
  const q = String(raw ?? '').replace(/\s+/g, '').toUpperCase();
  if (new RegExp(`^[0-9]{1,${MAX_DIGITS}}$`).test(q)) return { kind: 'invoice', invoice: q };
  const m = q.match(new RegExp(`^L([0-9]{1,${MAX_DIGITS}})$`));
  if (m) {
    const digits = m[1].replace(/^0+/, '');
    return digits ? { kind: 'lot', lot: q, digits } : { kind: null };
  }
  return { kind: null };
}

/** What the box will search for, shown under it as the user types. */
export function queryHint(raw) {
  const q = classifyQuery(raw);
  if (q.kind === 'lot') return `Lot number ${q.lot}`;
  if (q.kind === 'invoice') return `Invoice number ${q.invoice}`;
  return String(raw ?? '').trim() ? 'Lot numbers start with L (e.g. L00012); invoice numbers are all digits (e.g. 19545)' : '';
}

export const WORKSHOP_FIND_ERROR = 'Enter an invoice number (all digits, e.g. 19545) or a lot number (starts with L, e.g. L00012)';
