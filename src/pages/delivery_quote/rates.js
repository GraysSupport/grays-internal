// P37c (owner-approved spec 10 Dec 2026 §6 "Rates admin") — superadmin only.
// Shows the active delivery rate version (zones, size factors, tiers, sample sizes). Editing never
// changes live prices: "Save as draft" creates a new draft version; a superadmin must approve a draft
// to make it active. Nothing applies automatically.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import { authHeaders, getRoles, hasAnyRole } from '../../utils/auth';
import { endExpiredSession } from '../../utils/session';
import { formatAud } from './index';

const BRAND_RED = '#B50B1D';
const MODES = ['fixed', 'guide', 'quote'];
const pct = (s) => `${Math.round(Number(s) * 100)}%`;

function VersionTables({ version, edit, onZone, onFactor, onTier, base }) {
  const baseZone = new Map((base?.zones || []).map((z) => [z.key, z]));
  const baseFactor = new Map((base?.factors || []).map((f) => [f.key, f]));
  const changed = (a, b) => (base ? String(a ?? '') !== String(b ?? '') : false);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="overflow-x-auto">
        <table className="w-full border text-sm" aria-label={`Zones ${version.label}`}>
          <thead className="bg-gray-100"><tr><th className="border px-2 py-1 text-left">Zone</th><th className="border px-2 py-1">Mode</th><th className="border px-2 py-1">Base (treadmill)</th><th className="border px-2 py-1">Guide</th><th className="border px-2 py-1">Jobs</th></tr></thead>
          <tbody>
            {version.zones.map((z) => {
              const b = baseZone.get(z.key);
              return (
                <tr key={z.key}>
                  <td className="border px-2 py-1">{z.name}</td>
                  <td className={`border px-2 py-1 text-center ${changed(z.mode, b?.mode) ? 'bg-amber-50 font-semibold' : ''}`}>
                    {edit ? (
                      <select aria-label={`Mode ${z.name}`} value={z.mode} onChange={(e) => onZone(z.key, 'mode', e.target.value)} className="rounded border p-1">
                        {MODES.map((m) => <option key={m} value={m}>{m}</option>)}
                      </select>
                    ) : z.mode}
                  </td>
                  <td className={`border px-2 py-1 text-right ${changed(z.base_price, b?.base_price) ? 'bg-amber-50 font-semibold' : ''}`}>
                    {edit ? <input aria-label={`Base ${z.name}`} type="number" min="0" step="1" value={z.base_price ?? ''} onChange={(e) => onZone(z.key, 'base_price', e.target.value)} className="w-24 rounded border p-1 text-right" />
                      : z.base_price === null ? '—' : formatAud(z.base_price)}
                  </td>
                  <td className={`border px-2 py-1 text-right ${changed(z.guide_figure, b?.guide_figure) ? 'bg-amber-50 font-semibold' : ''}`}>
                    {edit ? <input aria-label={`Guide ${z.name}`} type="number" min="0" step="1" value={z.guide_figure ?? ''} onChange={(e) => onZone(z.key, 'guide_figure', e.target.value)} className="w-24 rounded border p-1 text-right" />
                      : z.guide_figure === null ? '—' : formatAud(z.guide_figure)}
                  </td>
                  <td className="border px-2 py-1 text-center">{z.sample_jobs ?? '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="space-y-3">
        <div className="overflow-x-auto">
          <table className="w-full border text-sm" aria-label={`Size factors ${version.label}`}>
            <thead className="bg-gray-100"><tr><th className="border px-2 py-1 text-left">Size category</th><th className="border px-2 py-1">Factor</th></tr></thead>
            <tbody>
              {version.factors.map((f) => (
                <tr key={f.key}>
                  <td className="border px-2 py-1">{f.label}</td>
                  <td className={`border px-2 py-1 text-center ${changed(f.factor, baseFactor.get(f.key)?.factor) ? 'bg-amber-50 font-semibold' : ''}`}>
                    {edit ? <input aria-label={`Factor ${f.label}`} type="number" min="0.05" max="5" step="0.05" value={f.factor ?? ''} onChange={(e) => onFactor(f.key, e.target.value)} className="w-20 rounded border p-1 text-right" />
                      : `×${Number(f.factor).toFixed(2)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {edit ? (
          <fieldset className="text-sm">
            <legend className="font-medium">Share of each extra item (biggest item 100%)</legend>
            <div className="mt-1 flex flex-wrap gap-3">
              {Object.keys(version.tiers || {}).filter((k) => k !== 'max_items').sort((a, b) => Number(a) - Number(b)).map((k) => (
                <label key={k} className="flex items-center gap-1">Item {k}
                  <input aria-label={`Tier item ${k}`} type="number" min="0" max="1" step="0.05" value={version.tiers[k]} onChange={(e) => onTier(k, e.target.value)} className="w-20 rounded border p-1 text-right" />
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="text-sm text-gray-700">
            Items: biggest 100%{Object.keys(version.tiers || {}).filter((k) => k !== 'max_items').sort((a, b) => Number(a) - Number(b)).map((k) => `, item ${k} ${pct(version.tiers[k])}`).join('')}.
            {' '}{(version.tiers?.max_items ?? 4) + 1}+ items: quote on request.
          </p>
        )}
      </div>
    </div>
  );
}

export default function DeliveryRatesPage() {
  const navigate = useNavigate();
  const allowed = useMemo(() => hasAnyRole(getRoles(), ['superadmin']), []);
  const [status, setStatus] = useState('loading');
  const [versions, setVersions] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null); // working copy of the active version
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/delivery-quote?resource=rates', { headers: authHeaders() });
      if (res.status === 401) { endExpiredSession(navigate); return; }
      if (res.status === 403) { setStatus('forbidden'); return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not load the rates');
      setVersions(Array.isArray(data.versions) ? data.versions : []);
      setStatus('ready');
    } catch (e) { setError(e.message); setStatus('error'); }
  }, [navigate]);

  useEffect(() => { if (!allowed) setStatus('forbidden'); else load(); }, [allowed, load]);

  const active = versions.find((v) => v.status === 'active');
  const drafts = versions.filter((v) => v.status === 'draft');

  const post = async (body, done) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await fetch('/api/delivery-quote?resource=rates', { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
      if (res.status === 401) { endExpiredSession(navigate); return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'That did not work');
      setNotice(done(data));
      await load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const saveDraft = () => {
    const zones = editing.zones.filter((z) => {
      const a = active.zones.find((x) => x.key === z.key);
      return a && (a.mode !== z.mode || String(a.base_price ?? '') !== String(z.base_price ?? '') || String(a.guide_figure ?? '') !== String(z.guide_figure ?? ''));
    }).map((z) => ({ key: z.key, mode: z.mode, base_price: z.base_price === '' ? null : z.base_price, guide_figure: z.guide_figure === '' ? null : z.guide_figure }));
    const factors = editing.factors.filter((f) => String(active.factors.find((x) => x.key === f.key)?.factor) !== String(f.factor)).map((f) => ({ key: f.key, factor: f.factor }));
    const tiersChanged = JSON.stringify(Object.entries(editing.tiers).map(([k, v]) => [k, Number(v)]).sort()) !== JSON.stringify(Object.entries(active.tiers).map(([k, v]) => [k, Number(v)]).sort());
    const tiers = tiersChanged ? Object.fromEntries(Object.entries(editing.tiers).map(([k, v]) => [k, Number(v)])) : undefined;
    post({ action: 'draft', notes, zones, factors, ...(tiers ? { tiers } : {}) }, (d) => { setEditing(null); setNotes(''); return `Saved as draft ${d.label}. Live prices have not changed — approve it below to make it active.`; });
  };
  const approve = (v) => {
    if (!window.confirm(`Make ${v.label} the live delivery rates? Every new quote will use it straight away.`)) return;
    post({ action: 'approve', id: v.id }, () => `${v.label} is now the live rate version.`);
  };
  const discard = (v) => {
    if (!window.confirm(`Discard draft ${v.label}? This cannot be undone.`)) return;
    post({ action: 'discard', id: v.id }, () => `Draft ${v.label} discarded.`);
  };

  const onZone = (key, field, value) => setEditing((e) => ({ ...e, zones: e.zones.map((z) => (z.key === key ? { ...z, [field]: value } : z)) }));
  const onFactor = (key, value) => setEditing((e) => ({ ...e, factors: e.factors.map((f) => (f.key === key ? { ...f, factor: value } : f)) }));
  const onTier = (k, value) => setEditing((e) => ({ ...e, tiers: { ...e.tiers, [k]: value } }));

  return (
    <div className="flex min-h-screen flex-col bg-gray-50 text-gray-900">
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      <header className="border-b bg-white max-sm:pt-16">
        <div className="px-4 py-4 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Delivery rates</h1>
          <p className="text-sm text-gray-700">Superadmin only. Changes are saved as a draft and only go live when a superadmin approves them. <Link to="/delivery-quote" className="underline">Back to the quote calculator</Link></p>
        </div>
      </header>
      <main className="w-full flex-1 space-y-4 p-4">
        {status === 'loading' && <p>Loading…</p>}
        {status === 'forbidden' && <p className="rounded border bg-white p-4">Only a superadmin can view and change delivery rates.</p>}
        {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-red-800">{error}</p>}
        {notice && <p role="status" className="rounded border border-green-200 bg-green-50 p-3 text-green-700">{notice}</p>}
        {status === 'ready' && active && (
          <section aria-label="Live rates" className="rounded-xl border bg-white p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">Live: {active.label}{active.jobs_used ? ` · fitted on ${active.jobs_used} jobs` : ''}</h2>
              {!editing && <button type="button" onClick={() => setEditing(JSON.parse(JSON.stringify(active)))} className="rounded border px-4 py-2 text-sm font-medium hover:bg-gray-50">Edit as a new draft</button>}
            </div>
            {editing ? (
              <>
                <VersionTables version={editing} edit onZone={onZone} onFactor={onFactor} onTier={onTier} base={active} />
                <label className="mt-3 block text-sm font-medium" htmlFor="dr-notes">Why (note for the approver)</label>
                <input id="dr-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className="mt-1 w-full rounded border p-2" />
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={saveDraft} disabled={busy} className="rounded-lg px-4 py-2 font-medium text-white disabled:opacity-50" style={{ backgroundColor: BRAND_RED }}>Save as draft</button>
                  <button type="button" onClick={() => setEditing(null)} className="rounded border px-4 py-2 text-sm">Cancel</button>
                </div>
              </>
            ) : <VersionTables version={active} />}
          </section>
        )}
        {status === 'ready' && drafts.map((d) => (
          <section key={d.id} aria-label={`Draft ${d.label}`} className="rounded-xl border border-amber-300 bg-white p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">Draft {d.label}{d.created_by ? ` by ${d.created_by}` : ''}{d.notes ? ` — ${d.notes}` : ''}</h2>
              <div className="flex gap-2">
                <button type="button" onClick={() => approve(d)} disabled={busy} className="rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50" style={{ backgroundColor: BRAND_RED }}>Approve and make live</button>
                <button type="button" onClick={() => discard(d)} disabled={busy} className="rounded border px-4 py-2 text-sm">Discard draft</button>
              </div>
            </div>
            <p className="mb-2 text-sm text-gray-700">Highlighted cells differ from the live version.</p>
            <VersionTables version={d} base={active} />
          </section>
        ))}
      </main>
    </div>
  );
}
