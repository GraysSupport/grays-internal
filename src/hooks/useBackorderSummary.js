import { useEffect, useState } from 'react';
import { identityHeaders } from '../utils/workshopAccess';

// P62: { ready, waiting: { SKU: units already on backorder } }. Not ready (before migration 0029, a
// workshop login, or a failed load) → the Backorder tick stays hidden.
export default function useBackorderSummary(enabled = true) {
  const [state, setState] = useState({ ready: false, waiting: {} });
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    (async () => {
      try {
        const r = await fetch('/api/backorders?summary=1', { headers: identityHeaders() });
        const d = r.ok ? await r.json() : null;
        if (live && d?.ready) setState({ ready: true, waiting: d.waiting_by_sku || {} });
      } catch { /* the tick stays hidden */ }
    })();
    return () => { live = false; };
  }, [enabled]);
  return state;
}
