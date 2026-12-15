// lib/deliveryPricing.js — P37a (owner-approved spec 10 Dec 2026, feature-plan-2026-12-10-delivery-
// calculator-p37.md). PURE delivery-quote arithmetic: no database, no network, no AI.
//
// Price = zone base (the zone's treadmill price, inc-GST) × Σ (item size factor × tier share),
// items expanded by quantity and sorted biggest factor first; shares 100% / 60% / 30% / 30%
// (tiers JSON on the rate version). Only the final figure is rounded, to the nearest price ending
// in 9. 5+ items are still priced — every extra item at the last share (30%) — with a warning to
// quote them separately to confirm (owner, 11 Dec 2026; was "quote on request" before). Guide zones
// show the price flagged "logistics to confirm"; quote zones show "Quote on request" (+ a guide
// where there is data). Never applies free delivery; never mentions shipping time.

export const PHONE = '1300 769 556';
const TREADMILL = 1;
export const MAX_UNITS = 200; // review: a typed 1,000,000 must not build a million-row array

/** Nearest whole-dollar price ending in 9 (476 → 479, 581 → 579); ties go up. 0 stays 0. */
export function roundToNine(x) {
  const n = Number(x);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const lo = Math.floor((n - 9) / 10) * 10 + 9;
  const hi = lo + 10;
  if (lo < 0) return hi;
  return n - lo < hi - n ? lo : hi;
}

/** AUD, GST-inclusive display: $1,219 (cents only when not a whole dollar). */
export function formatAud(n) {
  const v = Number(n);
  const whole = Math.abs(v - Math.round(v)) < 0.005;
  return `$${v.toLocaleString('en-AU', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

/** Several zones for one postcode → the dearer one (spec §8.3). */
export function pickZone(matches) {
  if (!Array.isArray(matches) || !matches.length) return null;
  const price = (m) => Number(m.base_price ?? m.guide_figure ?? 0); // a quote zone counts at its guide (as the seed does)
  return [...matches].sort((a, b) => price(b) - price(a))[0].zone_key;
}

function shareFor(index, tiers) {
  if (index === 0) return 1;
  const max = Number(tiers?.max_items) || 4;
  const key = String(Math.min(index + 1, max));
  const s = Number(tiers?.[key]);
  return Number.isFinite(s) ? s : 0;
}

/**
 * @param {{ zone: null | { key, name, mode: 'fixed'|'guide'|'quote', base_price: number|null, guide_figure: number|null },
 *           items: { label: string, category: string|null, factor: number|null, qty?: number }[],
 *           tiers: { [n: string]: number, max_items: number }, installation?: boolean }} input
 */
export function priceQuote({ zone, items, tiers, installation = false }) {
  const flags = [];
  const units = [];
  for (const it of items || []) {
    const qty = Math.max(0, Math.floor(Number(it.qty ?? 1)));
    const known = it.factor !== null && it.factor !== undefined && Number.isFinite(Number(it.factor));
    if (!known && !flags.includes('uncategorised')) flags.push('uncategorised');
    // P42 review I1: a category worked out from the product name is priced, but flagged for checking.
    const guessed = known && it.guessed === true;
    if (guessed && !flags.includes('guessed_category')) flags.push('guessed_category');
    for (let i = 0; i < qty; i += 1) units.push({ label: it.label, category: it.category ?? null, factor: known ? Number(it.factor) : TREADMILL, ...(guessed ? { guessed: true } : {}) });
  }
  if (units.length > MAX_UNITS) {
    return { mode: 'error', total: null, guide: null, base: null, lines: [], flags, message: `Too many items for one quote (more than ${MAX_UNITS}) — ask logistics.` };
  }
  if (installation) flags.push('installation');
  const notes = [];
  if (flags.includes('uncategorised')) notes.push('An item has no size category and is priced as a treadmill — please check.');
  if (flags.includes('guessed_category')) notes.push("An item's size category was worked out from its name — please check it on Products.");
  if (installation) notes.push('Installation: logistics to quote.');
  if (!units.length) return { mode: 'error', total: null, guide: null, base: null, lines: [], flags, message: 'Add at least one item.' };

  units.sort((a, b) => b.factor - a.factor);
  const lines = units.map((u, i) => ({ ...u, share: shareFor(i, tiers) }));
  const maxItems = Number(tiers?.max_items) || 4;

  if (!zone) {
    flags.push('unknown_postcode');
    return { mode: 'quote', total: null, guide: null, base: null, lines: lines.map((l) => ({ ...l, amount: null })), flags,
      message: ['Quote on request — this postcode is not in a delivery zone yet.', ...notes].join(' ') };
  }

  const base = zone.mode === 'quote' ? (zone.guide_figure ?? null) : zone.base_price;
  const priced = base === null || base === undefined ? null : lines.map((l) => ({ ...l, amount: Math.round(Number(base) * l.factor * l.share * 100) / 100 }));
  // Cents first, so float noise at an exact tie (483.9999…) can't flip the rounding.
  const figure = priced ? roundToNine(Math.round(priced.reduce((s, l) => s + l.amount, 0) * 100) / 100) : null;
  const outLines = priced || lines.map((l) => ({ ...l, amount: null }));

  if (zone.mode === 'quote') {
    return { mode: 'quote', total: null, guide: figure, base: null, lines: outLines, flags,
      message: [`Quote on request${figure ? ` (guide ${formatAud(figure)}, logistics to confirm)` : ''}.`, ...notes].join(' ') };
  }
  // Owner, 11 Dec 2026: 5+ items keep a price (extra items at the last share) instead of "quote on
  // request", with a warning that it may be inaccurate and to quote separately to confirm.
  if (units.length > maxItems) {
    flags.push('five_plus');
    notes.unshift(`Quotes for ${maxItems + 1} or more items may be inaccurate — please quote separately to confirm.`);
  }
  if (zone.mode === 'guide') {
    flags.push('guide');
    return { mode: 'guide', total: figure, guide: null, base: Number(base), lines: outLines, flags,
      message: [`Guide price — logistics to confirm.`, ...notes].join(' ') };
  }
  return { mode: 'fixed', total: figure, guide: null, base: Number(base), lines: outLines, flags, message: notes.join(' ') };
}

/** One plain sentence for email or chat (spec §6 "Copy quote text"). */
export function quoteText(quote, { zoneName, postcode } = {}) {
  if (quote.mode === 'error') return `${quote.message} Questions? Call ${PHONE}.`;
  const where = [postcode, zoneName].filter(Boolean).join(', ');
  const at = where ? ` to ${where}` : '';
  const items = quote.lines?.length === 1 ? '1 item' : `${quote.lines?.length || 0} items`;
  let s;
  if (quote.mode === 'fixed') s = `Delivery${at} for ${items}: ${formatAud(quote.total)} (GST inclusive).`;
  else if (quote.mode === 'guide') s = `Delivery${at} for ${items}: ${formatAud(quote.total)} (GST inclusive) — a guide price our logistics team will confirm.`;
  else s = `Delivery${at} for ${items}: quote on request${quote.guide ? ` (guide ${formatAud(quote.guide)} GST inclusive, logistics to confirm)` : ''}.`;
  // 5+ items: never sent to a customer as a firm price.
  if (quote.flags?.includes('five_plus') && quote.mode === 'fixed') s = s.replace(' (GST inclusive).', ' (GST inclusive) — an estimate for this many items; our logistics team will confirm.');
  if (quote.flags?.includes('installation')) s += ' Installation: logistics to quote.';
  s += ' Preparation starts from first payment; delivery is booked once it is complete and the balance is paid.';
  return `${s} Questions? Call ${PHONE}.`;
}
