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

/** Debounced lookup. status: idle | loading | ready | unavailable */
export default function usePlaceSearch(query, { delay = 250 } = {}) {
  const [state, setState] = useState({ matches: [], status: 'idle', query: '' });
  useEffect(() => {
    const q = String(query || '').trim();
    if (!isSearchable(q)) { setState({ matches: [], status: 'idle', query: q }); return undefined; }
    let gone = false;
    setState((s) => ({ ...s, status: 'loading' }));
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
