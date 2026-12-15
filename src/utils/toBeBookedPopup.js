// src/utils/toBeBookedPopup.js — P43 one-time "Recently completed — to be booked" popup helpers
// (owner, 11 Dec 2026). Server side: lib/toBeBookedPopup.js (roles from the signed login token).
import { identityHeaders } from './workshopAccess';
import { getRoles, hasAnyRole } from './auth';

// Display only — the server (lib/toBeBookedPopup.js TO_BE_BOOKED_POPUP_ROLES) decides.
export const TO_BE_BOOKED_POPUP_ROLES = ['superadmin', 'logistics'];
const DISMISS_KEY = 'tbbPopupDismissed';

export function canShowToBeBookedPopup(roles = getRoles()) {
  return hasAnyRole(roles, TO_BE_BOOKED_POPUP_ROLES);
}

/** Best-effort: true when the server accepted it. Never throws. */
export async function markToBeBookedSeen({ deliveryId, workorderId } = {}) {
  try {
    const qs = workorderId != null ? `&workorder_id=${encodeURIComponent(workorderId)}` : '';
    const r = await fetch(`/api/delivery?resource=to-be-booked-popup${qs}`, {
      method: 'POST',
      headers: identityHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(deliveryId != null ? { delivery_id: deliveryId } : {}),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** The deliveries showing when the user pressed Close (this browser session). */
export function popupSignature(rows) {
  return (rows || []).map((r) => r.delivery_id).sort((a, b) => a - b).join(',');
}
function dismissedIds() {
  try {
    const raw = sessionStorage.getItem(DISMISS_KEY) || '';
    return new Set(raw.split(',').filter(Boolean).map(Number));
  } catch { return new Set(); }
}
/** Closed → stays closed until a delivery arrives that wasn't showing then (one leaving doesn't count). */
export function wasDismissed(rows) {
  const seen = dismissedIds();
  if (!seen.size) return false;
  return (rows || []).every((r) => seen.has(Number(r.delivery_id)));
}
export function rememberDismissed(rows) {
  const ids = dismissedIds();
  for (const r of rows || []) ids.add(Number(r.delivery_id));
  try { sessionStorage.setItem(DISMISS_KEY, [...ids].sort((a, b) => a - b).join(',')); } catch { /* private mode */ }
}

export function formatItems(items) {
  if (!Array.isArray(items) || !items.length) return '—';
  return items.map((it) => `${Number(it.quantity) || it.quantity} × ${it.product_name || it.product_id || ''}`).join(', ');
}

export function formatPlace(row) {
  const parts = [row?.delivery_suburb, row?.delivery_state].filter(Boolean);
  return parts.length ? parts.join(', ') : '—';
}

export function formatCompletedAt(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
