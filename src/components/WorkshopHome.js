// Workshop phone home (owner, 11 Dec 2026): workshop logins (technician / workshop / the WK kiosk)
// land on big quick-link buttons instead of the dashboard numbers, built for a phone.
//
// The main job: dispatch evidence. Scan a lot sticker with the phone camera (or type it), or type
// an invoice number — one box: all digits = invoice (e.g. 19545), starts with L = lot (e.g.
// L00012). A lot that is on a workorder opens its item's evidence straight away. A lot that is In
// Stock but not on a workorder yet asks the user to pick the workorder item it belongs to, right
// here, then opens the evidence. Server: GET /api/lots?resource=workshop-find (lib/workshopFind.js);
// assign = POST /api/lots?action=assign; evidence = the G18 panel (components/DispatchEvidencePanel).
import { useCallback, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  CalendarDays, Camera, ClipboardCheck, ClipboardList, LogOut, Search, Settings, Truck, Wrench,
} from 'lucide-react';
import CameraBarcodeScanner from './CameraBarcodeScanner';
import DispatchEvidencePanel, { DispatchEvidenceButton } from './DispatchEvidencePanel';
import { authHeaders } from '../utils/auth';
import { endExpiredSession } from '../utils/session';
import { classifyQuery, queryHint, WORKSHOP_FIND_ERROR } from '../utils/workshopFind';

const BRAND_RED = '#B50B1D';
const NO_CONNECTION = 'No connection — check the signal and try again';

const dateAU = (v) => {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
};

/** The quick links a workshop login may open (the server re-checks every page). */
export function workshopLinks({ user, navItems = [] }) {
  const isKiosk = String(user?.id || '').toUpperCase() === 'WK';
  const has = (key) => navItems.some((i) => i.key === key);
  const links = [];
  if (isKiosk) links.push({ key: 'workshop', label: 'Workshop jobs', to: '/workshop', Icon: Wrench });
  else {
    links.push({ key: 'current', label: 'Current workorders', to: '/delivery_operations', Icon: ClipboardList });
    links.push({ key: 'schedule', label: 'Delivery schedule', to: '/delivery_operations/schedule', Icon: CalendarDays });
    links.push({ key: 'to-be-booked', label: 'To be booked', to: '/delivery_operations/to-be-booked', Icon: Truck });
  }
  if (has('tech-checklist')) links.push({ key: 'tech-checklist', label: 'Tech checklist', to: '/tech-checklist', Icon: ClipboardCheck });
  links.push({ key: 'settings', label: 'Account settings', to: '/settings', Icon: Settings });
  return links;
}

function StatusChip({ children }) {
  return <span className="inline-block rounded bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">{children}</span>;
}

