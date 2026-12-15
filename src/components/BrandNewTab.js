import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { authHeaders } from '../utils/auth';
import { endExpiredSession } from '../utils/session';
import { melbourneTime } from '../utils/websiteStockColumn';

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

export default function BrandNewTab() {
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [filter, setFilter] = useState({ search: '', supplier: '', missingCode: false });
  const [editing, setEditing] = useState(null); // sku
  const [form, setForm] = useState(EMPTY);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/brand-new', { headers: authHeaders() });
      if (res.status === 401) { endExpiredSession(navigate); return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load Brand New stock');
      setState({ loading: false, error: null, data });
    } catch (err) {
      setState({ loading: false, error: err.message || 'Could not load Brand New stock', data: null });
    }
  }, [navigate]);
  useEffect(() => { load(); }, [load]);

  const products = useMemo(() => state.data?.products || [], [state.data]);
  const suppliers = useMemo(() => [...new Set(products.map((p) => p.supplier).filter(Boolean))].sort(), [products]);
  const shown = products.filter((p) => matchesBrandNewFilter(p, filter));
  const missing = products.filter((p) => !p.supplier_code).length;
  const ready = state.data?.ready === true;
  const canEdit = ready && state.data?.can_change;

  const startEdit = (p) => {
    setEditing(p.sku);
    setSaveError('');
    setForm({ supplier: p.supplier || '', supplier_code: p.supplier_code || '', supplier_stock: p.supplier_stock ?? '', lead_time_text: p.lead_time_text || '' });
  };
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setSaveError('');
    try {
      const res = await fetch(`/api/brand-new?sku=${encodeURIComponent(editing)}`, {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ supplier: form.supplier, supplier_code: form.supplier_code, supplier_stock: String(form.supplier_stock), lead_time_text: form.lead_time_text }),
      });
      if (res.status === 401) { endExpiredSession(navigate); return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save');
      setEditing(null);
      await load();
    } catch (err) {
      setSaveError(err.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  if (state.loading) return <p className="text-sm text-gray-700">Loading Brand New stock…</p>;
  if (state.error) return <p role="alert" className="text-sm text-red-700">{state.error}</p>;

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
                    <form onSubmit={save} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label={`Supplier details for ${p.sku}`}>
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
                        <button type="button" onClick={() => setEditing(null)} className="rounded border px-4 py-2 hover:bg-gray-100">Cancel</button>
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
                      <button type="button" onClick={() => startEdit(p)} className="text-[#B50B1D] underline" aria-label={`Edit supplier details for ${p.sku}`}>Edit</button>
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
