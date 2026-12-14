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
 * Differences = products whose website stock differs + products not on the website.
 * @returns {null | { count: number, text: string, when: string, partial: boolean }}
 */
export function driftTileSummary(report) {
  if (!report) return null;
  const c = report.counts;
  const count = c && (Number.isFinite(c.mismatches) || Number.isFinite(c.notOnWebsite))
    ? (Number(c.mismatches) || 0) + (Number(c.notOnWebsite) || 0)
    : (Array.isArray(report.rows) ? report.rows.length : 0);
  const text = count === 0 ? 'No differences' : count === 1 ? '1 difference' : `${count} differences`;
  return { count, text, when: melbourneTime(report.checkedAt || report.createdAt), partial: report.status === 'partial' };
}
