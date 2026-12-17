// Owner request 11 Dec 2026 (on top of P37c): type-ahead postcode / suburb search over the delivery
// postcode reference list (migration 0021, delivery_zone_postcode), shared by the Delivery Quote
// calculator and the create-workorder form. Reads GET /api/delivery-quote?resource=zones&q= — the
// server decides who may use it; when it refuses or the table isn't there yet (before 0021 on
// Production) the hook just returns no suggestions and typing works as before.
import { useEffect, useState } from 'react';
import { authHeaders } from '../utils/auth';

/** Search once the query is 3+ digits (postcode or prefix) or 3+ letters (suburb). */
export const isSearchable = (q) => {
  const s = String(q || '').trim();
  return /^\d{3,4}$/.test(s) || (/[a-z]/i.test(s) && s.length >= 3);
};

const titleCase = (s) => String(s).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

/**
 * One option per suburb from the server's postcode rows. A digit query lists every suburb of the
 * matching postcode(s); a word query lists only the suburbs whose name contains it.
 * @returns {{ key, suburb, postcode, state, zone_name, mode }[]}
 */
export function suburbOptions(matches, query, limit = 30) {
  const q = String(query || '').trim().toLowerCase();
  const digits = /^\d+$/.test(q);
  const out = [];
  for (const m of matches || []) {
    const names = String(m.localities || '').split(',').map((s) => s.trim()).filter(Boolean);
    const shown = digits ? names : names.filter((n) => n.toLowerCase().includes(q));
    for (const n of shown) {
      out.push({ key: `${m.postcode}-${m.state}-${n}`, suburb: titleCase(n), postcode: m.postcode, state: m.state, zone_name: m.zone_name || null, mode: m.mode || null });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * P41: the postcode saved with a delivery — a full 4-digit postcode, else null (never a half-typed one).
 * The form passes it only while the suburb + state + postcode are still exactly as picked from the list
 * (review I1/I2: any hand edit after a pick drops it, so a postcode never disagrees with the suburb).
 */
export const postcodeForSave = (postcode) => (/^\d{4}$/.test(String(postcode ?? '').trim()) ? String(postcode).trim() : null);

/**
 * P41: the warning under Delivery Suburb when a typed suburb is not in the postcode list (free text is
 * still allowed — this only asks staff to check the spelling). No warning once a place is picked, while
 * the search for exactly this text is still running, or when the list can't be reached.
 * @param {{ suburb: string, picked: boolean, search: { status: string, query: string }, options: { suburb: string }[] }} p
 */
export function placeListNote({ suburb, picked, search, options }) {
  const typed = String(suburb || '').trim().toLowerCase();
  if (picked || !typed) return null;
  if (search?.status !== 'ready' || String(search.query || '').trim().toLowerCase() !== typed) return null;
  // Review M3: an exact name typed by hand is fine, but only a picked place saves its postcode.
  if ((options || []).some((o) => String(o.suburb || '').toLowerCase() === typed)) return 'Pick it from the list to save its postcode with the delivery.';
  return 'Not in the postcode list — check the spelling or pick a suburb from the list. You can still save it as typed.';
}

// P11 (owner approved 14 Dec 2026): the customer's own state + postcode (migration 0027). Shared by Edit
// Customer and, since P47 (16 Dec 2026), the "+ Add Customer" popup.
export const CUSTOMER_STATES = ['VIC', 'NSW', 'ACT', 'TAS', 'QLD', 'WA', 'SA', 'NT'];
/** One option per postcode + state from the postcode list (localities shown as a hint). */
export function postcodeOptions(matches = [], limit = 12) {
  const seen = new Set();
  const out = [];
  for (const m of matches) {
    const key = `${m.postcode}-${m.state}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const places = String(m.localities || '').split(',').map((x) => x.trim()).filter(Boolean);
    out.push({ key, postcode: m.postcode, state: m.state, hint: places.slice(0, 3).join(', ') + (places.length > 3 ? ' …' : '') });
    if (out.length >= limit) break;
  }
  return out;
}
/** The postcode box takes digits only, 4 at most. */
export const postcodeInput = (value) => String(value ?? '').replace(/\D/g, '').slice(0, 4);
/**
 * Review m (P11): a full postcode typed without picking — if the list has it under exactly ONE state,
 * that state; otherwise null (leave the state as it is).
 */
export function onlyStateFor(postcode, search) {
  if (!/^\d{4}$/.test(String(postcode || '')) || search?.status !== 'ready' || search.query !== postcode) return null;
  const states = [...new Set((search.matches || []).filter((m) => m.postcode === postcode).map((m) => m.state))];
  return states.length === 1 ? states[0] : null;
}

/** Debounced lookup. status: idle | loading | ready | unavailable */
export default function usePlaceSearch(query, { delay = 250 } = {}) {
  const [state, setState] = useState({ matches: [], status: 'idle', query: '' });
  useEffect(() => {
    const q = String(query || '').trim();
    if (!isSearchable(q)) { setState({ matches: [], status: 'idle', query: q }); return undefined; }
    let gone = false;
    // Review m1: drop the previous suggestions at once, so a new postcode never shows the old list.
    setState({ matches: [], status: 'loading', query: q });
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/delivery-quote?resource=zones&q=${encodeURIComponent(q)}`, { headers: authHeaders() });
        const data = await res.json().catch(() => ({}));
        if (gone) return;
        if (!res.ok) { setState({ matches: [], status: 'unavailable', query: q }); return; }
        setState({ matches: Array.isArray(data.matches) ? data.matches : [], status: 'ready', query: q });
      } catch {
        if (!gone) setState({ matches: [], status: 'unavailable', query: q });
      }
    }, delay);
    return () => { gone = true; clearTimeout(t); };
  }, [query, delay]);
  return state;
}

/**
 * Review I1: keyboard for a type-ahead dropdown (combobox + listbox). ArrowDown / ArrowUp move the
 * highlight, Enter picks it, Escape closes. `count` options; `onPick(index)`; `onClose()`.
 * Returns { active, onKeyDown, reset } — render option i with id `${idPrefix}-${i}`, aria-selected
 * i === active, and give the input aria-activedescendant when active >= 0.
 */
export function useListKeyboard(count, onPick, onClose) {
  const [active, setActive] = useState(-1);
  useEffect(() => { setActive(-1); }, [count]);
  const onKeyDown = (e) => {
    if (e.key === 'Escape') { setActive(-1); onClose(); return; }
    if (!count) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % count); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a <= 0 ? count - 1 : a - 1)); }
    else if (e.key === 'Enter' && active >= 0 && active < count) { e.preventDefault(); onPick(active); setActive(-1); }
  };
  return { active, onKeyDown, reset: () => setActive(-1) };
}
