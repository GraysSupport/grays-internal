import { Fragment, useEffect, useMemo, useState, useCallback, useRef, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import DeliveryTabs from '../../components/DeliveryTabs';
import { carrierColor } from '../../utils/carrierColors';
import { DispatchEvidenceButton } from '../../components/DispatchEvidencePanel';
import { authHeaders, getRoles, hasAnyRole } from '../../utils/auth';
import {
  RUN_ORDER_ROLES, compareStops, sameRun, moveStop, neighbourInRun, runOrderPayload, stopsInRun,
} from '../../utils/runOrder';
import { currentUserIsWorkshop, identityHeaders } from '../../utils/workshopAccess';
import { BalanceBadge, CarrierName, ViewOnlyNotice, fmtDay } from '../../components/DeliveryViewOnly';

const ALL_STATUSES = ['To Be Booked', 'Booked for Delivery', 'Delivery Completed'];

// Row navigation helpers (same pattern as To-Be-Booked)
const useRowNav = (navigate) => {
  const go = useCallback((wid) => {
    if (!wid) return;
    navigate(`/delivery_operations/workorder/${wid}`);
  }, [navigate]);
  return go;
};

// Ignore row navigation if the click came from an interactive element,
// or if the user is currently selecting text.
function shouldBlockRowNav(e) {
  if (!e) return false;
  if (e.defaultPrevented) return true;
  const t = e.target;
  // any interactive element or opt‐out class
  if (t.closest('input, textarea, select, button, a, [role="button"], [contenteditable="true"], .no-row-nav')) {
    return true;
  }
  // if a text selection exists (drag highlight)
  const sel = window.getSelection?.();
  if (sel && sel.toString().length > 0) return true;

  return false;
}

function fmtMoney(n) {
  if (n == null || n === '') return '—';
  const v = Number(n);
  if (Number.isNaN(v)) return '—';
  return v.toLocaleString(undefined, { style: 'currency', currency: 'AUD' });
}
function formatQty(q) {
  const n = Number(q);
  if (Number.isNaN(n)) return String(q ?? '');
  if (Number.isInteger(n)) return String(n);
  return n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
function itemsTextFromWorkorderItems(items) {
  if (!Array.isArray(items) || !items.length) return '—';
  return items.map((it) => `${formatQty(it.quantity)} × ${it.product_name || it.product_id || ''}`).join(', ');
}
function ymd(dateIso) {
  if (!dateIso) return 'Unscheduled';
  const d = new Date(dateIso);
  if (Number.isNaN(d.getTime())) return 'Unscheduled';
  return d.toISOString().slice(0, 10);
}
function niceDate(isoOrYmd) {
  const s = isoOrYmd?.length === 10 ? isoOrYmd : ymd(isoOrYmd);
  if (s === 'Unscheduled') return s;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

// Stop row navigation for inner controls
const stopRowNav = {
  onClick: (e) => e.stopPropagation(),
  onMouseDown: (e) => e.stopPropagation(),
  onKeyDown: (e) => e.stopPropagation(),
};

function CompactMoneyInput({ value, onChange, onBlur, placeholder = '0.00', widthClass = 'w-20', inputRef, disabled }) {
  return (
    <div className={`inline-flex items-center rounded border bg-white ${widthClass} ${disabled ? 'opacity-60' : ''}`}>
      <span className="px-2 text-gray-500 select-none">$</span>
      <input
        ref={inputRef}
        type="number"
        step="0.01"
        className="w-full min-w-0 appearance-none border-0 px-2 py-1 text-right font-mono text-sm focus:outline-none"
        style={{ WebkitAppearance: 'none', MozAppearance: 'textfield' }}
        value={value ?? ''}
        placeholder={placeholder}
        onChange={onChange}
        onBlur={onBlur}
        disabled={disabled}
      />
    </div>
  );
}

function DeliverySchedulePage() {
  const navigate = useNavigate();
  const goWorkorder = useRowNav(navigate);
  // G24 (owner, 2 Nov 2026): workshop logins (technician / workshop / WK) see the schedule view-only.
  const readOnly = useMemo(() => currentUserIsWorkshop(), []);

  const location = useLocation();
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const when = params.get('when');      // "today" | "this-week" | null
  const filter = params.get('filter');  // "customer-collect" | null

  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState([]);
  const [removalists, setRemovalists] = useState([]);
  const [search, setSearch] = useState('');
  const [filterDate, setFilterDate] = useState('');            // NEW
  const [filterRemovalist, setFilterRemovalist] = useState(''); // NEW
  const [savingIds, setSavingIds] = useState(new Set());
  const [savingWO, setSavingWO] = useState(new Set());

  // G9: saved stop order per delivery ({ delivery_id: stop number }). `runOrderAvailable` is
  // false until the run_order column exists on this database (prod before migration 0008) —
  // the reorder controls stay hidden and the schedule sorts exactly as it always has.
  const [runOrder, setRunOrder] = useState({});
  const [runOrderAvailable, setRunOrderAvailable] = useState(false);
  const canReorderRole = useMemo(() => hasAnyRole(getRoles(), RUN_ORDER_ROLES), []);
  const dragRef = useRef(null);       // the delivery being dragged (a ref: no re-render mid-drag)
  const runOrderRef = useRef({});     // latest order, for moves made faster than a re-render
  const saveChainRef = useRef(Promise.resolve()); // run-order saves go one at a time, in order
  const refocusRef = useRef(null);    // `${delivery_id}-${dir}` — restore focus after a keyboard move

  const currentUserId = useMemo(() => {
    try {
      const raw = localStorage.getItem('user');
      const u = raw ? JSON.parse(raw) : null;
      const id = (u?.user_id ?? u?.id ?? u?.code ?? '').toString().toUpperCase().slice(0, 2);
      return id || 'NA';
    } catch { return 'NA'; }
  }, []);

  // today + week bounds for URL filters
  const today = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }, []);
  const weekBounds = useMemo(() => {
    const d = new Date(today);
    const day = (d.getDay() + 6) % 7;
    const start = new Date(d); start.setDate(d.getDate() - day);
    const end = new Date(start); end.setDate(start.getDate() + 7);
    return { start, end };
  }, [today]);
  const ymdOnly = (iso) => {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  };

  function startToast(prefix, key) {
    const id = `${prefix}-${key}-${Date.now()}`;
    toast.loading('Updating…', { id });
    return id;
  }
  function resolveToast(id, ok, msg) {
    (ok ? toast.success : toast.error)(msg, { id });
  }

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (!stored) { navigate('/'); return; }

    let mounted = true;
    (async () => {
      setLoading(true);
      toast.loading('Loading schedule…', { id: 'sched-load' });
      try {
        // Identity headers: the server hides money + contact details from workshop logins.
        const res = await fetch('/api/delivery?include_removalists=1', { headers: identityHeaders() });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || 'Failed to load deliveries');

        const deliveries = Array.isArray(data) ? data : (data.deliveries || []);
        const rems = Array.isArray(data.removalists) ? data.removalists : [];

        // Only Booked for Delivery
        const booked = deliveries.filter(d => d.delivery_status === 'Booked for Delivery');

        // Fallback like the other page
        // (a workshop login has balance_status, never the balance — no reason to look it up)
        const needWO = booked.some(d => d.items_text == null || (!readOnly && d.outstanding_balance == null) || d.items);
        let woMap = {};
        if (needWO) {
          const ids = [...new Set(booked.map(d => d.workorder_id).filter(Boolean))];
          await Promise.all(ids.map(async wid => {
            try {
              const r = await fetch(`/api/workorder?id=${encodeURIComponent(wid)}`, { headers: identityHeaders() });
              const j = await r.json();
              if (r.ok) woMap[wid] = j;
            } catch {}
          }));
        }

        const normalized = booked.map(d => {
          const wo = d.workorder_id ? woMap[d.workorder_id] : null;

          let itemsText = '—';
          if (wo?.items?.length) itemsText = itemsTextFromWorkorderItems(wo.items);
          else if (Array.isArray(d.items) && d.items.length) itemsText = itemsTextFromWorkorderItems(d.items);
          else if (typeof d.items_text === 'string') itemsText = d.items_text.replace(/\b(\d+)(?:\.0+)\b/g, '$1');

          const outstanding = readOnly ? null
            : d.outstanding_balance != null ? Number(d.outstanding_balance)
            : wo ? Number(wo.outstanding_balance || 0) : null;

          const removalistName =
            d.removalist_name ||
            rems.find((r) => Number(r.id) === Number(d.removalist_id))?.name ||
            '';

          return { ...d, items_text: itemsText, outstanding_balance: outstanding, removalist_name: removalistName };
        });

        if (!mounted) return;
        setRows(normalized);
        setRemovalists(rems);
        toast.success('Schedule loaded', { id: 'sched-load' });
      } catch (e) {
        toast.error(e.message || 'Failed to load', { id: 'sched-load' });
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    return () => { mounted = false; };
  }, [navigate, readOnly]);

  // G9: the saved stop order. Read separately (not in the big list query) so a database
  // without the run_order column simply answers `available: false`.
  const applyRunOrder = useCallback((next) => {
    runOrderRef.current = next;
    setRunOrder(next);
  }, []);
  const loadRunOrder = useCallback(async () => {
    try {
      const res = await fetch('/api/delivery?resource=run-order');
      if (!res.ok) return null;
      const data = await res.json();
      return data?.available ? (data.order || {}) : null;
    } catch {
      return null; // No saved order is not an error — the schedule keeps its default order.
    }
  }, []);
  useEffect(() => {
    let mounted = true;
    loadRunOrder().then((order) => {
      if (!mounted || !order) return;
      applyRunOrder(order);
      setRunOrderAvailable(true);
    });
    return () => { mounted = false; };
  }, [loadRunOrder, applyRunOrder]);

  // Helper to detect "Customer Collect" by resolved carrier name
  const isCustomerCollect = useCallback((row) => {
    const resolved =
      (row.removalist_name && row.removalist_name.trim()) ||
      (row.removalist_id != null
        ? (removalists.find(r => Number(r.id) === Number(row.removalist_id))?.name || '')
        : '');
    return (resolved || '').trim().toLowerCase() === 'customer collect';
  }, [removalists]);

  // === COMBINED FILTERS (search + date + removalist)
  const filtered = useMemo(() => {
    let list = rows;

    // URL-based filters
    if (when === 'today') {
      list = list.filter((d) => {
        const dt = ymdOnly(d.delivery_date);
        return dt && dt.getTime() === today.getTime();
      });
    } else if (when === 'this-week') {
      list = list.filter((d) => {
        const dt = ymdOnly(d.delivery_date);
        return dt && dt >= weekBounds.start && dt < weekBounds.end;
      });
    }
    if (filter === 'customer-collect') {
      list = list.filter((d) => isCustomerCollect(d));
    }

    // Existing search filter
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((d) =>
        [
          d.customer_name ?? '',
          d.delivery_suburb ?? '',
          d.delivery_state ?? '',
          d.items_text ?? '',
          d.invoice_id ?? '',
          d.removalist_name ?? '',
        ].join(' ').toLowerCase().includes(q)
      );
    }

    // Existing date/removalist dropdown filters
    if (filterDate) list = list.filter(d => ymd(d.delivery_date) === filterDate);
    if (filterRemovalist) {
      const target = filterRemovalist.trim().toLowerCase();
      list = list.filter(d => (d.removalist_name || '').trim().toLowerCase() === target);
    }

    return list;
  }, [rows, when, filter, search, filterDate, filterRemovalist, today, weekBounds, isCustomerCollect]);

  // Split rows into Customer Collect vs non-CC
  const { customerCollectRows, nonCustomerCollectRows } = useMemo(() => {
    const cc = [];
    const non = [];
    for (const r of filtered) {
      (isCustomerCollect(r) ? cc : non).push(r);
    }
    // sort CC by date asc, then customer, then suburb
    cc.sort((a, b) => {
      const ad = ymd(a.delivery_date);
      const bd = ymd(b.delivery_date);
      const dcmp = ad.localeCompare(bd);
      if (dcmp !== 0) return dcmp;
      const ncmp = String(a.customer_name || '').localeCompare(String(b.customer_name || ''));
      if (ncmp !== 0) return ncmp;
      return String(a.delivery_suburb || '').localeCompare(String(b.delivery_suburb || ''));
    });
    return { customerCollectRows: cc, nonCustomerCollectRows: non };
  }, [filtered, isCustomerCollect]);

  // Group non-CC by date (yyyy-mm-dd), then sort
  const dates = useMemo(() => {
    const map = new Map();
    for (const r of nonCustomerCollectRows) {
      const key = ymd(r.delivery_date);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    }
    return [...map.entries()]
      .sort(([a],[b]) => a.localeCompare(b))
      .map(([k, v]) => [k, v]);
  }, [nonCustomerCollectRows]);

  // G9: reordering is offered only when the whole schedule is on screen. With a search or a
  // filter applied, some of a run's stops are hidden, and "move up" would mean something
  // different from what the user sees.
  const reorderEnabled = canReorderRole && !readOnly && runOrderAvailable && filtered.length === rows.length;

  // Move `fromId` to where `toId` sits — same carrier AND same day only (sameRun).
  //
  // Optimistic: the row moves at once. Saves are QUEUED so two quick moves (↑ ↑ on the
  // keyboard) reach the server in the order they were made — each save carries the run's
  // complete order, so the last one in is the truth. If a save is refused, the screen is
  // reloaded from the server rather than rewound to a snapshot (a snapshot would also throw
  // away later moves that DID save).
  const moveRunStop = useCallback((fromId, toId) => {
    const ids = moveStop(rows, runOrderRef.current, fromId, toId);
    if (!ids) return false;
    const row = rows.find((r) => r.delivery_id === fromId);
    const next = { ...runOrderRef.current };
    ids.forEach((id, i) => { next[id] = i + 1; });
    applyRunOrder(next);

    const payload = JSON.stringify(runOrderPayload(row, ids));
    saveChainRef.current = saveChainRef.current.then(async () => {
      try {
        const res = await fetch('/api/delivery?resource=run-order', {
          method: 'PUT',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: payload,
        });
        if (res.ok) return;
        const data = await res.json().catch(() => ({}));
        throw new Error(
          res.status === 401 ? 'your sign-in has expired — sign in again'
            : res.status === 403 ? 'you don’t have permission to reorder runs'
              : (data?.error || 'please try again')
        );
      } catch (e) {
        toast.error(`Stop order not saved — ${e.message}`);
        const fresh = await loadRunOrder();
        if (fresh) applyRunOrder(fresh);
      }
    });
    return true;
  }, [rows, applyRunOrder, loadRunOrder]);

  // After a Move up/down the table re-renders and the button loses focus — put it back.
  useEffect(() => {
    const key = refocusRef.current;
    if (!key) return;
    refocusRef.current = null;
    const [id, dir] = key.split('-');
    const other = dir === 'up' ? 'down' : 'up';
    const pick = (d) => document.querySelector(`[data-run-move="${id}-${d}"]:not(:disabled)`);
    (pick(dir) || pick(other))?.focus();
  }, [runOrder]);

  // G9 drag-and-drop. Only the ⠿ HANDLE is draggable — making the whole row draggable would
  // stop people selecting an invoice number or a name to copy, and breaks text inputs inside a
  // draggable ancestor in Firefox. The row is the DROP TARGET. The dragged delivery lives in a
  // ref and the cues are set straight on the DOM node, so nothing re-renders (and re-mounts
  // the table) mid-drag. Backgrounds as well as outlines: Safari doesn't draw outline on <tr>.
  const DROP_CUES = ['outline', 'outline-2', 'outline-gray-400', 'outline-red-400', '!bg-gray-200', '!bg-red-100'];
  const clearCue = (el) => { el.classList.remove(...DROP_CUES); el.removeAttribute('title'); };
  const runHandleProps = (row) => ({
    draggable: true,
    onDragStart: (e) => {
      dragRef.current = row;
      const tr = e.currentTarget.closest('tr');
      tr?.classList.add('opacity-50');
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(row.delivery_id));
        if (tr) e.dataTransfer.setDragImage(tr, 16, 16);
      } catch { /* jsdom */ }
    },
    onDragEnd: (e) => {
      dragRef.current = null;
      e.currentTarget.closest('tr')?.classList.remove('opacity-50');
    },
  });
  const runDropProps = (row) => ({
    onDragOver: (e) => {
      const from = dragRef.current;
      if (!reorderEnabled || !from || from.delivery_id === row.delivery_id) return;
      // Same carrier AND same day → a valid drop; anything else gets the red cue.
      if (sameRun(from, row)) {
        e.preventDefault();
        e.currentTarget.classList.add('outline', 'outline-2', 'outline-gray-400', '!bg-gray-200');
      } else {
        e.currentTarget.classList.add('outline', 'outline-2', 'outline-red-400', '!bg-red-100');
        e.currentTarget.title = 'Stops can only be reordered within the same carrier and day';
      }
    },
    onDragLeave: (e) => {
      if (e.currentTarget.contains(e.relatedTarget)) return; // moving between this row's own cells
      clearCue(e.currentTarget);
    },
    onDrop: (e) => {
      clearCue(e.currentTarget);
      const from = dragRef.current;
      dragRef.current = null;
      if (!from) return;
      e.preventDefault();
      if (sameRun(from, row)) moveRunStop(from.delivery_id, row.delivery_id);
    },
  });

  const saveDelivery = useCallback(async (deliveryId, patch) => {
    if (!deliveryId || !patch || typeof patch !== 'object') return;
    const toastId = startToast('saveDelivery', deliveryId);
    setSavingIds(prev => new Set(prev).add(deliveryId));
    try {
      const res = await fetch(`/api/delivery?id=${encodeURIComponent(deliveryId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...patch, user_id: currentUserId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Save failed');

      setRows((list) => {
        if ('delivery_status' in patch && patch.delivery_status !== 'Booked for Delivery') {
          return list.filter((r) => r.delivery_id !== deliveryId);
        }
        return list.map((r) =>
          r.delivery_id === deliveryId ? { ...r, ...patch } : r
        );
      });
      // G9: a stop number belongs to one run (carrier + day). Re-booked → it no longer applies
      // (the server stops returning it too — see run_order_key in lib/deliveryRunOrder.js).
      if (('removalist_id' in patch || 'delivery_date' in patch) && runOrderRef.current[deliveryId] != null) {
        const next = { ...runOrderRef.current };
        delete next[deliveryId];
        applyRunOrder(next);
      }

      resolveToast(toastId, true, 'Saved');
    } catch (e) {
      resolveToast(toastId, false, e.message || 'Save failed');
    } finally {
      setSavingIds(prev => {
        const copy = new Set(prev);
        copy.delete(deliveryId);
        return copy;
      });
    }
  }, [currentUserId, applyRunOrder]);

  const saveWorkorderPayment = useCallback(async (workorder_id, newOutstanding) => {
    if (!workorder_id) return;
    const toastId = startToast('saveWO', workorder_id);
    setSavingWO(prev => new Set(prev).add(workorder_id));
    try {
      const res = await fetch(`/api/workorder?id=${encodeURIComponent(workorder_id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outstanding_balance: newOutstanding, user_id: currentUserId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Payment update failed');

      setRows(list => list.map(r => (r.workorder_id === workorder_id ? { ...r, outstanding_balance: newOutstanding } : r)));
      resolveToast(toastId, true, 'Payment updated');
    } catch (e) {
      resolveToast(toastId, false, e.message || 'Payment save failed');
    } finally {
      setSavingWO(prev => {
        const copy = new Set(prev);
        copy.delete(workorder_id);
        return copy;
      });
    }
  }, [currentUserId]);

  // ===== Carrier dropdown via portal =====
  function CarrierDropdownPortal({ anchorRef, options, onPick, onClose, open }) {
    const [rect, setRect] = useState(null);
    const menuRef = useRef(null);

    useLayoutEffect(() => {
      if (!open) return;
      const update = () => {
        const r = anchorRef.current?.getBoundingClientRect();
        if (r) setRect({ top: r.bottom + 4, left: r.left, width: r.width });
      };
      update();
      const onScroll = () => update();
      const onResize = () => update();
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onResize);
      return () => {
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onResize);
      };
    }, [open, anchorRef]);

    useEffect(() => {
      if (!open) return;
      const handleClick = (e) => {
        if (!menuRef.current?.contains(e.target) && !anchorRef.current?.contains(e.target)) {
          onClose?.();
        }
      };
      document.addEventListener('mousedown', handleClick);
      return () => document.removeEventListener('mousedown', handleClick);
    }, [open, onClose, anchorRef]);

    if (!open || !rect) return null;

    return createPortal(
      <div
        ref={menuRef}
        style={{ position: 'fixed', top: rect.top, left: rect.left, width: rect.width, zIndex: 1000 }}
        className="max-h-60 overflow-auto rounded-lg border bg-white shadow-xl"
      >
        {options.length ? options.map((r) => {
          const bg = carrierColor(r.name);
          return (
            <button
              key={r.id}
              type="button"
              className="block w-full cursor-pointer px-3 py-2 text-left text-sm"
              style={bg ? { backgroundColor: bg } : undefined}
              onMouseDown={() => onPick(r)}
            >
              <div className="font-medium">{r.name}</div>
              <div className="text-xs text-gray-500">ID: {r.id}</div>
            </button>
          );
        }) : (
          <div className="px-3 py-3 text-sm text-gray-500">No carriers</div>
        )}
      </div>,
      document.body
    );
  }

  const CarrierCell = ({ row }) => {
    const [searchText, setSearchText] = useState(row.removalist_name || '');
    const [open, setOpen] = useState(false);
    const inputRef = useRef(null);
    const isSaving = savingIds.has(row.delivery_id);

    // Derive display name directly
    const displayName =
      (row.removalist_name && row.removalist_name.trim())
        ? row.removalist_name
        : (row.removalist_id != null
            ? (removalists.find(r => Number(r.id) === Number(row.removalist_id))?.name || '')
            : ''
          );

    const colorHex = carrierColor(displayName);
    const inputStyle = colorHex ? { backgroundColor: colorHex } : undefined;

    // keep input text synced with latest value when dropdown closes
    useEffect(() => {
      if (!open) setSearchText(displayName || '');
    }, [displayName, open]);

    const q = (searchText || '').toLowerCase().trim();
    const list = !q
      ? removalists.slice(0, 50)
      : removalists.filter(r => (`${r.id} ${r.name}`).toLowerCase().includes(q)).slice(0, 50);

    return (
      <div className="relative w-full" {...stopRowNav}>
        <input
          ref={inputRef}
          className="w-full rounded border px-2 py-1 text-sm disabled:opacity-60"
          value={open ? searchText : (displayName || '')}
          placeholder="Search carrier…"
          onFocus={() => setOpen(true)}
          onChange={(e) => setSearchText(e.target.value)}
          disabled={isSaving}
          style={inputStyle}
          {...stopRowNav}
        />
        <CarrierDropdownPortal
          anchorRef={inputRef}
          options={list}
          open={open}
          onClose={() => setOpen(false)}
          onPick={async (r) => {
            setOpen(false);
            setSearchText(r.name);
            if (Number(row.removalist_id) !== Number(r.id)) {
              await saveDelivery(row.delivery_id, {
                removalist_id: Number(r.id),
                removalist_name: r.name, // optimistic patch so UI updates immediately
              });
            }
          }}
        />
      </div>
    );
  };

  const DateCell = ({ row }) => {
    const [val, setVal] = useState(() => ymd(row.delivery_date) === 'Unscheduled' ? '' : ymd(row.delivery_date));
    useEffect(() => { setVal(ymd(row.delivery_date) === 'Unscheduled' ? '' : ymd(row.delivery_date)); }, [row.delivery_date]);
    const busy = savingIds.has(row.delivery_id);
    return (
      <input
        type="date"
        className="w-full rounded border px-2 py-1 text-sm disabled:opacity-60"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onBlur={() => saveDelivery(row.delivery_id, { delivery_date: val || null })}
        disabled={busy}
        {...stopRowNav}
      />
    );
  };

  const NotesCell = ({ row }) => {
    const [val, setVal] = useState(row.notes ?? '');
    useEffect(() => { setVal(row.notes ?? ''); }, [row.notes]);
    const busy = savingIds.has(row.delivery_id) && val !== (row.notes || '');
    return (
      <div className="flex flex-col gap-1 w-full" {...stopRowNav}>
        <textarea
          className="w-full min-h-[38px] resize-y rounded border px-2 py-1 text-sm disabled:opacity-60"
          value={val}
          placeholder="Notes"
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => saveDelivery(row.delivery_id, { notes: val || null })}
          disabled={savingIds.has(row.delivery_id)}
          {...stopRowNav}
        />
        {busy && <span className="text-xs text-gray-600">Saving…</span>}
      </div>
    );
  };

  const PaymentCell = ({ row }) => {
    const [val, setVal] = useState(
      row.outstanding_balance == null ? '' : Number(row.outstanding_balance).toFixed(2)
    );
    useEffect(() => {
      setVal(row.outstanding_balance == null ? '' : Number(row.outstanding_balance).toFixed(2));
    }, [row.outstanding_balance]);

    const busy = savingWO.has(row.workorder_id);
    const isPaid = !(val === '' || Number(val) > 0);

    const label = isPaid ? (
      <span className="rounded-full bg-green-50 px-2.5 py-0.5 text-[11px] font-semibold text-green-700 ring-1 ring-inset ring-green-200">
        Paid
      </span>
    ) : (
      <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-200">
        Outstanding
      </span>
    );

    return (
      <div className="flex w-full flex-col items-center gap-1 text-center" {...stopRowNav}>
        <CompactMoneyInput
          widthClass="w-20"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => {
            const num = val === '' ? 0 : Number(val);
            if (Number.isNaN(num)) return;
            if (num !== Number(row.outstanding_balance || 0)) {
              saveWorkorderPayment(row.workorder_id, num);
            }
          }}
          disabled={busy}
        />
        {busy ? (
          <span className="text-xs text-gray-600">Saving…</span>
        ) : (
          <div className="w-full flex justify-center">{label}</div>
        )}
      </div>
    );
  };

  const MoneyCell = ({ row, field }) => {
    const [val, setVal] = useState(row[field] ?? '');
    useEffect(() => { setVal(row[field] ?? ''); }, [row, field]);
    const busy = savingIds.has(row.delivery_id);
    return (
      <div {...stopRowNav}>
        <CompactMoneyInput
          widthClass="w-20"
          value={val ?? ''}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => {
            const num = val === '' ? null : Number(val);
            const orig = row[field] == null ? null : Number(row[field]);
            if (num !== orig) saveDelivery(row.delivery_id, { [field]: num });
          }}
          disabled={busy}
        />
      </div>
    );
  };

  // Status: all 3 options; can only move to Delivery Completed if fully paid
  const StatusCell = ({ row }) => (
    <select
      className="w-full rounded border px-2 py-1 text-sm disabled:opacity-60"
      value={row.delivery_status}
      onChange={(e) => {
        const v = e.target.value;
        if (v === 'Delivery Completed') {
          const obal = Number(row.outstanding_balance || 0);
          if (Number.isFinite(obal) && obal > 0) {
            toast.error('Cannot complete: outstanding balance must be fully paid');
            return;
          }
        }
        if (v !== row.delivery_status) {
          saveDelivery(row.delivery_id, { delivery_status: v });
        }
      }}
      disabled={savingIds.has(row.delivery_id)}
      {...stopRowNav}
    >
      {ALL_STATUSES.map((s) => (
        <option key={s} value={s}>{s}</option>
      ))}
    </select>
  );

  // G24: the same columns as text — carrier, Paid / Outstanding, date, status.
  const ViewOnlyCells = ({ row }) => (
    <>
      <td className="px-3 py-2 text-sm"><CarrierName name={row.removalist_name} /></td>
      <td className="px-3 py-2 text-sm text-center"><BalanceBadge status={row.balance_status} /></td>
      <td className="px-3 py-2 text-sm">{fmtDay(row.delivery_date)}</td>
      <td className="px-3 py-2 text-sm">{row.delivery_status}</td>
    </>
  );

  // Renders a single date block; rows are CLICKABLE like To-Be-Booked
  const DateBlock = ({ dateKey, rowsForDate }) => {
    // G9: carrier, then saved stop order, then customer (unordered rows sort as before).
    const sorted = [...rowsForDate].sort(compareStops(runOrder));
    // G24: view-only drops the notes (the server withholds them) and every money column.
    const cols = (reorderEnabled ? 14 : 13) - (readOnly ? 4 : 0);

    let lastCarrier = null;

    return (
      <section className="rounded-xl border bg-white">
        <div className="p-3 text-center text-lg font-semibold">{niceDate(dateKey)}</div>
        <div className="overflow-x-auto">
          <table className="min-w-full table-fixed">
            <thead className="bg-gray-100">
              <tr className="text-left text-xs font-semibold uppercase tracking-wider text-gray-600">
                {reorderEnabled && <th className="px-3 py-2 w-28">Stop</th>}
                <th className="px-3 py-2 w-28">Invoice</th>
                <th className="px-3 py-2 w-40">Name</th>
                <th className="px-3 py-2 w-32">Suburb</th>
                <th className="px-3 py-2 w-16">State</th>
                <th className="px-3 py-2 w-[36rem]">Items</th>
                <th className="px-3 py-2 w-64">Carrier</th>
                <th className="px-3 py-2 w-16 text-center">Payment</th>
                <th className="px-3 py-2 w-40">Delivery Date</th>
                {!readOnly && <th className="px-3 py-2 w-72">Notes</th>}
                {!readOnly && <th className="px-3 py-2 w-20">Delivery Charged</th>}
                {!readOnly && <th className="px-3 py-2 w-20">Delivery Quoted</th>}
                {!readOnly && <th className="px-3 py-2 w-24">Margin</th>}
                <th className="px-3 py-2 w-56">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading && (
                <tr><td colSpan={cols} className="px-3 py-6 text-center text-sm">Loading…</td></tr>
              )}
              {!loading && sorted.length === 0 && (
                <tr><td colSpan={cols} className="px-3 py-6 text-center text-sm">No deliveries.</td></tr>
              )}
              {!loading && sorted.map((row, idx) => {
                const margin =
                  (row.delivery_charged == null ? 0 : Number(row.delivery_charged)) -
                  (row.delivery_quoted == null ? 0 : Number(row.delivery_quoted));

                const carrierChanged = (row.removalist_name || '—') !== lastCarrier;
                lastCarrier = row.removalist_name || '—';

                // G9: this row's place in its run (carrier + day), and its neighbours.
                const runStops = reorderEnabled ? stopsInRun(rows, row, runOrder) : [];
                const stopNo = runStops.findIndex((r) => r.delivery_id === row.delivery_id) + 1;
                const up = reorderEnabled ? neighbourInRun(rows, runOrder, row, 'up') : null;
                const down = reorderEnabled ? neighbourInRun(rows, runOrder, row, 'down') : null;
                const label = row.customer_name || `delivery ${row.delivery_id}`;
                const keyMove = (target, dir) => (e) => {
                  e.stopPropagation();
                  if (!target) return;
                  refocusRef.current = `${row.delivery_id}-${dir}`;
                  moveRunStop(row.delivery_id, target.delivery_id);
                };

                return (
                  <Fragment key={row.delivery_id}>
                    {carrierChanged && (
                      <tr className="bg-gray-50/80" data-run-group={`${row.removalist_id ?? 'none'}|${dateKey}`}>
                        <td colSpan={cols - 1} className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-600">
                          Carrier: {lastCarrier}
                          {/* G10 hook (not built): an "Auto-optimise run" button for this carrier + day
                              belongs here; it would send its order through moveRunStop's PUT. */}
                        </td>
                      </tr>
                    )}
                    <tr
                      className={`${idx % 2 ? 'bg-gray-50' : 'bg-white'} cursor-pointer hover:bg-gray-100 align-top`}
                      tabIndex={0}
                      {...runDropProps(row)}
                      onClick={(e) => {
                        if (shouldBlockRowNav(e)) return;
                        goWorkorder(row.workorder_id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') goWorkorder(row.workorder_id);
                      }}
                    >
                      {reorderEnabled && (
                        <td className="px-3 py-2 text-sm whitespace-nowrap" onKeyDown={(e) => e.stopPropagation()}>
                          {stopNo > 0 ? (
                            <span className="inline-flex items-center gap-1">
                              <span {...runHandleProps(row)} data-run-handle={row.delivery_id} aria-hidden="true" title="Drag to reorder within this carrier and day" className="cursor-grab select-none px-1 text-gray-500">⠿</span>
                              <span className="w-5 text-right font-semibold text-gray-700">{stopNo}</span>
                              <button
                                type="button"
                                data-run-move={`${row.delivery_id}-up`}
                                aria-label={`Move ${label} up`}
                                disabled={!up}
                                onClick={keyMove(up, 'up')}
                                className="rounded border px-1.5 py-0.5 hover:bg-gray-50 disabled:opacity-40"
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                data-run-move={`${row.delivery_id}-down`}
                                aria-label={`Move ${label} down`}
                                disabled={!down}
                                onClick={keyMove(down, 'down')}
                                className="rounded border px-1.5 py-0.5 hover:bg-gray-50 disabled:opacity-40"
                              >
                                ↓
                              </button>
                            </span>
                          ) : <span className="text-gray-600" title="Set a delivery date to order this stop">—</span>}
                        </td>
                      )}
                      <td className="px-3 py-2 text-sm font-mono">
                        {row.invoice_id || '—'}
                        {row.workorder_id && !readOnly && <div><DispatchEvidenceButton workorderId={row.workorder_id} invoiceId={row.invoice_id} /></div>}
                      </td>
                      <td className="px-3 py-2 text-sm truncate">{row.customer_name || '—'}</td>
                      <td className="px-3 py-2 text-sm">{row.delivery_suburb || '—'}</td>
                      <td className="px-3 py-2 text-sm">{row.delivery_state || '—'}</td>
                      <td className="px-3 py-2 text-sm whitespace-pre-wrap break-words leading-6">{row.items_text || '—'}</td>
                      {readOnly ? <ViewOnlyCells row={row} /> : (
                        <>
                          <td className="px-3 py-2 text-sm"><CarrierCell row={row} /></td>
                          <td className="px-3 py-2 text-sm text-center"><PaymentCell row={row} /></td>
                          <td className="px-3 py-2 text-sm"><DateCell row={row} /></td>
                          <td className="px-3 py-2 text-sm"><NotesCell row={row} /></td>
                          <td className="px-3 py-2 text-sm"><MoneyCell row={row} field="delivery_charged" /></td>
                          <td className="px-3 py-2 text-sm">
                            <MoneyCell row={row} field="delivery_quoted" />
                            {/* P37c (D9): our installation cost, recorded for Standard + Installation jobs. */}
                            {row.delivery_type === 'Standard + Installation' && (
                              <label className="mt-1 flex flex-col text-[11px] font-medium text-gray-700" {...stopRowNav}>
                                Install cost (ours)
                                <MoneyCell row={row} field="installation_cost" />
                              </label>
                            )}
                          </td>
                          <td className="px-3 py-2 text-sm">{fmtMoney(margin)}</td>
                          <td className="px-3 py-2 text-sm"><StatusCell row={row} /></td>
                        </>
                      )}
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    );
  };

  // Special Customer Collect block (now EDITABLE like others)
  const CustomerCollectBlock = ({ rowsCC }) => {
    const sorted = rowsCC; // already sorted in useMemo above
    return (
      <section className="rounded-xl border bg-white">
        <div className="p-3 text-center text-lg font-semibold">Customer Collect (All Dates)</div>
        <div className="overflow-x-auto">
          <table className="min-w-full table-fixed">
            <thead className="bg-gray-100">
              <tr className="text-left text-xs font-semibold uppercase tracking-wider text-gray-600">
                <th className="px-3 py-2 w-28">Invoice</th>
                <th className="px-3 py-2 w-40">Name</th>
                <th className="px-3 py-2 w-32">Suburb</th>
                <th className="px-3 py-2 w-16">State</th>
                <th className="px-3 py-2 w-[36rem]">Items</th>
                <th className="px-3 py-2 w-64">Carrier</th>
                <th className="px-3 py-2 w-16 text-center">Payment</th>
                <th className="px-3 py-2 w-40">Delivery Date</th>
                {!readOnly && <th className="px-3 py-2 w-72">Notes</th>}
                {!readOnly && <th className="px-3 py-2 w-20">Delivery Charged</th>}
                {!readOnly && <th className="px-3 py-2 w-20">Delivery Quoted</th>}
                {!readOnly && <th className="px-3 py-2 w-24">Margin</th>}
                <th className="px-3 py-2 w-56">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading && (
                <tr><td colSpan={readOnly ? 9 : 13} className="px-3 py-6 text-center text-sm">Loading…</td></tr>
              )}
              {!loading && sorted.length === 0 && (
                <tr><td colSpan={readOnly ? 9 : 13} className="px-3 py-6 text-center text-sm">No Customer Collect deliveries.</td></tr>
              )}
              {!loading && sorted.map((row, idx) => {
                const margin =
                  (row.delivery_charged == null ? 0 : Number(row.delivery_charged)) -
                  (row.delivery_quoted == null ? 0 : Number(row.delivery_quoted));
                return (
                  <tr
                    key={row.delivery_id}
                    className={`${idx % 2 ? 'bg-gray-50' : 'bg-white'} cursor-pointer hover:bg-gray-100 align-top`}
                    tabIndex={0}
                    onClick={(e) => {
                      if (shouldBlockRowNav(e)) return;
                      goWorkorder(row.workorder_id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') goWorkorder(row.workorder_id);
                    }}
                  >
                    <td className="px-3 py-2 text-sm font-mono">
                      {row.invoice_id || '—'}
                      {row.workorder_id && !readOnly && <div><DispatchEvidenceButton workorderId={row.workorder_id} invoiceId={row.invoice_id} /></div>}
                    </td>
                    <td className="px-3 py-2 text-sm truncate">{row.customer_name || '—'}</td>
                    <td className="px-3 py-2 text-sm">{row.delivery_suburb || '—'}</td>
                    <td className="px-3 py-2 text-sm">{row.delivery_state || '—'}</td>
                    <td className="px-3 py-2 text-sm whitespace-pre-wrap break-words leading-6">{row.items_text || '—'}</td>
                    {readOnly ? <ViewOnlyCells row={row} /> : (<>
                    {/* EDITABLE carrier */}
                    <td className="px-3 py-2 text-sm"><CarrierCell row={row} /></td>
                    {/* EDITABLE payment */}
                    <td className="px-3 py-2 text-sm text-center"><PaymentCell row={row} /></td>
                    {/* EDITABLE date */}
                    <td className="px-3 py-2 text-sm"><DateCell row={row} /></td>
                    {/* EDITABLE notes */}
                    <td className="px-3 py-2 text-sm"><NotesCell row={row} /></td>
                    {/* EDITABLE money fields */}
                    <td className="px-3 py-2 text-sm"><MoneyCell row={row} field="delivery_charged" /></td>
                    <td className="px-3 py-2 text-sm"><MoneyCell row={row} field="delivery_quoted" /></td>
                    <td className="px-3 py-2 text-sm">{fmtMoney(margin)}</td>
                    {/* EDITABLE status */}
                    <td className="px-3 py-2 text-sm"><StatusCell row={row} /></td>
                    </>)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    );
  };

  // --- PRINT HANDLER ---
  const handlePrint = () => {
    window.print();
  };

  // Unique list of removalist names for filter
  const removalistOptions = useMemo(() => {
    const names = new Set(removalists.map(r => (r.name || '').trim()).filter(Boolean));
    for (const r of rows) {
      if (r.removalist_name) names.add(r.removalist_name.trim());
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [removalists, rows]);

  // Prepare a flat, printable list (sorted by date, then carrier, then customer)
  const printableRows = useMemo(() => {
    return [...filtered]
      .sort((a, b) => {
        const d = ymd(a.delivery_date).localeCompare(ymd(b.delivery_date));
        if (d !== 0) return d;
        // G9: carrier, then the saved stop order, then customer — the printed run sheet
        // lists stops in the order logistics arranged them.
        return compareStops(runOrder)(a, b);
      })
      .map((r) => {
        const charged = r.delivery_charged == null ? null : Number(r.delivery_charged);
        const quoted = r.delivery_quoted == null ? null : Number(r.delivery_quoted);
        const margin = (charged || 0) - (quoted || 0);

        // 👇 split items into lines
        const itemsArray = (r.items_text || '—')
          .split(',')
          .map(s => s.trim())
          .filter(Boolean);

        return {
          id: r.delivery_id,
          name: r.customer_name || '—',
          suburb: r.delivery_suburb || '—',
          state: r.delivery_state || '—',
          items: itemsArray,   // <=== array instead of string
          carrier: r.removalist_name || '—',
          payment: Number(r.outstanding_balance || 0) > 0 ? `Outstanding: ${fmtMoney(r.outstanding_balance)}` : 'Paid',
          date: niceDate(ymd(r.delivery_date)),
          notes: r.notes || '—',
          charged: fmtMoney(charged),
          quoted: fmtMoney(quoted),
          margin: fmtMoney(margin),
          status: r.delivery_status || '—',
        };
      });
  }, [filtered, runOrder]);

  const printableByCarrier = useMemo(() => {
    const map = new Map();
    for (const r of printableRows) {
      const key = (r.carrier || '—').trim() || '—';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    }
    // keep groups alphabetical by carrier name
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [printableRows]);

  return (
    <>
      {/* PRINT STYLES */}
      <style>{`
        @media print {
          body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .no-print { display: none !important; }
          .print-only { display: block !important; }
          @page { margin: 12mm; }

          .print-title { font-size: 18px; margin-bottom: 10px; }
          .print-meta { font-size: 12px; margin-bottom: 8px; }

          .print-table { width: 100%; border-collapse: collapse; font-size: 12px; table-layout: fixed; }
          .print-table th, .print-table td { border: 1px solid #ccc; padding: 6px 8px; vertical-align: top; word-wrap: break-word; }
          .print-table thead th { background: #f3f4f6; }

          /* column widths */
          .col-name   { width: 80px; }
          .col-suburb { width: 80px; }
          .col-state  { width: 50px; }
          .col-items  { width: 320px; } /* expanded */
          .carrier-block { break-inside: avoid; page-break-inside: avoid; margin-bottom: 12px; }
          .carrier-title { font-weight: 600; margin: 6px 0; }
          .carrier-meta { font-size: 11px; color: #374151; margin-bottom: 6px; }
        }
        .print-only { display: none; }
      `}</style>

      {/* ===== SCREEN UI ===== */}
      <div className="no-print min-h-screen bg-gray-50 text-gray-900 flex flex-col">
        <header className="border-b bg-white">
          <div className="py-4 px-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h1 className="text-2xl font-semibold tracking-tight">Delivery Operations</h1>

            <div className="flex flex-wrap gap-3 items-center">
              {/* Search */}
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search deliveries, items, carriers…"
                className="w-52 rounded-lg border px-3 py-2 outline-none focus:ring-2 focus:ring-gray-300"
              />

              {/* Filter by Date */}
              <input
                type="date"
                value={filterDate}
                onChange={(e) => setFilterDate(e.target.value)}
                className="rounded-lg border px-3 py-2"
              />

              {/* Filter by Removalist */}
              <select
                value={filterRemovalist}
                onChange={(e) => setFilterRemovalist(e.target.value)}
                className="rounded-lg border px-3 py-2"
              >
                <option value="">All Carriers</option>
                {removalistOptions.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>

              {/* Print Button */}
              <button
                onClick={handlePrint}
                className="rounded-lg bg-gray-800 text-white px-4 py-2 hover:bg-gray-700"
              >
                Print
              </button>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-12 gap-6 py-6 px-4 flex-1">
          <main className="col-span-12">
            <div className="rounded-xl border bg-white">
              <div className="border-b p-4 grid gap-3 grid-cols-1 items-center">
                <div className="hidden sm:flex justify-center">
                  <h1 className="text-lg font-semibold">Delivery Schedule</h1>
                </div>
                <div />
              </div>

              <div className="space-y-8 p-4">
                {readOnly && <ViewOnlyNotice />}
                {customerCollectRows.length > 0 && (
                  <CustomerCollectBlock rowsCC={customerCollectRows} />
                )}

                {dates.length === 0 && !loading && customerCollectRows.length === 0 && (
                  <div className="text-center text-sm text-gray-600">No “Booked for Delivery” jobs.</div>
                )}

                {dates.map(([dateKey, rowsForDate]) => (
                  <DateBlock key={dateKey} dateKey={dateKey} rowsForDate={rowsForDate} />
                ))}
              </div>
            </div>
          </main>
        </div>

        <DeliveryTabs />
      </div>

      {/* ===== PRINT-ONLY FULL ROWS TABLES (grouped by carrier) ===== */}
      <div className="print-only">
        <div className="print-title">Delivery Schedule</div>
        <div className="print-meta">
          {filterDate ? `Date filter: ${niceDate(filterDate)} · ` : ''}
          {filterRemovalist ? `Carrier: ${filterRemovalist} · ` : ''}
          Total: {printableRows.length}
        </div>

        {printableByCarrier.length === 0 ? (
          <div>No deliveries</div>
        ) : (
          printableByCarrier.map(([carrierName, rows]) => (
            <div key={carrierName} className="carrier-block">
              <div className="carrier-title">Carrier: {carrierName}</div>
              <div className="carrier-meta">Jobs: {rows.length}</div>

              <table className="print-table">
                <thead>
                  <tr>
                    <th className='col-name'>Name</th>
                    <th className='col-suburb'>Suburb</th>
                    <th className='col-state'>State</th>
                    <th className='col-items'>Items</th>
                    <th>Delivery Date</th>
                    {!readOnly && <th>Notes</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id}>
                      <td className='col-name'>{r.name}</td>
                      <td className='col-suburb'>{r.suburb}</td>
                      <td className='col-state'>{r.state}</td>
                      <td className="col-items">
                        {r.items.length === 0 ? '—' : r.items.map((it, idx) => (
                          <div key={idx}>{it}</div>
                        ))}
                      </td>
                      <td>{r.date}</td>
                      {!readOnly && <td style={{ whiteSpace: 'pre-wrap' }}>{r.notes}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        )}
      </div>
    </>
  );
}

// G17 blocked workshop logins here; G24 (owner, 2 Nov 2026) lets them in view-only (see readOnly).
export default DeliverySchedulePage;
