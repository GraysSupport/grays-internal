import { Fragment, useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import CreateCustomerModal from '../../../components/CreateCustomerModal';
import DeliveryPlaceEditor, { placeChanged } from '../../../components/DeliveryPlaceEditor'; // P48
import ScanResultModal from '../../../components/ScanResultModal';
import { WorkorderEvidence } from '../../../components/DispatchEvidencePanel';
import { BeforePhotosButton } from '../../../components/BeforePhotos';
import WorkorderCancel from '../../../components/WorkorderCancel';
import { currentUserIsWorkshop, identityHeaders, WORKSHOP_ITEM_STATUSES } from '../../../utils/workshopAccess';
import { activityLine } from '../../../utils/activityLine'; // G25
import WarrantyForWorkorder from '../../../components/WarrantyForWorkorder'; // W1
import WebsiteStockPanel from '../../../components/WebsiteStockPanel'; // G25 increment 2
import { shouldMarkEcomAutoSeen, markEcomAutoSeen } from '../../../utils/ecomAutoTicked'; // GS one-time popup
import { conditionForEditRowPick, EDIT_ROW_DEFAULT_CONDITION } from '../../../utils/productCondition'; // P39
import { BackorderNote } from '../../../components/WorkorderItemsText'; // P62
import BackorderTick from '../../../components/BackorderTick'; // P62
import MarkArrived from '../../../components/MarkArrived'; // P63
import RaiseBackorder from '../../../components/RaiseBackorder';
import useBackorderSummary from '../../../hooks/useBackorderSummary';
import { afterRowsAbove, canRaiseBackorder, isBackordered } from '../../../utils/backorder';
import { canShowToBeBookedPopup, markToBeBookedSeen } from '../../../utils/toBeBookedPopup'; // P43

/**
 * G3: per-unit lot slots for a workorder item.
 * Lists lots already assigned to this item (releasable, with a per-lot serial)
 * and, until `quantity` lots are assigned, a SKU-filtered dropdown of In-Stock
 * lots to assign. Renders nothing for items with no lots (e.g. custom lines).
 */
function LotSlots({ item, actorId, onChanged }) {
  const [lots, setLots] = useState(null);
  const wiId = item.workorder_items_id;
  const sku = item.product_id;
  const qty = Number(item.quantity) || 0;

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/lots?sku=${encodeURIComponent(sku)}&workorder_items_id=${wiId}`);
      const d = r.ok ? await r.json() : [];
      setLots(Array.isArray(d) ? d : []);
    } catch {
      setLots([]);
    }
  }, [sku, wiId]);

  useEffect(() => { load(); }, [load]);

  const call = useCallback(async (action, body) => {
    const r = await fetch(`/api/lots?action=${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-id': actorId || '' },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = d?.error === 'WRONG_MODEL'
        ? `Wrong model: lot is ${d.lot_sku}, item is ${d.item_sku}`
        : (d?.error || 'Failed');
      throw new Error(msg);
    }
    return d;
  }, [actorId]);

  const assigned = (lots || []).filter((l) => l.workorder_items_id === wiId && l.status === 'Assigned');
  const available = (lots || []).filter((l) => l.status === 'In Stock');

  const assign = async (lotId) => {
    try { await call('assign', { lot_id: Number(lotId), workorder_items_id: wiId }); toast.success('Lot assigned'); await load(); }
    catch (e) { toast.error(e.message); }
  };
  const unassign = async (lotId) => {
    try { await call('unassign', { lot_id: Number(lotId) }); toast.success('Lot released'); await load(); }
    catch (e) { toast.error(e.message); }
  };
  const saveSerial = async (lotId, sn) => {
    try { await call('serial', { lot_id: Number(lotId), serial_number: sn }); }
    catch (e) { toast.error(e.message); }
  };

  return (
    <div className="mt-3 border-t pt-3">
      <div className="text-sm font-medium mb-2">
        Lot numbers <span className="font-normal text-gray-500">({assigned.length}/{qty} assigned)</span>
      </div>
      {/* G27 (owner, 10 Nov 2026): old stock has no lot number, so before photos go on the item.
          Offered while any unit has no lot; once every unit has one, view-only and only if item
          photos already exist (new photos then go on the lots). */}
      {lots !== null && (
        <div className="mb-2">
          <BeforePhotosButton
            workorderItemId={wiId}
            name={item.product_name || item.product_id || `item ${wiId}`}
            onlyIfAny={qty > 0 && assigned.length >= qty}
            readOnly={qty > 0 && assigned.length >= qty}
            onChanged={onChanged}
          />
        </div>
      )}
      {assigned.map((l) => (
        <div key={l.lot_id} className="flex items-center gap-2 mb-1">
          <span className="font-mono text-sm w-20">{l.lot_number}</span>
          <input
            type="text"
            defaultValue={l.serial_number ?? ''}
            placeholder="Unit serial (console/screen serial for cardio)"
            className="border rounded px-2 py-1 text-sm flex-1"
            onBlur={(e) => saveSerial(l.lot_id, e.target.value)}
            onClick={(e) => e.stopPropagation()}
          />
          {/* G27 (owner, 10 Nov 2026): photos of this machine before refurbishment. */}
          <BeforePhotosButton lotId={l.lot_id} name={`lot ${l.lot_number}`} onChanged={onChanged} />
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); unassign(l.lot_id); }}
            className="text-red-600 text-sm px-2"
            title="Release this lot"
          >
            ✕
          </button>
        </div>
      ))}
      {lots === null ? (
        <div className="text-xs text-gray-600 mt-1">Loading lots…</div>
      ) : assigned.length < qty ? (
        available.length ? (
          <select
            className="border rounded px-2 py-1 text-sm mt-1"
            value=""
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => { if (e.target.value) assign(e.target.value); }}
          >
            <option value="">+ Assign a lot…</option>
            {available.map((l) => (
              <option key={l.lot_id} value={l.lot_id}>{l.lot_number}</option>
            ))}
          </select>
        ) : (
          <div className="text-xs text-gray-500 mt-1">
            No lots in stock for this model yet — lots are created when a collection of this SKU is marked Completed.
          </div>
        )
      ) : (
        <div className="text-xs text-green-700 mt-1">All units have a lot assigned.</div>
      )}
    </div>
  );
}

