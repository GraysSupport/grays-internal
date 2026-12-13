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

/** The set of rows the user closed the popup on, so switching pages doesn't re-pop the same list. */
export function popupSignature(rows) {
  return (rows || []).map((r) => r.delivery_id).sort((a, b) => a - b).join(',');
}
export function wasDismissed(rows) {
  try { return sessionStorage.getItem(DISMISS_KEY) === popupSignature(rows); } catch { return false; }
}
export function rememberDismissed(rows) {
  try { sessionStorage.setItem(DISMISS_KEY, popupSignature(rows)); } catch { /* private mode */ }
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
