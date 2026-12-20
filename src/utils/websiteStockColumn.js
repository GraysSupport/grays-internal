// src/utils/websiteStockColumn.js — G25c: the Products page "Website stock" cell and the drift
// report labels. Data comes from GET /api/website-stock (read-only; lib/websiteStockView.js).

/** One product's website stock → { text, tone: 'ok' | 'warn' | 'muted' } */
export function websiteStockCell(item) {
  if (!item) return { text: '—', tone: 'muted' };
  // Found on the website but draft / private — customers can't see or buy it.
  if (item.published === false && item.website != null && ['match', 'mismatch'].includes(item.state)) {
    return { text: `${item.website} (not published)`, tone: 'warn' };
  }
  const n = item.website;
  switch (item.state) {
    case 'match': return { text: String(n), tone: 'ok' };
    case 'mismatch': return { text: String(n), tone: 'warn' };
    case 'not_on_website': return { text: 'not on website', tone: 'muted' };
    case 'not_tracked': return { text: 'stock not tracked', tone: 'muted' };
    case 'skipped': return { text: n == null ? 'not synced' : `${n} (not synced)`, tone: 'muted' };
    case 'unknown': return { text: "couldn't read", tone: 'warn' };
    default: return { text: '—', tone: 'muted' };
  }
}

export const DRIFT_STATE_LABEL = {
  mismatch: 'Different',
  not_on_website: 'Not on website',
};

/** Melbourne date + time for "checked at" lines. */
export function melbourneTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/**
 * P18: the superadmin dashboard "Website drift" tile, from the stored weekly report
 * (GET /api/website-stock?resource=report). null when there is no report → the tile is hidden.
 * Differences = products whose website stock differs + products not on the website (= the report's
 * rows, as on Products → Website drift). Review I1/I3/M4: never a false all-clear — a report that
 * couldn't read the website (all or some products "unknown"), an old report and sample data all say so.
 * @returns {null | { count, text, when, notes: string[], warn: boolean, label: string }}
 */
export const DRIFT_STALE_DAYS = 8;
export function driftTileSummary(report, now = new Date()) {
  if (!report) return null;
  const c = report.counts || {};
  // P50: the dashboard asks for the counts-only summary (no rows); every stored report since G25c carries
  // mismatches + notOnWebsite, so the rows fallback below only matters for the full report.
  const count = Number.isFinite(c.mismatches) || Number.isFinite(c.notOnWebsite)
    ? (Number(c.mismatches) || 0) + (Number(c.notOnWebsite) || 0)
    : (Array.isArray(report.rows) ? report.rows.length : 0);
  const checked = Number(c.checked) || 0;
  const unknown = Number(c.unknown) || 0;
  const allUnknown = checked > 0 && unknown >= checked;
  let text;
  if (allUnknown) text = "Couldn't read the website";
  else if (count === 0 && unknown > 0) text = `No differences in ${checked - unknown} of ${checked} products`;
  else text = count === 0 ? 'No differences' : count === 1 ? '1 difference' : `${count} differences`;

  const at = report.checkedAt || report.createdAt;
  const t = at ? new Date(at) : null;
  const valid = t && !Number.isNaN(t.getTime());
  const stale = valid && now - t > DRIFT_STALE_DAYS * 24 * 60 * 60 * 1000;
  const when = !valid ? '' : stale
    ? t.toLocaleDateString('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short', year: 'numeric' })
    : melbourneTime(at);

  const notes = [];
  if (!allUnknown && (unknown > 0 || report.status === 'partial')) {
    notes.push(unknown > 0 ? `Partial check — ${unknown} product${unknown === 1 ? '' : 's'} could not be read` : 'Partial check — some products could not be read');
  }
  if (stale) notes.push('Out of date — the weekly check may not be running');
  if (report.source === 'mock') notes.push('Sample website data (no website connection here)');

  const warn = count > 0 || allUnknown || unknown > 0 || stale;
  const label = [`Website drift: ${text}`, when ? `checked ${when}` : '', ...notes].filter(Boolean).join('. ');
  return { count, text, when, notes, warn, label };
}
