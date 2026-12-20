import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { authHeaders } from '../utils/auth';
import { endExpiredSession } from '../utils/session';
import { melbourneTime } from '../utils/websiteStockColumn';
import { parseCsv, readXlsx, listXlsxSheets, decodeTextFile, detectColumns, headerRowIndex, tableToRows } from '../utils/supplierFile'; // P36, P46

// P35 (owner approved 14 Dec 2026) — the "Brand New" tab on Products. Brand New products stay in the
// normal product list (condition = New); this tab shows OUR warehouse stock next to what the SUPPLIER
// has (supplier_products, migration 0025) — the two are never added together. Staff type in each
// product's supplier code (P36 imports match on it). Lead time is always "… from first payment".
// Read + save via /api/brand-new (one segment); never touches the website.

/** Tab filter: free-text search, one supplier, and "no supplier code yet". */
export function matchesBrandNewFilter(p, { search = '', supplier = '', missingCode = false } = {}) {
  const words = String(search).toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${p.sku} ${p.name} ${p.brand} ${p.supplier || ''} ${p.supplier_code || ''}`.toLowerCase();
  if (!words.every((w) => text.includes(w))) return false;
  if (supplier && p.supplier !== supplier) return false;
  if (missingCode && p.supplier_code) return false;
  return true;
}

const dash = <span className="text-gray-700">—</span>;
const EMPTY = { supplier: '', supplier_code: '', supplier_stock: '', lead_time_text: '' };

// P36 (owner approved 14 Dec 2026): import a supplier's stock file. Read in the browser (CSV or .xlsx —
// utils/supplierFile), columns found by heading (changeable), Preview (writes nothing) → Apply (exactly
// the previewed changes; refused if stock changed since). Only supplier stock changes — never our
// warehouse stock, never the website. PDFs: send to Claude in a session to make this spreadsheet.
// P46: every file is read as bytes (CSV text is decoded by decodeTextFile: UTF-16 / UTF-8 / Windows-1252).
function readFileAs(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Could not read that file'));
    r.readAsArrayBuffer(file);
  });
}

function SupplierImportPanel({ suppliers, onApplied, onClose }) {
  const navigate = useNavigate();
  // Review I3: no default — the person must choose which supplier the file is from.
  const [supplier, setSupplier] = useState('');
  const [file, setFile] = useState(null); // { name, table, header, buffer?, sheets?, sheet? }
  const [cols, setCols] = useState({ code: -1, stock: -1 });
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const rows = useMemo(() => (file && cols.code >= 0 && cols.stock >= 0 ? tableToRows(file.table, file.header, cols.code, cols.stock) : []), [file, cols]);
  const headers = file ? (file.table[file.header] || []) : [];

  const pick = async (f) => {
    setError(''); setPlan(null); setDone(''); setFile(null);
    if (!f) return;
    try {
      const isXlsx = /\.xlsx$/i.test(f.name);
      if (!isXlsx && !/\.(csv|txt|tsv)$/i.test(f.name)) throw new Error('Choose an Excel .xlsx or a CSV file (for a PDF, send it to Claude to turn into a spreadsheet)');
      const buffer = await readFileAs(f);
      if (isXlsx) {
        // P46: a workbook with several sheets — list them in workbook order (hidden ones marked) and read the first visible one.
        const sheets = await listXlsxSheets(buffer);
        const visible = sheets.filter((x) => !x.hidden);
        const sheet = (visible[0] || sheets[0])?.name || '';
        await showTable({ name: f.name, buffer, sheets, sheet }, await readXlsx(buffer, sheet ? { sheet } : undefined));
      } else {
        // P46: UTF-8, else Windows-1252 (Excel's "CSV"), so accents aren't garbled.
        await showTable({ name: f.name }, parseCsv(decodeTextFile(buffer)));
      }
    } catch (e) {
      setError(e.message || 'Could not read that file');
    }
  };
  const showTable = async (meta, table) => {
    const header = headerRowIndex(table);
    setFile({ ...meta, table, header });
    setCols(detectColumns(table[header] || []));
  };
  // P46: read another sheet of the same workbook.
  const pickSheet = async (name) => {
    if (!file?.buffer) return;
    setError(''); setPlan(null); setDone('');
    try { await showTable({ ...file, sheet: name }, await readXlsx(file.buffer, { sheet: name })); }
    catch (e) { setError(e.message || 'Could not read that sheet'); }
  };
  const post = async (resource, body) => {
    const res = await fetch(`/api/brand-new?resource=${resource}`, { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
    if (res.status === 401) { endExpiredSession(navigate); return null; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
  };
  const preview = async () => {
    setBusy(true); setError(''); setDone('');
    try { const data = await post('import-preview', { supplier, rows }); if (data) setPlan(data); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    setBusy(true); setError('');
    try {
      const data = await post('import-apply', { supplier: plan.supplier, rows, file_name: file.name, expected: plan.changes.map((c) => ({ sku: c.sku, old: c.old, new: c.new })) });
      if (data) {
        // P46: re-stated figures are stamped "confirmed" (Supplier stock updated = now), not left looking old.
        const parts = [`Applied ${data.applied} change${data.applied === 1 ? '' : 's'} to ${plan.supplier} supplier stock`];
        if (data.confirmed > 0) parts.push(`${data.confirmed} unchanged figure${data.confirmed === 1 ? '' : 's'} confirmed (date updated)`);
        setDone(`${parts.join('; ')}.`);
        setPlan(null);
        await onApplied();
      }
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  const setCol = (k, v) => { setCols((c) => ({ ...c, [k]: Number(v) })); setPlan(null); };
  const n = plan?.changes.length || 0;

  return (
    <section aria-label="Import supplier stock" className="mb-4 rounded border border-gray-300 bg-gray-50 p-3 text-sm">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="font-semibold">Import supplier stock</h3>
        <button type="button" onClick={onClose} className="rounded border px-3 py-1 hover:bg-gray-100">Close</button>
      </div>
      <p className="mb-2 text-gray-700">Only supplier stock changes — our warehouse stock and the website are not changed. Rows match on each product&apos;s supplier code. Nothing is saved until you press Apply. Got a PDF? Send it to Claude to turn into a spreadsheet first.</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="flex flex-col">Supplier this file is from
          <input aria-label="Supplier this file is from" placeholder="Choose the supplier" list="brand-new-import-suppliers" className="rounded border p-2" value={supplier} onChange={(e) => { setSupplier(e.target.value); setPlan(null); }} />
          <datalist id="brand-new-import-suppliers">{['MasterKraft', ...suppliers].filter((v, i, a) => a.indexOf(v) === i).map((x) => <option key={x} value={x} />)}</datalist>
        </label>
        <label className="flex flex-col">Stock file (Excel .xlsx or CSV)
          <input aria-label="Stock file" type="file" accept=".xlsx,.csv,.txt,.tsv,text/csv" className="rounded border bg-white p-1" disabled={busy}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pick(f); }} />
        </label>
      </div>
      {file?.sheets?.length > 1 && (
        <label className="mt-2 flex flex-col sm:w-1/3">Sheet
          <select aria-label="Sheet" className="rounded border p-2" value={file.sheet} onChange={(e) => pickSheet(e.target.value)} disabled={busy}>
            {file.sheets.map((x) => <option key={x.name} value={x.name}>{x.name}{x.hidden ? ' (hidden)' : ''}</option>)}
          </select>
        </label>
      )}
      {file && (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <label className="flex flex-col">Supplier code column
            <select aria-label="Supplier code column" className="rounded border p-2" value={String(cols.code)} onChange={(e) => setCol('code', e.target.value)}>
              <option value="-1">Choose…</option>
              {headers.map((h, i) => <option key={i} value={String(i)}>{h || `Column ${i + 1}`}</option>)}
            </select>
          </label>
          <label className="flex flex-col">Stock column
            <select aria-label="Stock column" className="rounded border p-2" value={String(cols.stock)} onChange={(e) => setCol('stock', e.target.value)}>
              <option value="-1">Choose…</option>
              {headers.map((h, i) => <option key={i} value={String(i)}>{h || `Column ${i + 1}`}</option>)}
            </select>
          </label>
          <div className="flex items-end gap-2">
            <span className="text-gray-700">{rows.length} rows read from {file.name}</span>
          </div>
        </div>
      )}
      {file && (
        <button type="button" disabled={busy || !rows.length || !supplier.trim()} onClick={preview} className="mt-2 rounded border border-[#B50B1D] px-4 py-2 font-semibold text-[#B50B1D] hover:bg-red-50 disabled:opacity-60">
          {busy && !plan ? 'Checking…' : 'Preview changes'}
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
      {done && <p role="status" className="mt-2 font-medium text-green-800">{done}</p>}
      {plan && (
        <div className="mt-3">
          <p className="mb-1">
            <strong>{n} change{n === 1 ? '' : 's'}</strong> · {plan.unchanged} unchanged · {plan.unknown.length} unknown code{plan.unknown.length === 1 ? '' : 's'}
            {plan.invalid.length > 0 && ` · ${plan.invalid.length} with a stock figure that isn't a whole number`}
            {plan.duplicates.length > 0 && ` · ${plan.duplicates.length} code${plan.duplicates.length === 1 ? '' : 's'} listed twice (skipped)`}
            {plan.blankStock?.length > 0 && ` · ${plan.blankStock.length} with no stock figure (skipped)`}
            {plan.ambiguous?.length > 0 && ` · ${plan.ambiguous.length} code${plan.ambiguous.length === 1 ? '' : 's'} used on two products (skipped)`}
          </p>
          {plan.notInFile > 0 && <p className="mb-1 text-gray-700">{plan.notInFile} {plan.supplier} products not in the file are left as they are.</p>}
          {n > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full border text-sm">
                <thead className="bg-gray-100"><tr><th className="border px-2 py-1">Supplier code</th><th className="border px-2 py-1">SKU</th><th className="border px-2 py-1">Name</th><th className="border px-2 py-1">Supplier stock now</th><th className="border px-2 py-1">New</th></tr></thead>
                <tbody>
                  {plan.changes.map((c) => (
                    <tr key={c.sku}><td className="border px-2 py-1">{c.code}</td><td className="border px-2 py-1">{c.sku}</td><td className="border px-2 py-1">{c.name}</td><td className="border px-2 py-1 text-center">{c.old ?? '—'}</td><td className="border px-2 py-1 text-center font-semibold">{c.new}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {plan.unknown.length > 0 && (
            <p className="mt-1 text-amber-800">Codes not found for {plan.supplier} (type them on the products first): {plan.unknown.map((u) => <span key={`${u.code}-${u.line}`} className="mr-2 inline-block">{u.code} <span className="text-gray-700">(row {u.line})</span></span>)}</p>
          )}
          {plan.invalid.length > 0 && (
            <p className="mt-1 text-amber-800">Not a whole number: {plan.invalid.map((u) => `${u.code} = "${u.value}" (row ${u.line})`).join('; ')}</p>
          )}
          {plan.ambiguous?.length > 0 && (
            <p className="mt-1 text-amber-800">Same code on more than one product (fix the codes first): {plan.ambiguous.map((a) => `${a.code} → ${a.skus.join(', ')}`).join('; ')}</p>
          )}
          {plan.duplicates.length > 0 && (
            <p className="mt-1 text-amber-800">Listed twice: {plan.duplicates.map((d) => `${d.code} (rows ${d.lines.join(', ')})`).join('; ')}</p>
          )}
          {(n > 0 || plan.unchanged > 0) && (
            <button type="button" disabled={busy} onClick={apply} className="mt-2 rounded bg-[#B50B1D] px-4 py-2 font-semibold text-white hover:bg-[#8f0917] disabled:opacity-60">
              {busy ? 'Applying…' : n > 0
                ? `Apply ${n} change${n === 1 ? '' : 's'} to ${plan.supplier}`
                : `Confirm ${plan.unchanged} unchanged figure${plan.unchanged === 1 ? '' : 's'} for ${plan.supplier}`}
            </button>
          )}
          {plan.unchanged > 0 && <p className="mt-1 text-gray-700">Unchanged figures are stamped as confirmed today (Supplier stock updated) when you apply.</p>}
        </div>
      )}
    </section>
  );
}

// P49 (owner approved 16 Dec 2026): has the open edit form changed from what was loaded into it?
const formValue = (v) => String(v ?? '').trim();
export function isSupplierFormDirty(base, form) {
  if (!base || !form) return false;
  return ['supplier', 'supplier_code', 'supplier_stock', 'lead_time_text'].some((k) => formValue(base[k]) !== formValue(form[k]));
}

export default function BrandNewTab() {
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [filter, setFilter] = useState({ search: '', supplier: '', missingCode: false });
  const [editing, setEditing] = useState(null); // sku
  const [form, setForm] = useState(EMPTY);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false); // P36
  // P49: the form as it was opened (to spot unsaved edits), the "Saved" line, and a failed refresh.
  const [editBase, setEditBase] = useState(null);
  const [saved, setSaved] = useState(null); // { text, at } — `at` restarts the timer for a repeat save (review m3)
  const loadSeq = useRef(0); // review m6: only the newest list request may update the screen
  // Review m2: after an edit closes, keyboard focus goes back to that row's Edit button.
  const focusEditButton = (sku) => setTimeout(() => {
    document.querySelector(`[data-edit-sku="${CSS.escape ? CSS.escape(sku) : sku}"]`)?.focus();
  }, 0);
  const [refreshError, setRefreshError] = useState('');
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const res = await fetch('/api/brand-new', { headers: authHeaders() });
      if (res.status === 401) { endExpiredSession(navigate); return; }
      const data = await res.json().catch(() => ({}));
      if (seq !== loadSeq.current) return; // an older request answered late
      if (!res.ok) throw new Error(data.error || 'Could not load Brand New stock');
      setState({ loading: false, error: null, data });
      setRefreshError('');
    } catch (err) {
      if (seq !== loadSeq.current) return;
      const msg = err.message || 'Could not load Brand New stock';
      // P49: a failed REFRESH keeps the list on screen (with Retry); only a failed first load replaces it.
      setState((s) => (s.data ? { ...s, loading: false } : { loading: false, error: msg, data: null }));
      setRefreshError(msg);
    }
  }, [navigate]);
  useEffect(() => { load(); }, [load]);
  const retry = async () => {
    setRetrying(true);
    try { await load(); } finally { setRetrying(false); }
  };
  useEffect(() => {
    if (!saved) return undefined;
    const t = setTimeout(() => setSaved(null), 5000);
    return () => clearTimeout(t);
  }, [saved]);

  const products = useMemo(() => state.data?.products || [], [state.data]);
  const suppliers = useMemo(() => [...new Set(products.map((p) => p.supplier).filter(Boolean))].sort(), [products]);
  const shown = products.filter((p) => matchesBrandNewFilter(p, filter));
  const missing = products.filter((p) => !p.supplier_code).length;
  const ready = state.data?.ready === true;
  const canEdit = ready && state.data?.can_change;

  const startEdit = (p) => {
    // P49: opening another row would throw away unsaved edits — ask first.
    if (editing && editing !== p.sku && isSupplierFormDirty(editBase, form)
      && !window.confirm(`You have unsaved changes for ${editing}. Discard them and edit ${p.sku}?`)) return;
    const next = { supplier: p.supplier || '', supplier_code: p.supplier_code || '', supplier_stock: p.supplier_stock ?? '', lead_time_text: p.lead_time_text || '' };
    setSaved(null); // review m4: an old "Saved" line never sits next to a new edit
    setEditing(p.sku);
    setSaveError('');
    setForm(next);
    setEditBase(next);
  };
  const cancelEdit = () => {
    const sku = editing;
    setEditing(null); setSaveError(''); setEditBase(null);
    if (sku) focusEditButton(sku);
  };
  // Review m1: Escape cancels, but asks first when there are unsaved changes (and ignores IME composition).
  const onFormKeyDown = (e) => {
    if (e.key !== 'Escape' || e.nativeEvent?.isComposing) return;
    e.preventDefault();
    if (isSupplierFormDirty(editBase, form) && !window.confirm(`Discard your unsaved changes for ${editing}?`)) return;
    cancelEdit();
  };
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setSaveError('');
    setSaved(null);
    const savingSku = editing;
    try {
      const res = await fetch(`/api/brand-new?sku=${encodeURIComponent(editing)}`, {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ supplier: form.supplier, supplier_code: form.supplier_code, supplier_stock: String(form.supplier_stock), lead_time_text: form.lead_time_text }),
      });
      if (res.status === 401) { endExpiredSession(navigate); return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save');
      // Review m5: only close the form if it is still the one that was saved.
      setEditing((cur) => (cur === savingSku ? null : cur));
      setEditBase(null); // Edit is disabled while a save runs, so the open form is this one
      setSaved({ text: `Saved — supplier details for ${savingSku}`, at: Date.now() }); // P49
      focusEditButton(savingSku);
      await load();
    } catch (err) {
      setSaveError(err.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  if (state.loading) return <p className="text-sm text-gray-700">Loading Brand New stock…</p>;
  if (state.error) {
    return (
      <div className="text-sm">
        <p role="alert" className="text-red-700">{state.error}</p>
        {/* P49: try again without reloading the whole page. */}
        <button type="button" onClick={retry} disabled={retrying} className="mt-2 rounded bg-[#B50B1D] px-4 py-2 font-semibold text-white hover:bg-[#8f0917] disabled:opacity-60">
          {retrying ? 'Trying again…' : 'Retry'}
        </button>
      </div>
    );
  }

  return (
    <div>
      <p className="mb-3 text-sm text-gray-700">
        Brand New products (condition <strong>New</strong>). <strong>In our warehouse</strong> is our own stock;{' '}
        <strong>Available from supplier</strong> is what the supplier has — the two are kept separate. Lead times are from first payment.
      </p>
      {!ready && (
        <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-900">
          Supplier stock needs database update 0025, which has not been applied here yet — the list is shown without supplier details.
        </p>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
        <input
          type="text"
          aria-label="Search Brand New products"
          placeholder="Search by SKU, name, brand or supplier code"
          className="w-full rounded border p-2 sm:w-80"
          value={filter.search}
          onChange={(e) => setFilter((f) => ({ ...f, search: e.target.value }))}
        />
        {suppliers.length > 0 && (
          <select aria-label="Supplier filter" className="rounded border p-2" value={filter.supplier} onChange={(e) => setFilter((f) => ({ ...f, supplier: e.target.value }))}>
            <option value="">All suppliers</option>
            {suppliers.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        )}
        {ready && (
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={filter.missingCode} onChange={(e) => setFilter((f) => ({ ...f, missingCode: e.target.checked }))} />
            No supplier code yet
          </label>
        )}
        {ready && missing > 0 && <span className="text-amber-800">{missing === 1 ? '1 product has' : `${missing} products have`} no supplier code yet</span>}
      </div>

      {/* P49: confirmation after a save, and a refresh that failed (the list stays as it was). */}
      <p role="status" className={saved ? 'mb-3 rounded bg-green-50 p-2 text-sm text-green-800' : 'sr-only'}>{saved?.text || ''}</p>
      {refreshError && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded bg-amber-50 p-2 text-sm text-amber-900">
          <span>Could not refresh the list ({refreshError}) — what you see may be out of date.</span>
          <button type="button" onClick={retry} disabled={retrying} className="rounded border border-[#B50B1D] bg-white px-3 py-1 text-[#B50B1D] hover:bg-red-50 disabled:opacity-60">
            {retrying ? 'Trying again…' : 'Retry'}
          </button>
        </div>
      )}
      {canEdit && !importing && (
        <button type="button" onClick={() => setImporting(true)} className="mb-3 rounded bg-[#B50B1D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#8f0917]">Import supplier stock</button>
      )}
      {canEdit && importing && <SupplierImportPanel suppliers={suppliers} onApplied={load} onClose={() => setImporting(false)} />}

      <div className="overflow-x-auto">
        <table className="w-full border text-sm">
          <thead className="bg-gray-100">
            <tr>
              <th className="border px-3 py-2">SKU</th>
              <th className="border px-3 py-2">Name</th>
              <th className="border px-3 py-2">Brand</th>
              <th className="border px-3 py-2">In our warehouse</th>
              <th className="border px-3 py-2">Supplier</th>
              <th className="border px-3 py-2">Supplier code</th>
              <th className="border px-3 py-2">Available from supplier</th>
              <th className="border px-3 py-2">Supplier stock updated</th>
              <th className="border px-3 py-2">Lead time</th>
              {canEdit && <th className="border px-3 py-2">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => (
              editing === p.sku ? (
                <tr key={p.sku} className="bg-gray-50">
                  <td className="border px-3 py-2 align-top">{p.sku}</td>
                  <td colSpan={canEdit ? 9 : 8} className="border px-3 py-2">
                    <form onSubmit={save} onKeyDown={onFormKeyDown} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label={`Supplier details for ${p.sku}`}>
                      <div className="sm:col-span-2 lg:col-span-4 font-medium">{p.name} — in our warehouse: {p.stock}</div>
                      <label className="flex flex-col text-sm">Supplier
                        <input aria-label="Supplier" list="brand-new-suppliers" className="rounded border p-2" value={form.supplier} onChange={(e) => setForm((f) => ({ ...f, supplier: e.target.value }))} required maxLength={80} />
                      </label>
                      <datalist id="brand-new-suppliers">{['MasterKraft', ...suppliers].filter((v, i, a) => a.indexOf(v) === i).map((s) => <option key={s} value={s} />)}</datalist>
                      <label className="flex flex-col text-sm">Supplier code
                        <input aria-label="Supplier code" className="rounded border p-2" value={form.supplier_code} onChange={(e) => setForm((f) => ({ ...f, supplier_code: e.target.value }))} maxLength={80} />
                      </label>
                      <label className="flex flex-col text-sm">Available from supplier
                        <input aria-label="Available from supplier" type="number" min="0" step="1" inputMode="numeric" className="rounded border p-2" value={form.supplier_stock} onChange={(e) => setForm((f) => ({ ...f, supplier_stock: e.target.value }))} />
                      </label>
                      <label className="flex flex-col text-sm">Lead time (preparation, e.g. 1–2 weeks)
                        <span className="flex items-center gap-1">
                          <input aria-label="Lead time" aria-describedby="brand-new-lead-hint" className="w-full rounded border p-2" value={form.lead_time_text} onChange={(e) => setForm((f) => ({ ...f, lead_time_text: e.target.value }))} maxLength={80} />
                          <span id="brand-new-lead-hint" className="whitespace-nowrap text-gray-700">from first payment</span>
                        </span>
                      </label>
                      {saveError && <p role="alert" className="sm:col-span-2 lg:col-span-4 text-sm text-red-700">{saveError}</p>}
                      <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
                        <button type="submit" disabled={saving} className="rounded bg-[#B50B1D] px-4 py-2 font-semibold text-white hover:bg-[#8f0917] disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
                        <button type="button" onClick={cancelEdit} className="rounded border px-4 py-2 hover:bg-gray-100">Cancel</button>
                      </div>
                    </form>
                  </td>
                </tr>
              ) : (
                <tr key={p.sku}>
                  <td className="border px-3 py-2">{p.sku}</td>
                  <td className="border px-3 py-2">{p.name}</td>
                  <td className="border px-3 py-2">{p.brand || dash}</td>
                  <td className="border px-3 py-2 text-center">{p.stock ?? 0}</td>
                  <td className="border px-3 py-2">{p.supplier || dash}</td>
                  <td className="border px-3 py-2">{p.supplier_code || dash}</td>
                  <td className="border px-3 py-2 text-center">{p.supplier_stock ?? dash}</td>
                  <td className="border px-3 py-2">{p.last_supplier_update ? melbourneTime(p.last_supplier_update) : dash}</td>
                  <td className="border px-3 py-2">{p.lead_time || dash}</td>
                  {canEdit && (
                    <td className="border px-3 py-2 text-center">
                      <button type="button" data-edit-sku={p.sku} disabled={saving} onClick={() => startEdit(p)} className="text-[#B50B1D] underline disabled:opacity-50" aria-label={`Edit supplier details for ${p.sku}`}>Edit</button>
                    </td>
                  )}
                </tr>
              )
            ))}
            {!shown.length && (
              <tr><td colSpan={canEdit ? 10 : 9} className="border px-3 py-4 text-center text-gray-700">No Brand New products match.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
