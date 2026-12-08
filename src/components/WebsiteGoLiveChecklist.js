// src/components/WebsiteGoLiveChecklist.js — P27 (owner approved 8 Dec 2026): a READ-ONLY
// "go-live checklist" card at the top of the superadmin Products → Website drift tab.
// It shows what has to be true for the website stock sync to run live, from the database and
// the env switches only. It changes nothing and never calls the website. Anyone the server
// refuses (not a superadmin) sees nothing.

import { useCallback, useEffect, useState } from 'react';
import { GO_LIVE_ICON, GO_LIVE_STATE_LABEL, goLiveSummary } from '../utils/goLiveChecklist';

const TONE = { ok: 'text-green-800', warn: 'text-amber-800', info: 'text-gray-700', unknown: 'text-gray-700' };

export default function WebsiteGoLiveChecklist() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/website-stock?resource=golive');
      setData(res.ok ? await res.json() : null);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (!data || !Array.isArray(data.items)) return null;

  return (
    <section aria-labelledby="golive-checklist" className="mb-6 rounded border bg-white p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 id="golive-checklist" className="font-semibold text-gray-900">Website sync go-live checklist</h3>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="rounded border border-gray-300 bg-white px-3 py-1 text-sm text-gray-900 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-[#B50B1D] disabled:opacity-50"
        >
          {loading ? 'Checking…' : 'Check again'}
        </button>
      </div>
      <p className={`mb-3 text-sm ${data.ready ? 'text-green-800' : 'text-amber-800'}`}>{goLiveSummary(data)}</p>
      <ul className="divide-y divide-gray-100 text-sm">
        {data.items.map((it) => (
          <li key={it.key} className="flex flex-wrap items-start gap-2 py-1.5">
            <span aria-hidden="true">{GO_LIVE_ICON[it.state] || GO_LIVE_ICON.unknown}</span>
            <span className="sr-only">{GO_LIVE_STATE_LABEL[it.state] || GO_LIVE_STATE_LABEL.unknown}:</span>
            <span className="font-medium text-gray-900">{it.label}</span>
            <span className={TONE[it.state] || TONE.unknown}>— {it.detail}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-gray-600">
        Read-only. This card changes nothing: dry run is switched in Vercel by the owner, never from the portal.
      </p>
    </section>
  );
}