function AssignLot({ found, onAssigned }) {
  const navigate = useNavigate();
  const [picked, setPicked] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { lot, open_items: items = [] } = found;

  const assign = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/lots?action=assign', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ lot_id: lot.lot_id, workorder_items_id: picked.workorder_items_id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) { endExpiredSession(navigate); return; }
      if (!res.ok) {
        setError(data?.error === 'WRONG_MODEL'
          ? `Wrong model: the lot is ${data.lot_sku}, the item is ${data.item_sku}.`
          : (data?.error || `Could not assign (HTTP ${res.status})`));
        return;
      }
      toast.success(`${lot.lot_number} assigned to invoice ${picked.invoice_id || `WO ${picked.workorder_id}`}`);
      onAssigned();
    } catch {
      setError(NO_CONNECTION);
    } finally {
      setSaving(false);
    }
  };

  if (!found.can_assign) {
    return (
      <p className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
        {lot.lot_number} is {lot.status} and not on a workorder, so it can't take dispatch evidence.
      </p>
    );
  }
  if (!items.length) {
    return (
      <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        {lot.lot_number} isn't on a workorder yet, and no open workorder is waiting for a{' '}
        {lot.product_name || lot.product_sku} ({lot.product_sku}). Ask the office to add it to the workorder first.
      </p>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
      <p className="text-sm font-medium text-amber-900">
        {lot.lot_number} isn't on a workorder yet. Pick the workorder item it belongs to:
      </p>
      <ul className="mt-2 space-y-2">
        {items.map((it) => {
          const on = picked?.workorder_items_id === it.workorder_items_id;
          return (
            <li key={it.workorder_items_id}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => { setPicked(it); setError(''); }}
                className={`w-full min-h-[56px] rounded-lg border bg-white p-3 text-left text-sm ${on ? 'ring-2 ring-offset-1' : 'hover:bg-gray-50'}`}
                style={on ? { borderColor: BRAND_RED, '--tw-ring-color': BRAND_RED } : undefined}
              >
                <span className="block font-semibold">Invoice {it.invoice_id || '—'} · WO {it.workorder_id}</span>
                <span className="block text-gray-700">{it.product_name}{Number(it.quantity) > 1 ? ` × ${it.quantity}` : ''}</span>
                <span className="block text-xs text-gray-500">
                  {it.item_status}{it.date_created ? ` · ordered ${dateAU(it.date_created)}` : ''}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
      <button
        type="button"
        disabled={!picked || saving}
        onClick={assign}
        className="mt-3 w-full min-h-[52px] rounded-lg px-4 text-base font-semibold text-white disabled:opacity-50"
        style={{ backgroundColor: BRAND_RED }}
      >
        {saving ? 'Assigning…' : picked ? `Assign ${lot.lot_number} to invoice ${picked.invoice_id || `WO ${picked.workorder_id}`}` : 'Pick an item above'}
      </button>
    </div>
  );
}

function LotResult({ found, onAssigned, onBusyChange }) {
  const { lot } = found;
  return (
    <div className="rounded-xl border bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="font-mono text-xl font-bold">{lot.lot_number}</div>
        <StatusChip>{lot.status}</StatusChip>
      </div>
      <div className="mt-1 font-semibold">{lot.product_name || lot.product_sku}</div>
      <div className="text-sm text-gray-600">
        <span className="font-mono">{lot.product_sku}</span>{lot.serial_number ? ` · serial ${lot.serial_number}` : ''}
      </div>
      {found.assigned ? (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <span>On invoice <span className="font-semibold">{lot.invoice_id || '—'}</span> · WO {lot.workorder_id}</span>
            {lot.item_status && <StatusChip>{lot.item_status}</StatusChip>}
            <Link to={`/delivery_operations/workorder/${lot.workorder_id}`} className="text-blue-700 underline">Open workorder</Link>
          </div>
          <DispatchEvidencePanel workorderId={lot.workorder_id} itemId={lot.workorder_items_id} onBusyChange={onBusyChange} />
        </>
      ) : (
        <AssignLot found={found} onAssigned={onAssigned} />
      )}
    </div>
  );
}

function InvoiceResult({ found }) {
  return (
    <ul className="space-y-3">
      {found.workorders.map((w) => (
        <li key={w.workorder_id} className="rounded-xl border bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="text-lg font-bold">Invoice {w.invoice_id || '—'}</div>
            <StatusChip>{w.workorder_status}</StatusChip>
          </div>
          <div className="text-sm text-gray-600">
            WO {w.workorder_id}{w.date_created ? ` · ordered ${dateAU(w.date_created)}` : ''}{' · '}
            <Link to={`/delivery_operations/workorder/${w.workorder_id}`} className="text-blue-700 underline">Open workorder</Link>
          </div>
          <ul className="mt-3 divide-y rounded-lg border">
            {w.items.map((it) => (
              <li key={it.workorder_items_id} className="p-3 text-sm">
                <div className="font-medium">{it.product_name}{Number(it.quantity) > 1 ? ` × ${it.quantity}` : ''}</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-600">
                  {it.item_status && <StatusChip>{it.item_status}</StatusChip>}
                  {(it.lots || []).length
                    ? it.lots.map((l) => <span key={l} className="font-mono">{l}</span>)
                    : <span>No lot assigned</span>}
                </div>
              </li>
            ))}
            {!w.items.length && <li className="p-3 text-sm text-gray-600">No items on this workorder.</li>}
          </ul>
          <DispatchEvidenceButton
            workorderId={w.workorder_id}
            invoiceId={w.invoice_id}
            label="Add dispatch evidence"
            className="mt-3 inline-flex w-full min-h-[52px] items-center justify-center gap-2 rounded-lg bg-[#B50B1D] px-4 text-base font-semibold text-white hover:bg-[#8f0917]"
          />
        </li>
      ))}
    </ul>
  );
}

export default function WorkshopHome({ user, navItems, onLogout }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [camera, setCamera] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [found, setFound] = useState(null);
  const [searched, setSearched] = useState('');
  const inputRef = useRef(null);
  // Only the latest search may change the screen (a slow reply must not replace a newer one).
  const latest = useRef(0);
  // The lot's evidence panel is uploading: a new search would unmount it and cancel the uploads.
  const uploading = useRef(false);
  const setUploading = useCallback((b) => { uploading.current = !!b; }, []);
  const links = workshopLinks({ user, navItems });

  const okToReplace = useCallback(() => !uploading.current
    || window.confirm('Uploads are still running — start a new search? They will be cancelled.'), []);

  const search = useCallback(async (raw) => {
    const id = ++latest.current;
    const kind = classifyQuery(raw);
    uploading.current = false;
    setFound(null);
    if (!kind.kind) { setLoading(false); setError(WORKSHOP_FIND_ERROR); return; }
    setError('');
    setLoading(true);
    setSearched(raw);
    try {
      const res = await fetch(`/api/lots?resource=workshop-find&q=${encodeURIComponent(String(raw).trim())}`, { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (id !== latest.current) return;
      if (res.status === 401) { endExpiredSession(navigate); return; }
      if (!res.ok) { setError(data?.error || `Search failed (HTTP ${res.status})`); return; }
      setFound(data);
    } catch {
      if (id === latest.current) setError(NO_CONNECTION);
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, [navigate]);

  const onScan = useCallback((text) => {
    setCamera(false);
    const value = String(text || '').trim();
    if (!okToReplace()) return;
    setQ(value);
    search(value);
  }, [search, okToReplace]);

  return (
    <div className="mx-auto w-full max-w-xl space-y-5" data-testid="workshop-home">
      <section className="rounded-xl bg-white p-4 shadow-md" aria-labelledby="wh-evidence">
        <h2 id="wh-evidence" className="text-lg font-bold">Dispatch evidence</h2>
        <p className="mt-1 text-sm text-gray-600">Scan the lot sticker, or type a lot number (L00012) or an invoice number (19545).</p>
        <button
          type="button"
          onClick={() => setCamera(true)}
          className="mt-3 flex w-full min-h-[64px] items-center justify-center gap-3 rounded-xl px-4 text-lg font-semibold text-white hover:opacity-90"
          style={{ backgroundColor: BRAND_RED }}
        >
          <Camera size={26} aria-hidden="true" /> Scan lot number
        </button>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => { e.preventDefault(); if (!okToReplace()) return; inputRef.current?.blur(); search(q); }}
          role="search"
        >
          <label htmlFor="wh-q" className="sr-only">Lot number or invoice number</label>
          <input
            id="wh-q"
            ref={inputRef}
            value={q}
            onChange={(e) => { setQ(e.target.value); setError(''); }}
            placeholder="Lot or invoice number"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            className="min-w-0 flex-1 rounded-lg border px-3 py-3 font-mono text-lg"
          />
          <button type="submit" aria-label="Search" className="inline-flex min-h-[52px] min-w-[52px] items-center justify-center rounded-lg border px-3 hover:bg-gray-50">
            <Search size={22} aria-hidden="true" />
          </button>
        </form>
        <p className="mt-1 min-h-[1.25rem] text-xs text-gray-500" aria-live="polite">{queryHint(q)}</p>
      </section>

      {camera && <CameraBarcodeScanner onResult={onScan} onClose={() => setCamera(false)} />}

      {(loading || error || found) && (
        <section aria-label="Search result" aria-live="polite">
          {loading && <p className="text-gray-600">Looking up…</p>}
          {!loading && error && <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">{error}</p>}
          {!loading && found?.kind === 'lot' && <LotResult key={found.lot.lot_id} found={found} onAssigned={() => search(searched)} onBusyChange={setUploading} />}
          {!loading && found?.kind === 'invoice' && <InvoiceResult found={found} />}
        </section>
      )}

      <nav aria-label="Quick links" className="grid grid-cols-2 gap-3">
        {links.map(({ key, label, to, Icon }) => (
          <Link
            key={key}
            to={to}
            className="flex min-h-[88px] flex-col items-center justify-center gap-2 rounded-xl bg-white p-3 text-center text-sm font-semibold text-gray-800 shadow-md hover:bg-gray-50"
          >
            <Icon size={26} aria-hidden="true" style={{ color: BRAND_RED }} />
            {label}
          </Link>
        ))}
        <button
          type="button"
          onClick={onLogout}
          className="flex min-h-[88px] flex-col items-center justify-center gap-2 rounded-xl bg-white p-3 text-center text-sm font-semibold text-red-700 shadow-md hover:bg-red-50"
        >
          <LogOut size={26} aria-hidden="true" />
          Log out
        </button>
      </nav>
    </div>
  );
}
