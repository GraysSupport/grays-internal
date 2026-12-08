// src/utils/collectionWebsite.js — G25e2: wording for the collection page's "Apply Stock to
// Website" dialog. The data comes from GET /api/collections?resource=website&id= (superadmin
// incl. GS + the marketing lead only).

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The confirmation before anything is sent (item count + total quantity). */
export function sendConfirmText({ items, units, dryRun = false }) {
  const what = `${plural(items, 'item', 'items')} (${plural(units, 'unit', 'units')})`;
  if (dryRun) return `Dry run: record ${what} as "would send" — nothing is written to the website?`;
  return `Send ${what} to the website?`;
}

/** E-D5: any status is allowed, with a warning before Completed. */
export function notCompletedWarning(status) {
  if (status === 'Completed') return null;
  return `This collection is not Completed yet (status: ${status || 'unknown'}). You can still send it, e.g. to list stock before it arrives.`;
}

/** E-D7: the reminder next to "Apply Stock & Cost". */
export function reminderText(n) {
  const k = Number(n) || 0;
  if (k <= 0) return null;
  return `${plural(k, 'item', 'items')} not on the website yet`;
}

export function canTick(item) {
  return item?.state === 'ok' && Number(item?.remaining) > 0;
}

/**
 * P21: "Sent 2 by GS, 20 Nov · 1 by GM, 22 Nov (dry run)" — who sent a line's SKU to the website
 * and when (Melbourne date). Rows that only count as sent say so (dry run / waiting / needs you).
 */
const SEND_STATE = { dry_run: 'dry run', pending: 'waiting', failed: 'failed — will retry', sending: 'sending', needs_human: 'needs you' };
export function sentByText(sends) {
  const list = Array.isArray(sends) ? sends : [];
  if (!list.length) return '';
  const day = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short' });
  };
  const parts = list.map((s) => {
    const who = s.by ? ` by ${s.by}` : '';
    const when = day(s.at);
    const state = SEND_STATE[s.status] ? ` (${SEND_STATE[s.status]})` : '';
    return `${Number(s.qty) || 0}${who}${when ? `, ${when}` : ''}${state}`;
  });
  return `Sent ${parts.join(' · ')}`;
}