// P37b (owner-approved spec 10 Dec 2026 §6) — Delivery Operations → Quote calculator.
// Sales / office / logistics staff enter a postcode or suburb and the items, and get a GST-inclusive
// delivery price from the approved rate tables. Read-only: nothing is booked, charged or saved, and
// no free delivery or discount is ever applied (those stay a sales decision on the workorder).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import DeliveryTabs from '../../components/DeliveryTabs';
import { authHeaders, getRoles, hasAnyRole, DELIVERY_QUOTE_ROLES } from '../../utils/auth';
import { endExpiredSession } from '../../utils/session';
import { currentUserIsWorkshop } from '../../utils/workshopAccess';

const BRAND_RED = '#B50B1D';
const MODE_LABEL = { fixed: 'Fixed price', guide: 'Guide price — logistics to confirm', quote: 'Quote on request' };

export function formatAud(n) {
  const v = Number(n);
  const whole = Math.abs(v - Math.round(v)) < 0.005;
  return `$${v.toLocaleString('en-AU', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
}

let nextId = 1;
const newLine = (extra) => ({ id: nextId++, qty: 1, ...extra });

export default function DeliveryQuotePage() {
  const navigate = useNavigate();
  const allowed = useMemo(() => hasAnyRole(getRoles(), DELIVERY_QUOTE_ROLES) && !currentUserIsWorkshop(), []);
  const [status, setStatus] = useState('loading'); // loading | ready | forbidden | error
  const [error, setError] = useState('');
  const [categories, setCategories] = useState([]);
  const [products, setProducts] = useState([]);
  const [place, setPlace] = useState('');
  const [matches, setMatches] = useState([]);
  const [picked, setPicked] = useState(null); // { postcode, state, zone_name }
  const [productSearch, setProductSearch] = useState('');
  const [otherCategory, setOtherCategory] = useState('');
  const [lines, setLines] = useState([]);
  const [installation, setInstallation] = useState(false);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [searched, setSearched] = useState(false);

  const handleStatus = useCallback((res) => {
    if (res.status === 401) { endExpiredSession(navigate); return true; }
    if (res.status === 403) { setStatus('forbidden'); return true; }
    return false;
  }, [navigate]);

  useEffect(() => {
    if (!allowed) { setStatus('forbidden'); return undefined; }
    let gone = false;
    (async () => {
      try {
        const [cRes, pRes] = await Promise.all([
          fetch('/api/delivery-quote?resource=categories', { headers: authHeaders() }),
          fetch('/api/products', { headers: authHeaders() }),
        ]);
        if (gone || handleStatus(cRes)) return;
        const c = await cRes.json().catch(() => ({}));
        if (!cRes.ok) throw new Error(c?.error || 'Could not load the rate tables');
        const p = pRes.ok ? await pRes.json().catch(() => []) : [];
        if (gone) return;
        setCategories(Array.isArray(c.categories) ? c.categories : []);
        setProducts(Array.isArray(p) ? p.filter((x) => String(x.sku).toUpperCase() !== 'OTHER') : []);
        setStatus('ready');
      } catch (e) {
        if (!gone) { setError(e.message); setStatus('error'); }
      }
    })();
    return () => { gone = true; };
  }, [allowed, handleStatus]);

  const findPlace = async (e) => {
    e?.preventDefault();
    const q = place.trim();
    if (!q) return;
    setError(''); setResult(null); setPicked(null); setMatches([]); setSearched(false);
    try {
      const res = await fetch(`/api/delivery-quote?resource=zones&q=${encodeURIComponent(q)}`, { headers: authHeaders() });
      if (handleStatus(res)) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not search places');
      const list = Array.isArray(data.matches) ? data.matches : [];
      setMatches(list);
      setSearched(true);
      // One match (postcode or suburb) is picked straight away; an unknown postcode is still quotable
      // (quote on request).
      if (list.length === 1) setPicked({ postcode: list[0].postcode, state: list[0].state, zone_name: list[0].zone_name });
      else if (!list.length && /^\d{4}$/.test(q)) setPicked({ postcode: q, state: null, zone_name: null });
    } catch (err) {
      setError(err.message);
    }
  };

  const productMatches = useMemo(() => {
    const words = productSearch.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return products.filter((p) => words.every((w) => `${p.sku} ${p.name} ${p.brand || ''}`.toLowerCase().includes(w))).slice(0, 8);
  }, [productSearch, products]);

  const addProduct = (p) => { setLines((l) => [...l, newLine({ sku: p.sku, label: `${p.sku} — ${p.name}` })]); setProductSearch(''); setResult(null); setError(''); };
  const addOther = () => {
    const c = categories.find((x) => x.key === otherCategory);
    if (!c) return;
    setLines((l) => [...l, newLine({ category: c.key, label: `Other item — ${c.label}` })]);
    setOtherCategory('');
    setResult(null);
  };
  const setQty = (id, qty) => { setLines((l) => l.map((x) => (x.id === id ? { ...x, qty } : x))); setResult(null); setError(''); };
  const remove = (id) => { setLines((l) => l.filter((x) => x.id !== id)); setResult(null); setError(''); };
  const qtyOk = (v) => /^\d+$/.test(String(v)) && Number(v) >= 1 && Number(v) <= 200;
  const linesOk = lines.length > 0 && lines.every((l) => qtyOk(l.qty));

  const getQuote = async () => {
    if (!picked || !linesOk) return;
    setBusy(true); setError(''); setCopied(false);
    try {
      const res = await fetch('/api/delivery-quote?resource=quote', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ postcode: picked.postcode, state: picked.state, installation,
          items: lines.map((l) => ({ sku: l.sku, category: l.category, qty: Number(l.qty) || 0, label: l.sku ? undefined : l.label })) }),
      });
      if (handleStatus(res)) return;
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'Could not price this delivery');
      setResult(data);
    } catch (e) {
      setError(e.message);
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  const copyText = async () => {
    try { await navigator.clipboard.writeText(result.text); setCopied(true); } catch { setCopied(false); setError('Copy failed — select the text and copy it by hand.'); }
  };

  if (status === 'forbidden') {
    return (
      <div className="flex min-h-screen flex-col bg-gray-50 text-gray-900">
        <main className="flex-1 p-6">
          <div className="mx-auto max-w-lg rounded-xl border bg-white p-6">
            <h1 className="text-xl font-semibold">Delivery quote calculator</h1>
            <p className="mt-2 text-gray-700">The quote calculator is for office, sales and logistics logins.</p>
            <Link to="/delivery_operations" className="mt-4 inline-block text-sm underline">Back to Delivery Operations</Link>
          </div>
        </main>
        <DeliveryTabs />
      </div>
    );
  }

  const q = result?.quote;
  return (
    <div className="flex min-h-screen flex-col bg-gray-50 text-gray-900">
      <header className="border-b bg-white">
        <div className="px-4 py-4">
          <h1 className="text-2xl font-semibold tracking-tight">Delivery quote calculator</h1>
          <p className="text-sm text-gray-700">Prices are GST inclusive, from Grays&apos; own carrier costs. Nothing here books or charges a delivery.</p>
          {hasAnyRole(getRoles(), ['superadmin']) && (
            <Link to="/delivery_operations/quote-rates" className="mt-1 inline-block text-sm underline">Delivery rates (superadmin)</Link>
          )}
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 space-y-4 p-4">
        {status === 'loading' && <p className="text-gray-700">Loading rates…</p>}
        {status === 'error' && <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-red-800">{error}</p>}
        {status === 'ready' && (
          <>
            <section className="rounded-xl border bg-white p-4">
              <h2 className="mb-2 font-semibold">1. Where to</h2>
              <form onSubmit={findPlace} className="flex flex-wrap gap-2">
                <label htmlFor="dq-place" className="sr-only">Postcode or suburb</label>
                <input id="dq-place" value={place} onChange={(e) => { setPlace(e.target.value); setPicked(null); setResult(null); setMatches([]); setSearched(false); }} placeholder="Postcode or suburb" className="min-w-0 flex-1 rounded border p-2" />
                <button type="submit" className="rounded border px-4 py-2 text-sm font-medium hover:bg-gray-50">Find</button>
              </form>
              {matches.length > 0 && !picked && (
                <ul aria-label="Matching places" className="mt-2 max-h-48 divide-y overflow-y-auto rounded border">
                  {matches.map((m) => (
                    <li key={`${m.postcode}-${m.state}`}>
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-gray-50" onClick={() => { setPicked({ postcode: m.postcode, state: m.state, zone_name: m.zone_name }); setResult(null); }}>
                        <span className="font-medium">{m.postcode} {m.state}</span> — {m.zone_name}
                        <span className="block truncate text-xs text-gray-700">{m.localities}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {searched && matches.length === 0 && picked === null && <p className="mt-2 text-sm text-gray-700">Search by a 4-digit postcode or at least 3 letters of a suburb.</p>}
              {picked && (
                <p className="mt-2 text-sm" data-testid="dq-picked">
                  Delivering to <span className="font-semibold">{picked.postcode}{picked.state ? ` ${picked.state}` : ''}</span>
                  {picked.zone_name ? ` — ${picked.zone_name}` : ' — not in a delivery zone (quote on request)'}
                </p>
              )}
            </section>

            <section className="rounded-xl border bg-white p-4">
              <h2 className="mb-2 font-semibold">2. Items</h2>
              <label htmlFor="dq-product" className="text-sm font-medium">Add a product</label>
              <input id="dq-product" value={productSearch} onChange={(e) => setProductSearch(e.target.value)} placeholder="Search by SKU or name" className="mt-1 w-full rounded border p-2" />
              {productMatches.length > 0 && (
                <ul aria-label="Matching products" className="mt-1 divide-y rounded border">
                  {productMatches.map((p) => (
                    <li key={p.sku}><button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-gray-50" onClick={() => addProduct(p)}>{p.sku} — {p.name}</button></li>
                  ))}
                </ul>
              )}
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1">
                  <label htmlFor="dq-other" className="text-sm font-medium">…or an other item by size</label>
                  <select id="dq-other" value={otherCategory} onChange={(e) => setOtherCategory(e.target.value)} className="mt-1 w-full rounded border p-2">
                    <option value="">Pick a category</option>
                    {categories.map((c) => <option key={c.key} value={c.key}>{c.label} (×{Number(c.factor ?? 0).toFixed(2)})</option>)}
                  </select>
                </div>
                <button type="button" onClick={addOther} disabled={!otherCategory} className="rounded border px-4 py-2 text-sm font-medium hover:bg-gray-50 disabled:opacity-50">Add item</button>
              </div>
              {lines.length > 0 && (
                <ul aria-label="Items to deliver" className="mt-3 divide-y rounded border">
                  {lines.map((l) => (
                    <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                      <span className="min-w-0 flex-1">{l.label}</span>
                      <label className="flex items-center gap-1">Qty
                        <input type="number" min="1" max="200" value={l.qty} onChange={(e) => setQty(l.id, e.target.value)} aria-label={`Quantity for ${l.label}`} className="w-16 rounded border p-1" />
                      </label>
                      {!qtyOk(l.qty) && <span className="text-xs text-red-800">1–200</span>}
                      <button type="button" onClick={() => remove(l.id)} className="text-sm underline" aria-label={`Remove ${l.label}`}>Remove</button>
                    </li>
                  ))}
                </ul>
              )}
              <label className="mt-3 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={installation} onChange={(e) => { setInstallation(e.target.checked); setResult(null); }} />
                Installation needed
              </label>
            </section>

            <div>
              <button type="button" onClick={getQuote} disabled={!picked || !linesOk || busy}
                className="rounded-lg px-5 py-2 font-medium text-white disabled:opacity-50" style={{ backgroundColor: BRAND_RED }}>
                {busy ? 'Pricing…' : 'Get quote'}
              </button>
            </div>
            {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-red-800">{error}</p>}

            {q && (
              <section aria-label="Quote" className="rounded-xl border bg-white p-4">
                <p className="text-sm text-gray-700">{result.zone ? result.zone.name : 'Not in a delivery zone'} · {MODE_LABEL[q.mode] || q.mode}</p>
                <p className="mt-1 text-3xl font-bold" data-testid="dq-total">
                  {q.total !== null ? formatAud(q.total) : 'Quote on request'}
                  {q.total !== null && <span className="ml-2 text-base font-normal text-gray-700">GST inclusive</span>}
                </p>
                {q.guide !== null && q.guide !== undefined && <p className="text-sm text-gray-700">Guide {formatAud(q.guide)} — logistics to confirm</p>}
                {q.message && <p className="mt-2 rounded bg-amber-50 p-2 text-sm text-amber-900">{q.message}</p>}
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full border text-sm">
                    <thead className="bg-gray-100"><tr><th className="border px-2 py-1 text-left">Item</th><th className="border px-2 py-1 text-left">Size category</th><th className="border px-2 py-1">Factor</th><th className="border px-2 py-1">Share</th></tr></thead>
                    <tbody>
                      {q.lines.map((l, i) => (
                        <tr key={i}>
                          <td className="border px-2 py-1">{l.label}</td>
                          <td className="border px-2 py-1">{l.category_label || 'No category — priced as a treadmill'}</td>
                          <td className="border px-2 py-1 text-center">×{Number(l.factor).toFixed(2)}</td>
                          <td className="border px-2 py-1 text-center">{Math.round(l.share * 100)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-3 rounded border bg-gray-50 p-2 text-sm" data-testid="dq-text">{result.text}</p>
                <button type="button" onClick={copyText} className="mt-2 rounded border px-4 py-2 text-sm font-medium hover:bg-gray-50">
                  {copied ? 'Copied' : 'Copy quote text'}
                </button>
                <p className="mt-2 text-xs text-gray-700">Rates {result.version?.label}. Free delivery and discounts are a sales decision on the workorder, never applied here.</p>
              </section>
            )}
          </>
        )}
      </main>
      <DeliveryTabs />
    </div>
  );
}
