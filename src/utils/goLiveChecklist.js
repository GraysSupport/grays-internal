// src/utils/goLiveChecklist.js — P27: wording for the website go-live checklist card
// (Products → Website drift tab, superadmin only). Data: GET /api/website-stock?resource=golive.

export const GO_LIVE_ICON = { ok: '✅', warn: '⚠️', info: 'ℹ️', unknown: '❔' };
export const GO_LIVE_STATE_LABEL = { ok: 'OK', warn: 'Needs attention', info: 'Information', unknown: "Couldn't check" };

/** One line above the list. */
export function goLiveSummary({ ready, live }) {
  if (live && ready) return 'Website sync is live and everything below is in place.';
  if (live) return 'Website sync is live, but something below needs attention.';
  if (ready) return 'Everything is in place — ready to switch dry run off.';
  return 'Not ready to go live yet — see the items marked ⚠️ or ❔.';
}