/** Utils **/
function formatMoney(n) {
  const v = Number(n || 0);
  return v.toLocaleString(undefined, { style: 'currency', currency: 'AUD' });
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}
function toISODate(v) {
  if (!v) return '';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; // already YYYY-MM-DD
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** Stop row toggle helper for inner controls */
function stop(e){ e.stopPropagation(); }

/** Searchable product dropdown (local filter like Products page) **/
function ProductSelect({ products, value, onChange, placeholder = 'Search SKU, name, brand' }) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const anchorRef = useRef(null);
  const menuRef = useRef(null);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0, width: 0 });

  // Close on outside click / ESC; reposition on scroll/resize
  useEffect(() => {
    const onDoc = (e) => {
      if (menuRef.current && menuRef.current.contains(e.target)) return;
      if (anchorRef.current && !anchorRef.current.contains(e.target)) setOpen(false);
    };
    const onEsc = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onReflow = () => {
      if (!anchorRef.current) return;
      const r = anchorRef.current.getBoundingClientRect();
      // Menu is position:fixed (viewport-relative) — use raw getBoundingClientRect
      // coords WITHOUT scroll offsets, or it drifts off-screen once the page is
      // scrolled (e.g. a workorder with many items).
      setMenuPos({ top: r.bottom, left: r.left, width: r.width });
    };
    document.addEventListener('mousedown', onDoc);
    window.addEventListener('keydown', onEsc);
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, []);

  useEffect(() => {
    if (open && anchorRef.current) {
      const r = anchorRef.current.getBoundingClientRect();
      // Menu is position:fixed (viewport-relative) — use raw getBoundingClientRect
      // coords WITHOUT scroll offsets, or it drifts off-screen once the page is
      // scrolled (e.g. a workorder with many items).
      setMenuPos({ top: r.bottom, left: r.left, width: r.width });
    }
  }, [open]);

  const filtered = useMemo(() => {
    if (!Array.isArray(products)) return [];
    const t = term.trim().toLowerCase();
    const base = products.filter((p) => String(p.sku).toUpperCase() !== 'OTHER'); // hide sentinel
    if (!t) return base.slice(0, 50);
    const keywords = t.split(' ').filter(Boolean);
    return base.filter((p) => {
      const txt = `${p.sku} ${p.name} ${p.brand}`.toLowerCase();
      return keywords.every((k) => txt.includes(k));
    }).slice(0, 50);
  }, [products, term]);

  const current = useMemo(() => {
    return products?.find((p) => p.sku === value) || null;
  }, [products, value]);

  return (
    <>
      <div
        ref={anchorRef}
        className="flex items-center gap-2 border rounded px-2 py-1 bg-white cursor-text"
        onClick={(e)=>{ stop(e); setOpen(true); }}
      >
        <input
          className="flex-1 outline-none"
          placeholder={placeholder}
          value={open ? term : (current ? `${current.sku} — ${current.name}` : (value === 'OTHER' ? 'OTHER — Custom item' : ''))}
          onChange={(e) => setTerm(e.target.value)}
          onFocus={() => setOpen(true)}
          onClick={stop}
        />
        {value ? (
          <button
            type="button"
            onClick={(e) => { stop(e); onChange(''); setTerm(''); }}
            className="text-xs text-gray-500 hover:text-gray-700"
            title="Clear"
          >
            ✕
          </button>
        ) : null}
      </div>

      {open && createPortal(
        <div
          ref={menuRef}
          style={{
            position: 'fixed',
            top: `${menuPos.top}px`,
            left: `${menuPos.left}px`,
            width: `${menuPos.width}px`,
            zIndex: 1000
          }}
          className="max-h-64 overflow-auto rounded border bg-white shadow"
          onMouseDown={stop}
        >
          {filtered.length ? filtered.map((p) => (
            <div
              key={p.sku}
              className="px-2 py-1 text-sm hover:bg-gray-100 cursor-pointer"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onChange(p.sku);
                setOpen(false);
                setTerm('');
              }}
              title={`${p.name} (${p.brand || '—'})`}
            >
              <div className="font-mono">{p.sku}</div>
              <div className="text-xs text-gray-600 truncate">
                {p.name}{p.brand ? ` — ${p.brand}` : ''}
              </div>
            </div>
          )) : (
            <div className="px-2 py-2 text-sm text-gray-500">No matches.</div>
          )}

          <div className="border-t my-1" />

          <div
            className="px-2 py-1 text-sm hover:bg-gray-100 cursor-pointer"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onChange('OTHER');
              setOpen(false);
              setTerm('');
            }}
          >
            OTHER — Custom item
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

export default function WorkorderDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [wo, setWo] = useState(null);
  const [items, setItems] = useState([]);

  const [notes, setNotes] = useState('');
  const [deliveryCharged, setDeliveryCharged] = useState('');
  const [deliveryType, setDeliveryType] = useState('Standard');       // G2
  const [freeDelivery, setFreeDelivery] = useState(false);            // G2
  const [cashToRemovalist, setCashToRemovalist] = useState(false);    // G2
  const [installationCost, setInstallationCost] = useState('');       // G2
  // P48: the delivery place, correctable after creation (sent only when it changed).
  const [place, setPlace] = useState({ suburb: '', state: '', postcode: null });
  const [loadedPlace, setLoadedPlace] = useState(null);
  const [outstandingBalance, setOutstandingBalance] = useState('');

  const [activity, setActivity] = useState([]);
  const [techs, setTechs] = useState([]);
  const [users, setUsers] = useState([]);           // for salesperson dropdown
  const [editEstimated, setEditEstimated] = useState(false);
  const [editSalesperson, setEditSalesperson] = useState(false);
  const [estimatedCompletion, setEstimatedCompletion] = useState('');
  const [salesperson, setSalesperson] = useState('');

  // important flag
  const [important, setImportant] = useState(false);

  // products for dropdown
  const [products, setProducts] = useState([]);

  // pending new rows for add (supports custom + selling price for superadmin)
  const [pendingNewItems, setPendingNewItems] = useState([]);

  // deleting existing rows

  // workorder status (for top-level WO)
  const [woStatus, setWoStatus] = useState('');

  // which existing row is expanded for Serial Number editing
  const [expandedId, setExpandedId] = useState(null);

  // G5 scan-in
  const [scanning, setScanning] = useState(false);
  const [scanValue, setScanValue] = useState('');
  const scanInputRef = useRef(null);
  // A keyboard-wedge scanner types the whole lot in a rapid burst and (on this hardware) sends NO
  // terminating Enter, so the field filled but nothing submitted. We auto-submit a burst; anything
  // that took longer than a scanner (a human typing) is left to the Enter key. These refs are
  // updated synchronously in onChange so the per-character timing isn't smeared by React batching.
  const SCAN_BURST_MS = 250; // first→last char faster than this = a scanner, not typing
  const scanTimerRef = useRef(null); // debounce that fires the auto-submit after the burst settles
  const scanBufferRef = useRef(''); // authoritative current value (not render-batched)
  const scanEntryStartRef = useRef(0); // when the field first went non-empty this entry
  const scanEntryMsRef = useRef(0); // first→last char duration, excluding the debounce wait
  const scanBusyRef = useRef(false); // a scan is in flight — ignore a duplicate (Enter + burst debounce, or a double-scan)
  // G5: the scan result now lands in a centred modal (was a bottom-right toast). Success/warn/error.
  const [scanResult, setScanResult] = useState(null); // { kind, title, detail }
  const showScanResult = useCallback((kind, title, detail) => setScanResult({ kind, title, detail }), []);
  const closeScanResult = useCallback(() => {
    setScanResult(null);
    // Hand focus back to the scan box so the next lot can be scanned without a click.
    setTimeout(() => scanInputRef.current?.focus(), 0);
  }, []);

  // user object
  const [user, setUser] = useState(null);
  const isSuperadmin = user?.access === 'superadmin';
  const isGS = user?.id === 'GS';
  // Owner, 26 Nov 2026: GS opening an automatically ticked workorder clears it from the
  // one-time "Website stock updated automatically" popup for good (best-effort, never blocks).
  const ecomAutoSeenSent = useRef(null);
  useEffect(() => {
    if (!shouldMarkEcomAutoSeen(wo, isGS) || ecomAutoSeenSent.current === wo.workorder_id) return;
    const sentFor = wo.workorder_id;
    ecomAutoSeenSent.current = sentFor;
    // A failed call (offline / expired login) is allowed to try again on the next load of this page.
    markEcomAutoSeen(sentFor).then((ok) => { if (!ok && ecomAutoSeenSent.current === sentFor) ecomAutoSeenSent.current = null; });
  }, [wo, isGS]);
  // P43: opening a completed workorder clears its "to be booked" popup entry for THIS user
  // (superadmin / logistics only; the server re-checks roles from the login token).
  const tbbSeenSent = useRef(null);
  useEffect(() => {
    if (!wo || wo.status !== 'Completed' || !canShowToBeBookedPopup() || tbbSeenSent.current === wo.workorder_id) return;
    tbbSeenSent.current = wo.workorder_id; // once per workorder per visit (best-effort, no retry loop)
    markToBeBookedSeen({ workorderId: wo.workorder_id });
  }, [wo]);
  // G17 (Nick, 19 Oct 2026): technicians, the workshop role and the WK kiosk see the job, not the
  // money, and may only change item status (never Canceled) and serials. The server enforces the
  // same rules (lib/workshopAccess.js); this decides what to show.
  const isWorkshop = useMemo(() => currentUserIsWorkshop(), []) || user?.email === 'workshop@graysfitness.com.au';
  const backorderSummary = useBackorderSummary(!isWorkshop); // P62

  const userId = useMemo(() => {
    try {
      const u = JSON.parse(localStorage.getItem('user') || '{}');
      return u?.id || '';
    } catch {
      return '';
    }
  }, []);

  // G5: reload the workorder + items (after a scan-in mutates lots/status server-side)
  const reloadWO = useCallback(async () => {
    try {
      const r = await fetch(`/api/workorder?id=${encodeURIComponent(id)}`, { headers: identityHeaders() });
      const data = await r.json();
      if (r.ok) {
        setWo(data);
        setItems((data.items || []).filter((it) => it.status !== 'Canceled'));
      }
    } catch { /* ignore */ }
  }, [id]);

  // G18: an evidence upload/delete adds a NOTE_ADDED line — refresh just the Activity Log.
  const reloadActivity = useCallback(async () => {
    try {
      const r = await fetch(`/api/workorder?id=${encodeURIComponent(id)}`, { headers: identityHeaders() });
      const data = await r.json();
      if (r.ok) setActivity(data.activity || []);
    } catch { /* ignore */ }
  }, [id]);

  // G5: scan a lot sticker to assign it to the matching item + set In Workshop.
  const handleScanIn = useCallback(async (raw) => {
    const lotNum = String(raw || '').trim().toUpperCase();
    if (!lotNum) return;
    // Re-entrancy guard: if a scanner both auto-submits (burst debounce) AND sends a late Enter, or
    // the same lot is scanned twice quickly, only the first runs — the assign path is async and
    // multi-step, so overlapping calls could both pass the "not yet assigned" check.
    if (scanBusyRef.current) return;
    scanBusyRef.current = true;
    try {
      const lr = await fetch(`/api/lots?lot_number=${encodeURIComponent(lotNum)}`);
      if (lr.status === 404) { showScanResult('error', 'Lot not found', `No lot ${lotNum} in the system. Check the sticker and rescan.`); return; }
      if (!lr.ok) { showScanResult('error', 'Lookup failed', 'Could not reach the lot service — try the scan again.'); return; }
      const lot = await lr.json();

      const matches = items.filter((it) =>
        !it.is_custom &&
        it.status !== 'Canceled' &&
        String(it.product_id).toUpperCase() === String(lot.product_sku).toUpperCase());

      if (!matches.length) {
        showScanResult(
          'error',
          'WRONG ITEM',
          `${lot.lot_number} is ${lot.product_name || lot.product_sku} (${lot.product_sku}). This workorder has no line for that model.`,
        );
        return;
      }

      // pick a matching item that still has a free lot slot
      let target = null;
      for (const it of matches) {
        const sr = await fetch(`/api/lots?sku=${encodeURIComponent(it.product_id)}&workorder_items_id=${it.workorder_items_id}`);
        const sl = sr.ok ? await sr.json() : [];
        if (lot.workorder_items_id === it.workorder_items_id) { showScanResult('warn', 'Already scanned in', `${lot.lot_number} is already on this workorder.`); return; }
        const assignedCount = sl.filter((l) => l.workorder_items_id === it.workorder_items_id && l.status === 'Assigned').length;
        if (assignedCount < Number(it.quantity || 0)) { target = it; break; }
      }
      if (!target) { showScanResult('warn', 'No free slot', `All ${lot.product_sku} units on this workorder already have a lot assigned.`); return; }

      const ar = await fetch('/api/lots?action=assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-id': userId || '' },
        body: JSON.stringify({ lot_id: lot.lot_id, workorder_items_id: target.workorder_items_id }),
      });
      const ad = await ar.json().catch(() => ({}));
      if (!ar.ok) { showScanResult('error', 'Assign failed', ad?.error === 'WRONG_MODEL' ? 'Wrong model — lot does not match the item.' : (ad?.error || 'The lot could not be assigned.')); return; }

      // set the item In Workshop
      await fetch(`/api/workorder?id=${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: identityHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ items: [{ workorder_items_id: target.workorder_items_id, status: 'In Workshop' }] }),
      });

      // No serial prompt — the serial (console/screen serial for cardio) is entered manually in the
      // item's lot slot below, so a scan stays a single fast action.
      await reloadWO();
      showScanResult('success', `${lot.lot_number} → In Workshop`, `${lot.product_name || lot.product_sku} (${lot.product_sku})`);
    } catch {
      showScanResult('error', 'Scan failed', 'Something went wrong during the scan — please try again.');
    } finally {
      scanBusyRef.current = false;
      setScanValue('');
      scanBufferRef.current = ''; // reset so the next scan's first char is seen as a fresh entry
      // Focus returns to the scan box when the result modal closes (see closeScanResult), so the
      // tech reads the outcome before the next scan can land.
    }
  }, [items, id, userId, reloadWO, showScanResult]);

  // Auto-submit a scanner burst. onChange fires per character; a wedge scanner delivers them all in
  // a few ms, so once the value stops changing we submit it — no Enter needed. A human typing is far
  // slower than SCAN_BURST_MS and is left to the Enter key (form onSubmit), which also clears this
  // debounce so a scanner that DOES send Enter can't double-submit.
  const handleScanChange = useCallback((e) => {
    const now = Date.now();
    const val = e.target.value;
    if (!scanBufferRef.current && val) scanEntryStartRef.current = now; // 0 → non-empty = entry start
    scanBufferRef.current = val;
    scanEntryMsRef.current = now - scanEntryStartRef.current;
    setScanValue(val);
    clearTimeout(scanTimerRef.current);
    const trimmed = val.trim();
    if (!trimmed) return;
    scanTimerRef.current = setTimeout(() => {
      if (scanEntryMsRef.current < SCAN_BURST_MS) handleScanIn(trimmed);
    }, 150);
  }, [handleScanIn]);

  // Don't leave a pending auto-submit timer behind if the page unmounts mid-scan.
  useEffect(() => () => clearTimeout(scanTimerRef.current), []);

  useEffect(() => {
    try {
      const u = JSON.parse(localStorage.getItem('user') || 'null');
      setUser(u);
    } catch {
      setUser(null);
    }
  }, []);

  const handleBack = () => {
    if (window.history.length > 1) navigate(-1);
    else navigate('/delivery_operations');
  };

  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [customerInitial, setCustomerInitial] = useState(null);

  const openCustomerModal = async () => {
    const cid = wo.customer_id;
    if (cid) {
      try {
        const r = await fetch(`/api/customers?id=${encodeURIComponent(cid)}`);
        const data = await r.json();
        if (!r.ok) throw new Error(data?.error || 'Failed to load customer');
        setCustomerInitial(data);
      } catch (e) {
        setCustomerInitial({ name: wo.customer_name || '' });
      }
    } else {
      setCustomerInitial({ name: wo.customer_name || '' });
    }
    setShowCustomerModal(true);
  };

  // Load technicians & products once
  useEffect(() => {
    (async () => {
      try {
        const r = await fetch('/api/users?access=technician');
        const data = await r.json();
        if (r.ok) setTechs(Array.isArray(data) ? data : []);
      } catch {}

      try {
        const res = await fetch('/api/products');
        const data = await res.json();
        if (res.ok) setProducts(Array.isArray(data) ? data : []);
      } catch {}

      try {
        const u = await fetch('/api/users');
        const uData = await u.json();
        if (u.ok) setUsers(Array.isArray(uData) ? uData : []);
      } catch {}
    })();
  }, []);

  // Load WO
  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (!stored) {
      navigate('/');
      return;
    }

    (async () => {
      setLoading(true);
      try {
        const r = await fetch(`/api/workorder?id=${encodeURIComponent(id)}`, {
          headers: identityHeaders(),
        });
        const data = await r.json();
        if (!r.ok) throw new Error(data?.error || 'Failed to load workorder');

        setWo(data);
        setItems((data.items || []).filter(it => it.status !== 'Canceled'));
        setNotes(data.notes || '');
        setDeliveryCharged(data.delivery_charged ?? '');
        setDeliveryType(data.delivery_type || 'Standard');
        setFreeDelivery(!!data.free_delivery);
        setCashToRemovalist(!!data.cash_to_removalist);
        setInstallationCost(data.installation_cost ?? '');
        {
          const pl = { suburb: data.delivery_suburb || '', state: data.delivery_state || '', postcode: data.delivery_postcode || null };
          setPlace(pl);
          setLoadedPlace(pl);
        }
        setOutstandingBalance(data.outstanding_balance ?? '');
        setActivity(data.activity || []);
        setImportant(!!data.important_flag);
        setWoStatus(data.status || '');
        setEstimatedCompletion(toISODate(data.estimated_completion));
        setSalesperson(data.salesperson || '');
      } catch (e) {
        toast.error(e.message || 'Failed to load');
      } finally {
        setLoading(false);
      }
    })();
  }, [id, navigate, userId]);

  // Update local existing item field.
  // Keyed by the stable workorder_items_id — NOT the render index, because the
  // table renders `items.filter(status !== 'Canceled')`, so the rendered index
  // diverges from the real array index as soon as any item is Canceled (which
  // made edits/cancels land on the wrong row — the "every other item" bug).
  const setItemField = (workorder_items_id, key, val) => {
    setItems((arr) => arr.map((it) =>
      it.workorder_items_id === workorder_items_id ? { ...it, [key]: val } : it
    ));
  };

  // Update pending new item field
  const setPendingField = (tempId, key, val) => {
    setPendingNewItems((arr) => arr.map((row) => row.tempId === tempId ? { ...row, [key]: val } : row));
  };

  const handleAddPendingRow = () => {
    setPendingNewItems((arr) => [
      ...arr,
      {
        tempId: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()),
        product_id: '',
        quantity: 1,
        condition: EDIT_ROW_DEFAULT_CONDITION,
        condition_prefilled: false, // P39: screen-only — true while the condition came from the product
        technician_id: '',
        is_custom: false,
        custom_description: '',
        custom_unit_price: '',
        item_sn: '',
        selling_price: '',
      }
    ]);
  };

  const handleRemovePendingRow = (tempId) => {
    setPendingNewItems((arr) => arr.filter((r) => r.tempId !== tempId));
  };


  const markEcommerceChecked = async () => {
    if (!wo || !isGS) return;

    const toastId = toast.loading('Marking ecommerce checked...');
    try {
      const r = await fetch(`/api/workorder?id=${encodeURIComponent(wo.workorder_id)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': userId || '',
        },
        body: JSON.stringify({ ecommerce: true }),
      });

      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data?.error || 'Failed to update ecommerce flag');

      setWo(data);
      toast.success('Ecommerce checked off', { id: toastId });
    } catch (e) {
      toast.error(e.message || 'Failed', { id: toastId });
    }
  };

  const handleSave = async () => {
    if (!wo) return;

    // Validate pending rows (catalog + custom)
    for (const row of pendingNewItems) {
      if (row.is_custom) {
        if (!String(row.custom_description || '').trim()) {
          toast.error('Custom items require a description.');
          return;
        }
        if (!row.condition) row.condition = 'NA';
        if (!row.product_id) row.product_id = 'OTHER';
      } else {
        if (!row.product_id) {
          toast.error('Please select a product for all new rows.');
          return;
        }
      }

      if (!row.quantity || Number(row.quantity) <= 0) {
        toast.error('Quantity must be at least 1.');
        return;
      }

      if (!row.technician_id || String(row.technician_id).trim() === '') {
        toast.error('Please select a technician for all new rows.');
        return;
      }

      if (row.custom_unit_price !== '' && Number.isNaN(Number(row.custom_unit_price))) {
        toast.error('Unit price must be a number.');
        return;
      }

      if (isSuperadmin && row.selling_price !== '' && Number.isNaN(Number(row.selling_price))) {
        toast.error('Selling price must be a number.');
        return;
      }
    }

    setSaving(true);
    const toastId = toast.loading('Saving changes...');
    try {
      // Workshop logins send ONLY what they may change; the server refuses anything else.
      const payload = isWorkshop ? {
        items: items.map((it) => ({
          workorder_items_id: it.workorder_items_id,
          status: it.status,
          item_sn: it.item_sn ?? null,
        })),
      } : {
        // G23: only a real change is sent — a page opened before someone cancelled must not undo it.
        ...(woStatus && woStatus !== wo.status ? { status: woStatus } : {}),
        notes,
        delivery_charged: deliveryCharged === '' ? null : Number(deliveryCharged),
        delivery_type: deliveryType,
        free_delivery: !!freeDelivery,
        cash_to_removalist: !!cashToRemovalist,
        installation_cost: installationCost === '' ? null : Number(installationCost),
        // P48: only a changed place is sent (an ordinary save never touches it).
        ...(loadedPlace && placeChanged(loadedPlace, place) ? {
          delivery_suburb: place.suburb,
          delivery_state: place.state,
          ...('delivery_postcode' in (wo || {}) ? { delivery_postcode: place.postcode || null } : {}),
        } : {}),
        outstanding_balance:
          outstandingBalance === ''
            ? wo.outstanding_balance
            : Number(outstandingBalance),
        important_flag: important,
        estimated_completion: estimatedCompletion || wo.estimated_completion,
        salesperson: salesperson || wo.salesperson,

        items: items.map((it) => ({
          workorder_items_id: it.workorder_items_id,
          status: it.status,
          technician_id: it.technician_id,
          item_sn: it.item_sn ?? null,
          // P62: "it isn't actually in stock" — these units go on backorder with this save.
          ...(Number(it.raise_backorder) > 0 && it.status === 'Not in Workshop' && (it.is_custom || !(Number(products.find((p) => p.sku === it.product_id)?.stock) > 0)) ? { backorder: Number(it.raise_backorder) } : {}),
          ...(it.is_custom && Number(it.arrived) > 0 && it.status !== 'Canceled' ? { arrived: Number(it.arrived), arrived_of: Number(it.backorder_qty) } : {}), // P63
          ...(isSuperadmin && 'selling_price' in it ? { selling_price: it.selling_price === '' ? null : (it.selling_price ?? null) } : {}),
        })),

        add_items: pendingNewItems.map((it, i) => ({
          product_id: it.is_custom ? 'OTHER' : it.product_id,
          quantity: Number(it.quantity) || 1,
          condition: it.is_custom ? (it.condition || 'NA') : it.condition,
          technician_id: it.technician_id || null,
          status: 'Not in Workshop',
          ...(backorderSummary.ready && isBackordered(it, afterRowsAbove(products.find((p) => p.sku === it.product_id), pendingNewItems.slice(0, i))) ? { backordered: true } : {}), // P62
          item_sn: (it.item_sn == null || String(it.item_sn).trim() === '') ? null : String(it.item_sn).trim(),

          is_custom: !!it.is_custom,
          custom_description: it.is_custom ? (it.custom_description || null) : null,
          custom_unit_price: it.is_custom && it.custom_unit_price !== '' && it.custom_unit_price != null
            ? Number(it.custom_unit_price)
            : null,

          ...(isSuperadmin ? {
            selling_price: it.selling_price !== '' && it.selling_price != null ? Number(it.selling_price) : null
          } : {}),
        })),
        // 17 Nov 2026 (owner): no Remove button — an item is removed by setting its status to Canceled.
      };

      const r = await fetch(`/api/workorder?id=${encodeURIComponent(wo.workorder_id)}`, {
        method: 'PUT',
        headers: identityHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });

      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg = String(data?.error || '').trim();
        if(/insufficient\s+stock/i.test(msg)){
          toast.error(msg.replace(/^Error:\s*/, ''), {id: toastId});
          // P62: stock moved since the page loaded — refresh it so the Backorder tick shows.
          try { const pr = await fetch('/api/products'); if (pr.ok) { const list = await pr.json(); if (Array.isArray(list)) setProducts(list); } } catch { /* keep the old list */ }
          return;
        }
        throw new Error(msg || 'Save failed');
      }

      // Refresh from response (API returns updated resource)
      setWo(data);
      setItems((data.items || []).filter(it => it.status !== 'Canceled'));
      setNotes(data.notes || '');
      setDeliveryCharged(data.delivery_charged ?? '');
      setOutstandingBalance(data.outstanding_balance ?? '');
      setActivity(data.activity || []);
      setImportant(!!data.important_flag);
      setWoStatus(data.status || woStatus);
      // P48: the saved place becomes the new baseline (so it isn't re-sent on the next save).
      if (data && Object.prototype.hasOwnProperty.call(data, 'delivery_suburb')) {
        const pl = { suburb: data.delivery_suburb || '', state: data.delivery_state || '', postcode: data.delivery_postcode || null };
        setPlace(pl);
        setLoadedPlace(pl);
      }

      // Clear queued adds
      setPendingNewItems([]);

      toast.success('Saved!', { id: toastId });
    } catch (e) {
      toast.error(e.message || 'Save failed', { id: toastId });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 grid place-items-center">
        <div className="text-gray-600">Loading work order…</div>
      </div>
    );
  }

  if (!wo) {
    return (
      <div className="p-6">
        <div className="mb-4">
          <button onClick={handleBack} className="text-blue-600 underline">← Back</button>
        </div>
        <div className="text-red-600">Work order not found.</div>
      </div>
    );
  }

  const pendingAdds = pendingNewItems.length;
  const colCount = 6 + (isSuperadmin ? 1 : 0); // Qty, SKU, Name, Condition, Tech, Status (+ Selling Price)

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="border-b bg-white">
        <div className="py-4 px-4 flex items-center justify-between">
          <button
            onClick={handleBack}
            className="rounded-md border px-3 py-1 text-sm hover:bg-gray-50"
          >
            ← Back
          </button>

          <h1 className="text-2xl font-semibold tracking-tight text-center">
            Work Order Details: Invoice #{wo.invoice_id}
          </h1>

          <div className="flex items-center gap-2">
            {/* G18: dispatch evidence opens in a pop-up (owner, 29 Oct 2026); the folder button shows once dispatched. */}
            <WorkorderEvidence workorderId={id} invoiceId={wo.invoice_id} onChanged={reloadActivity} />
            {isWorkshop ? (important && <span className="rounded-md border border-amber-300 px-3 py-1 text-sm text-amber-700">★ Important</span>) : (
            <button
              onClick={() => setImportant((v) => !v)}
              className={`rounded-md border px-3 py-1 text-sm hover:bg-gray-50 ${important ? 'text-amber-700 border-amber-300' : ''}`}
              title={important ? 'Unmark as important' : 'Mark as important'}
            >
              {important ? '★ Important' : '☆ Mark important'}
            </button>
            )}

            {isGS && (
              <button
                onClick={markEcommerceChecked}
                disabled={wo?.ecommerce === true}
                className={`rounded-md border px-3 py-1 text-sm hover:bg-gray-50 disabled:opacity-60 ${
                  wo?.ecommerce === true ? 'text-green-700 border-green-200 bg-green-50' : ''
                }`}
                title={wo?.ecommerce === true ? 'Already checked off' : 'Mark this workorder as checked'}
              >
                {wo?.ecommerce === true ? 'Ecommerce ✓' : 'Check Ecommerce'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4">
        {/* G23: cancel / reopen (superadmin, admin, logistics, sales); a banner when cancelled. */}
        <WorkorderCancel
          workorderId={id}
          status={wo.status}
          salesperson={wo.salesperson}
          onChanged={(data) => {
            setWo(data);
            setItems((data.items || []).filter((it) => it.status !== 'Canceled'));
            setWoStatus(data.status || '');
            setActivity(data.activity || []);
          }}
        />
        {/* G25 increment 2: website stock per item + Retry (superadmin / GS / marketing lead only). */}
        <WebsiteStockPanel
          workorderId={id}
          rows={wo.website_stock}
          items={items}
          onChanged={async () => { await reloadWO(); await reloadActivity(); }}
        />
        {!isWorkshop && <WarrantyForWorkorder workorderId={id} />}
        {/* Top summary */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
          {isWorkshop ? (
            <div className="rounded-lg border bg-white p-3">
              <div className="text-xs text-gray-500">Customer</div>
              <div className="font-semibold">{wo.customer_name}</div>
            </div>
          ) : (
            <button
              type="button"
              onClick={openCustomerModal}
              className="rounded-lg border bg-white p-3 text-left hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-400"
              title="View / Edit customer contact"
            >
              <div className="text-xs text-gray-500 flex items-center justify-between">
                <span>Customer</span>
                <span className="text-[11px] text-blue-600 underline">View / Edit</span>
              </div>
              <div className="font-semibold">{wo.customer_name}</div>
            </button>
          )}

          <div className="rounded-lg border bg-white p-3">
            <div className="text-xs text-gray-500">Workorder Date:</div>
            <div className="font-semibold">{fmtDate(wo.date_created)}</div>
          </div>

          <div
            className={`rounded-lg border bg-white p-3 ${!isWorkshop ? 'cursor-pointer' : ''}`}
            onClick={!isWorkshop ? () => setEditEstimated(true) : undefined}
            title={!isWorkshop ? 'Click to edit' : undefined}
          >
            <div className="text-xs text-gray-500">Expected Completion Date:</div>
            {!editEstimated || isWorkshop ? (
              <div className="font-semibold">{fmtDate(estimatedCompletion || wo.estimated_completion)}</div>
            ) : (
              <input
                type="date"
                className="mt-1 border rounded px-2 py-1"
                value={estimatedCompletion}
                onChange={(e) => setEstimatedCompletion(e.target.value)}
                onClick={(e)=>e.stopPropagation()}
              />
            )}
          </div>

          <div
            className={`rounded-lg border bg-white p-3 ${!isWorkshop ? 'cursor-pointer' : ''}`}
            onClick={!isWorkshop ? () => setEditSalesperson(true) : undefined}
            title={!isWorkshop ? 'Click to change salesperson' : undefined}
          >
            <div className="text-xs text-gray-500">Salesperson:</div>
            {!editSalesperson || isWorkshop ? (
              <div className="font-semibold">{salesperson || wo.salesperson}</div>
            ) : (
              <select
                className="mt-1 border rounded px-2 py-1"
                value={salesperson || ''}
                onChange={(e) => setSalesperson(e.target.value)}
                onClick={(e)=>e.stopPropagation()}
              >
                <option value="" disabled>Select Salesperson</option>
                {users.map((u)=>(
                  <option key={u.id} value={u.id}>{u.id} — {u.name}</option>
                ))}
              </select>
            )}
          </div>

          {!isWorkshop && (
            <div className="rounded-lg border bg-white p-3">
              <div className="text-xs text-gray-500">Payment Status:</div>
              <div className="font-semibold">
                {Number(wo.outstanding_balance) > 0 ? (
                  <span className="text-red-600">{formatMoney(wo.outstanding_balance)} Outstanding</span>
                ) : (
                  <span className="text-green-700">Paid</span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Items */}
        <div className="rounded-xl border bg-white">
          <div className="border-b p-4 flex items-center justify-between">
            <div className="text-center font-semibold flex-1">Items</div>
            <div className="flex-shrink-0 flex items-center gap-2">
              {(isWorkshop || isSuperadmin) && (
                <button
                  onClick={() => {
                    clearTimeout(scanTimerRef.current);
                    if (scanning) {
                      // Finished scanning → refresh the page so every newly-scanned lot and status
                      // shows, including the per-item lot slots (which fetch their lots independently
                      // and don't update from an in-place reloadWO).
                      window.location.reload();
                      return;
                    }
                    // Turning the panel ON — start from a clean buffer so the first char is seen as a
                    // fresh entry (otherwise a stale value disables auto-submit).
                    setScanValue('');
                    scanBufferRef.current = '';
                    scanEntryStartRef.current = 0;
                    setScanning(true);
                    setTimeout(() => scanInputRef.current?.focus(), 50);
                  }}
                  className={`rounded-md border px-3 py-1 text-sm ${scanning ? 'bg-green-700 text-white border-green-700' : 'hover:bg-gray-50'}`}
                >
                  {scanning ? '● Scanning…' : '⧉ Scan item in'}
                </button>
              )}
              {!isWorkshop && (
                <button
                  onClick={handleAddPendingRow}
                  className="rounded-md border px-3 py-1 text-sm hover:bg-gray-50"
                >
                  + Add Product
                </button>
              )}
            </div>
          </div>
          {scanning && (
            <div className="border-b p-3 bg-green-50">
              <form onSubmit={(e) => { e.preventDefault(); clearTimeout(scanTimerRef.current); handleScanIn(scanValue); }}>
                <input
                  ref={scanInputRef}
                  autoFocus
                  value={scanValue}
                  onChange={handleScanChange}
                  placeholder="Scan a lot sticker (auto-submits; or type L##### and Enter)…"
                  className="w-full border rounded p-2 font-mono"
                />
              </form>
              <div className="text-xs text-gray-600 mt-1">
                Scans the lot → checks it matches an item on this workorder (wrong model is rejected) →
                assigns the lot and sets that item to <b>In Workshop</b>. Enter the serial in the item's
                lot slot below. Click <b>Scanning…</b> again when you're done to refresh the page.
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-100">
                <tr className="text-left text-xs font-semibold uppercase tracking-wider text-gray-600">
                  <th className="px-4 py-3 w-10">Qty</th>
                  <th className="px-4 py-3 w-28">SKU</th>
                  <th className="px-4 py-3">Equipment Name</th>
                  <th className="px-4 py-3 w-20">Condition</th>
                  <th className="px-4 py-3 w-40">Tech Assigned</th>
                  <th className="px-4 py-3 w-48">Status</th>
                  {isSuperadmin && (
                    <th className="px-4 py-3 w-40">Selling Price</th>
                  )}
                </tr>
              </thead>

              <tbody className="divide-y divide-gray-100">
                {/* Existing items */}
                {items
                  .filter(it => it.status !== 'Canceled')
                  .map((it, idx) => {
                    const isExpanded = expandedId === it.workorder_items_id;

                    return (
                      <Fragment key={it.workorder_items_id}>
                        <tr
                          className={`${idx % 2 ? 'bg-gray-50' : 'bg-white'} cursor-pointer`}
                          onClick={() => setExpandedId(isExpanded ? null : it.workorder_items_id)}
                          title="Click row to edit Serial Number"
                        >
                          <td className="px-4 py-3 text-sm">{Number(it.quantity)}</td>
                          <td className="px-4 py-3 text-sm font-mono">{it.product_id}</td>
                          <td className="px-4 py-3 text-sm">{it.product_name}</td>
                          <td className="px-4 py-3 text-sm">{it.condition}</td>

                          <td className="px-4 py-3 text-sm" onClick={stop}>
                            {isWorkshop ? (
                              <span>{techs.find((t) => t.id === it.technician_id)?.name || it.technician_id}</span>
                            ) : (
                            <select
                              className="border rounded px-2 py-1 w-full"
                              value={it.technician_id || ''}
                              onChange={(e) => setItemField(it.workorder_items_id, 'technician_id', e.target.value)}
                            >
                              <option value="" disabled>Select tech</option>
                              {techs.map((t) => (
                                <option key={t.id} value={t.id}>{t.id} — {t.name}</option>
                              ))}
                            </select>
                            )}
                          </td>

                          <td className="px-4 py-3 text-sm" onClick={stop}>
                            <select
                              className="border rounded px-2 py-1 w-full"
                              value={it.status}
                              disabled={isWorkshop && String(woStatus) === 'Completed'}
                              title={isWorkshop && String(woStatus) === 'Completed' ? 'This workorder is completed — an admin reopens it if more work is needed' : undefined}
                              onChange={(e) => setItemField(it.workorder_items_id, 'status', e.target.value)}
                            >
                              {(isWorkshop ? WORKSHOP_ITEM_STATUSES : [...WORKSHOP_ITEM_STATUSES, 'Canceled']).map((s) => (
                                <option key={s} disabled={s === 'Completed' && Number(it.backorder_qty) > 0}>{s}</option>
                              ))}
                            </select>
                            {/* P62: units not in stock yet; the server refuses Completed until they arrive. */}
                            {Number(it.backorder_qty) > 0 && (
                              <div className="mt-1 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-800">
                                Backorder: {Number(it.backorder_qty)} of {Number(it.quantity)} still to come
                              </div>
                            )}
                            {!isWorkshop && it.is_custom && Number(it.backorder_qty) > 0 && wo.status === 'Work Ordered' && (
                              <MarkArrived item={it} onChange={(n) => setItemField(it.workorder_items_id, 'arrived', n)} />
                            )}
                            {!isWorkshop && backorderSummary.ready && canRaiseBackorder(it, wo) && (
                              <RaiseBackorder
                                item={it}
                                stock={products.find((p) => p.sku === it.product_id)?.stock}
                                onChange={(n) => setItemField(it.workorder_items_id, 'raise_backorder', n)}
                              />
                            )}
                          </td>

                          {isSuperadmin && (
                            <td className="px-4 py-3 text-sm" onClick={stop}>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                className="border rounded px-2 py-1 w-full"
                                value={it.selling_price ?? ''}
                                placeholder="e.g. 199.00"
                                onChange={(e) => setItemField(it.workorder_items_id, 'selling_price', e.target.value)}
                              />
                            </td>
                          )}
                        </tr>

                        {/* Inline expandable panel for Serial Number */}
                        {isExpanded && (
                          <tr className={`${idx % 2 ? 'bg-gray-50' : 'bg-white'}`}>
                            <td colSpan={colCount} className="px-6 pb-4">
                              <div className="mt-1 border rounded-md p-3 bg-gray-50">
                                <div className="text-sm font-medium mb-2">Machine base serial / note</div>
                                <input
                                  type="text"
                                  className="border rounded px-2 py-1 w-full"
                                  value={it.item_sn ?? ''}
                                  placeholder="Machine base serial number, or a note"
                                  onChange={(e) => setItemField(it.workorder_items_id, 'item_sn', e.target.value)}
                                  onClick={stop}
                                />
                                <div className="text-xs text-gray-600 mt-2">
                                  Base serial / note for the machine. Saved with the main “Save” button.
                                  Per-unit serials (e.g. the console/screen serial on cardio) go on each lot below.
                                </div>
                                {/* G3: per-unit lot slots (assign lots by SKU; per-lot serial).
                                    Shown for real products only — custom/OTHER lines don't carry lots. */}
                                {!it.is_custom && it.product_id !== 'OTHER' && (
                                  <LotSlots item={it} actorId={userId} onChanged={reloadActivity} />
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}

                {/* Pending new rows */}
                {pendingNewItems.map((row, rowIndex) => {
                  const selected = products.find((p) => p.sku === row.product_id);
                  const isCustom = !!row.is_custom || row.product_id === 'OTHER';

                  return (
                    <tr key={row.tempId} className="bg-white align-top">
                      <td className="px-4 py-3 text-sm">
                        <input
                          type="number"
                          min="1"
                          step="1"
                          className="border rounded px-2 py-1 w-14"
                          value={row.quantity}
                          onChange={(e) => setPendingField(row.tempId, 'quantity', e.target.value)}
                          onClick={stop}
                        />
                      </td>

                      <td className="px-4 py-3 text-sm w-48" onClick={stop}>
                        <ProductSelect
                          products={products}
                          value={row.product_id}
                          onChange={(sku) => {
                            if (sku === 'OTHER') {
                              setPendingField(row.tempId, 'product_id', 'OTHER');
                              setPendingField(row.tempId, 'is_custom', true);
                              setPendingField(row.tempId, 'backordered', false); // P63
                              // P39 review: a code pre-filled from the previous product doesn't belong
                              // to a custom item — reset it to NA; a hand-chosen one is kept.
                              if (!row.condition || row.condition_prefilled) {
                                setPendingField(row.tempId, 'condition', 'NA');
                                setPendingField(row.tempId, 'condition_prefilled', false);
                              }
                            } else {
                              setPendingField(row.tempId, 'product_id', sku);
                              setPendingField(row.tempId, 'backordered', false); // P62
                              setPendingField(row.tempId, 'is_custom', false);
                              // P39: pre-fill the condition from the product (still editable), same
                              // rule as Create Workorder. Clearing the pick (sku '') leaves it alone.
                              if (sku) {
                                const picked = conditionForEditRowPick(products.find((p) => p.sku === sku), row);
                                setPendingField(row.tempId, 'condition', picked.condition);
                                setPendingField(row.tempId, 'condition_prefilled', picked.prefilled);
                              }
                            }
                          }}
                        />
                      </td>

                      <td className="px-4 py-3 text-sm text-gray-700">
                        {!isCustom ? (
                          selected ? (
                            <>
                              {selected.name}
                              <BackorderTick
                                className="mt-2"
                                row={row}
                                product={afterRowsAbove(selected, pendingNewItems.slice(0, rowIndex))}
                                summary={backorderSummary}
                                onChange={(v) => setPendingField(row.tempId, 'backordered', v)}
                              />
                            </>
                          ) : <span className="text-gray-600">—</span>
                        ) : (
                          <div className="space-y-2">
                            <input
                              type="text"
                              className="border rounded px-2 py-1 w-full"
                              placeholder="Custom description *"
                              value={row.custom_description || ''}
                              onChange={(e) => setPendingField(row.tempId, 'custom_description', e.target.value)}
                            />
                            <input
                              type="number"
                              step="0.01"
                              className="border rounded px-2 py-1 w-full"
                              placeholder="Unit price (optional)"
                              value={row.custom_unit_price || ''}
                              onChange={(e) => setPendingField(row.tempId, 'custom_unit_price', e.target.value)}
                            />
                            <BackorderTick row={row} summary={backorderSummary} onChange={(v) => setPendingField(row.tempId, 'backordered', v)} />
                            <div className="text-xs text-gray-500">SKU: OTHER (custom item)</div>
                            <button
                              type="button"
                              className="mt-1 rounded border px-2 py-1 text-xs hover:bg-gray-50"
                              onClick={() => {
                                setPendingField(row.tempId, 'is_custom', false);
                                setPendingField(row.tempId, 'product_id', '');
                                setPendingField(row.tempId, 'custom_description', '');
                                setPendingField(row.tempId, 'custom_unit_price', '');
                              }}
                            >
                              Use Catalog
                            </button>
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3 text-sm" onClick={stop}>
                        <select
                          className="border rounded px-2 py-1 w-full"
                          value={row.condition}
                          onChange={(e) => {
                            setPendingField(row.tempId, 'condition', e.target.value);
                            setPendingField(row.tempId, 'condition_prefilled', false); // P39: chosen by hand — keep it
                          }}
                        >
                          <option>New</option>
                          <option>Reco</option>
                          <option>AT</option>
                          <option>CS</option>
                          <option>CCG</option>
                          <option>NA</option>
                        </select>
                      </td>

                      <td className="px-4 py-3 text-sm" onClick={stop}>
                        <select
                          className="border rounded px-2 py-1 w-full"
                          value={row.technician_id || ''}
                          onChange={(e) => setPendingField(row.tempId, 'technician_id', e.target.value)}
                        >
                          <option value="" disabled>Select tech</option>
                          {techs.map((t) => (
                            <option key={t.id} value={t.id}>{t.id} — {t.name}</option>
                          ))}
                        </select>
                      </td>

                      {/* Unsaved new row: "Discard" undoes the "Add item" (nothing saved yet). */}
                      <td className="px-4 py-3 text-sm text-gray-600">
                        <div className="flex items-center justify-between gap-2">
                          <span>Not in Workshop</span>
                          <button
                            type="button"
                            onClick={() => handleRemovePendingRow(row.tempId)}
                            className="rounded border px-2 py-1 text-xs hover:bg-gray-50"
                            title="Discard this unsaved row"
                          >
                            Discard
                          </button>
                        </div>
                      </td>

                      {isSuperadmin && (
                        <td className="px-4 py-3 text-sm" onClick={stop}>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            className="border rounded px-2 py-1 w-full"
                            value={row.selling_price ?? ''}
                            placeholder="e.g. 199.00"
                            onChange={(e) => setPendingField(row.tempId, 'selling_price', e.target.value)}
                          />
                        </td>
                      )}
                    </tr>
                  );
                })}

                {!items.length && !pendingNewItems.length && (
                  <tr><td className="px-4 py-4 text-center text-sm text-gray-500" colSpan={colCount}>No items.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Pending changes hint */}
        {pendingAdds ? (
          <div className="mt-3 text-sm text-gray-700">
            <span className="mr-4">• {pendingAdds} item(s) queued to add</span>
          </div>
        ) : null}

        {/* Activity Log + Notes/Charges */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-6">
          <div className="md:col-span-2 rounded-xl border bg-white p-3">
            <div className="font-semibold mb-2 text-center">Activity Log</div>
            <div className="h-72 overflow-y-auto border rounded p-2 text-sm font-mono bg-gray-50">
              {activity.length ? activity.map((l) => {
                const row = activityLine(l);
                if (row.note) {
                  return (
                    <div key={l.id}>
                      {row.text}{" "}
                      <span className="italic text-gray-700">"{row.note}"</span>
                    </div>
                  );
                }
                // G25: website-stock lines GS must act on stand out.
                return (
                  <div key={l.id} className={row.tone === 'warn' ? 'text-amber-800 bg-amber-50' : undefined}>
                    {row.text}
                  </div>
                );
              }) : <div className="text-gray-500">No activity yet.</div>}
            </div>
          </div>

          <div className="rounded-xl border bg-white p-3">
            <div className="font-semibold mb-2">Notes</div>
            {/* P62: automatic; not part of the typed notes, and gone once the stock is in. */}
            <div className="mb-2 text-sm empty:hidden"><BackorderNote items={items} detail /></div>
            <textarea
              className={`w-full border rounded p-2 h-28 ${isWorkshop ? 'bg-gray-50' : ''}`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              readOnly={isWorkshop}
              placeholder="Notes"
            />

            {!isWorkshop && (
              <>
                {/* P48: see and correct the delivery place (suburb / state / postcode). */}
                <div className="mt-4">
                  <DeliveryPlaceEditor value={place} onChange={setPlace} idPrefix="wo-place" showPostcode={'delivery_postcode' in (wo || {})} />
                </div>
                <div className="mt-4">
                  <div className="text-sm text-gray-600 mb-1">Delivery Charged ($)</div>
                  <input
                    type="number"
                    step="0.01"
                    className="w-full border rounded p-2"
                    value={deliveryCharged ?? ''}
                    onChange={(e) => setDeliveryCharged(e.target.value)}
                    placeholder="Value"
                  />
                </div>

                {/* Delivery type + flags + installation cost (G2) */}
                <div className="mt-3">
                  <div className="text-sm text-gray-600 mb-1">Delivery Type</div>
                  <select
                    className="w-full border rounded p-2"
                    value={deliveryType}
                    onChange={(e) => setDeliveryType(e.target.value)}
                  >
                    <option value="Standard">Standard delivery</option>
                    <option value="Standard + Installation">Standard + Installation</option>
                    <option value="Customer Collect">Customer Collect (no delivery fee)</option>
                  </select>
                </div>
                {deliveryType === 'Standard + Installation' && (
                  <div className="mt-3">
                    <div className="text-sm text-gray-600 mb-1">Installation cost to us ($)</div>
                    <input
                      type="number"
                      step="0.01"
                      className="w-full border rounded p-2"
                      value={installationCost ?? ''}
                      onChange={(e) => setInstallationCost(e.target.value)}
                      placeholder="Value"
                    />
                  </div>
                )}
                <div className="mt-3 flex flex-col gap-1 text-sm text-gray-700">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={freeDelivery}
                      onChange={(e) => setFreeDelivery(e.target.checked)}
                    />
                    Free delivery (included in sale)
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={cashToRemovalist}
                      onChange={(e) => setCashToRemovalist(e.target.checked)}
                    />
                    Customer pays removalist cash direct
                  </label>
                </div>

                <div className="mt-3">
                  <div className="text-sm text-gray-600 mb-1">Outstanding Balance ($)</div>
                  <input
                    type="number"
                    step="0.01"
                    className="w-full border rounded p-2"
                    value={outstandingBalance ?? ''}
                    onChange={(e) => setOutstandingBalance(e.target.value)}
                    placeholder="Value"
                  />
                </div>
              </>
            )}

            {String(woStatus) === 'Completed' && !isWorkshop && (
              <div className="mt-4 border rounded p-3 bg-amber-50">
                <div className="text-sm font-medium mb-2">Workorder Status</div>
                <div className="flex items-center gap-2">
                  <select
                    className="border rounded px-2 py-1"
                    value={woStatus}
                    onChange={(e) => setWoStatus(e.target.value)}
                  >
                    <option value="Completed">Completed</option>
                    <option value="Work Ordered">Work Ordered</option>
                  </select>
                  <span className="text-xs text-gray-600">
                    Change back to <span className="font-semibold">Work Ordered</span> if further work is needed.
                  </span>
                </div>
              </div>
            )}

            <div className="mt-4 flex gap-2">
              <button
                onClick={handleSave}
                disabled={saving}
                className="w-full rounded-md bg-gray-900 px-4 py-2 text-white hover:bg-black/90 disabled:opacity-60"
              >
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>

        {showCustomerModal && (
          <CreateCustomerModal
            mode={wo.customer_id ? 'edit' : 'create'}
            customerId={wo.customer_id || null}
            initialForm={customerInitial}
            onClose={() => setShowCustomerModal(false)}
            onSuccess={(updated) => {
              if (updated?.name) {
                setWo((prev) => ({ ...prev, customer_name: updated.name, customer_id: updated.id ?? prev.customer_id }));
              }
              setShowCustomerModal(false);
            }}
          />
        )}

        {/* G5: centred scan-in result (success / warn / error), manual close or 5s auto-close. */}
        <ScanResultModal result={scanResult} onClose={closeScanResult} />
      </main>
    </div>
  );
}
