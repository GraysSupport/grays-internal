// P37b (owner-approved spec 10 Dec 2026 §6) — Delivery Quote calculator. Owner, 11 Dec 2026: moved out of
// Delivery Operations to its own item in the home side panel (/delivery-quote); the postcode / suburb
// and product searches are type-ahead dropdowns, like the create-workorder form.
// Sales / office / logistics staff enter a postcode or suburb and the items, and get a GST-inclusive
// delivery price from the approved rate tables. Read-only: nothing is booked, charged or saved, and
// no free delivery or discount is ever applied (those stay a sales decision on the workorder).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import usePlaceSearch, { suburbOptions, isSearchable, useListKeyboard } from '../../hooks/usePlaceSearch';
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
  const [placeOpen, setPlaceOpen] = useState(false);
  const [picked, setPicked] = useState(null); // { postcode, state, zone_name, suburb }
  const [productSearch, setProductSearch] = useState('');
  const [productOpen, setProductOpen] = useState(false);
  const [otherCategory, setOtherCategory] = useState('');
  const [lines, setLines] = useState([]);
  const [installation, setInstallation] = useState(false);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const placeSearch = usePlaceSearch(picked ? '' : place);
  const placeOptions = useMemo(() => suburbOptions(placeSearch.matches, placeSearch.query), [placeSearch]);
  const unknownPostcode = /^\d{4}$/.test(place.trim()) && placeSearch.status === 'ready' && placeSearch.query === place.trim() && !placeSearch.matches.length;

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

  const pickPlace = (o) => {
    setPicked({ postcode: o.postcode, state: o.state, zone_name: o.zone_name, suburb: o.suburb || null });
    setPlace(o.suburb ? `${o.suburb} ${o.state} ${o.postcode}` : o.postcode);
    setPlaceOpen(false); setResult(null); setError('');
  };

  // Same search as the create-workorder form: every word must appear in SKU, name or brand; up to 50.
  const productMatches = useMemo(() => {
    const words = productSearch.toLowerCase().split(/\s+/).filter(Boolean);
    return products.filter((p) => words.every((w) => `${p.sku} ${p.name} ${p.brand || ''}`.toLowerCase().includes(w))).slice(0, 50);
  }, [productSearch, products]);

  const addProduct = (p) => { setLines((l) => [...l, newLine({ sku: p.sku, label: `${p.sku} — ${p.name}` })]); setProductSearch(''); setProductOpen(false); setResult(null); setError(''); };
  const addOther = () => {
    const c = categories.find((x) => x.key === otherCategory);
    if (!c) return;
    setLines((l) => [...l, newLine({ category: c.key, label: `Other item — ${c.label}` })]);
    setOtherCategory('');
    setResult(null);
  };
  // Review I1: one list of place choices (suburbs, plus "unknown postcode") so the keyboard and the
  // mouse pick from the same thing.
  const placeChoices = useMemo(() => (unknownPostcode ? [...placeOptions, { key: 'unknown', postcode: place.trim(), state: null, zone_name: null, unknown: true }] : placeOptions), [placeOptions, unknownPostcode, place]);
  const placeListOpen = placeOpen && !picked && placeChoices.length > 0;
  const placeKeys = useListKeyboard(placeListOpen ? placeChoices.length : 0, (i) => pickPlace(placeChoices[i]), () => setPlaceOpen(false));
  const productKeys = useListKeyboard(productOpen ? productMatches.length : 0, (i) => addProduct(productMatches[i]), () => setProductOpen(false));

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
            <Link to="/dashboard" className="mt-4 inline-block text-sm underline">Back to the dashboard</Link>
          </div>
        </main>
      </div>
    );
  }

  const q = result?.quote;
  return (
    <div className="flex min-h-screen flex-col bg-gray-50 text-gray-900">
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      {/* max-sm:pt-16 clears the fixed Home/Back overlay (same as Products). */}
      <header className="border-b bg-white max-sm:pt-16">
        <div className="px-4 py-4 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Delivery quote calculator</h1>
          <p className="text-sm text-gray-700">Prices are GST inclusive, from Grays&apos; own carrier costs. Nothing here books or charges a delivery.</p>
          {hasAnyRole(getRoles(), ['superadmin']) && (
            <Link to="/delivery-quote/rates" className="mt-1 inline-block text-sm underline">Delivery rates (superadmin)</Link>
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
              <div className="relative">
                <label htmlFor="dq-place" className="sr-only">Postcode or suburb</label>
                <input
                  id="dq-place"
                  role="combobox"
                  aria-expanded={placeListOpen}
                  aria-controls="dq-place-options"
                  aria-autocomplete="list"
                  aria-activedescendant={placeListOpen && placeKeys.active >= 0 ? `dq-place-opt-${placeKeys.active}` : undefined}
                  onKeyDown={placeKeys.onKeyDown}
                  autoComplete="off"
                  value={place}
                  onFocus={() => setPlaceOpen(true)}
                  onBlur={() => setTimeout(() => setPlaceOpen(false), 150)}
                  onChange={(e) => { setPlace(e.target.value); setPicked(null); setResult(null); setPlaceOpen(true); }}
                  placeholder="Start typing a postcode or suburb"
                  className="w-full rounded border p-2"
                />
                {placeListOpen && (
                  <ul id="dq-place-options" role="listbox" aria-label="Matching places" className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded border bg-white shadow">
                    {placeChoices.map((o, i) => (
                      <li key={o.key} id={`dq-place-opt-${i}`} role="option" aria-selected={i === placeKeys.active} className={`cursor-pointer px-3 py-2 text-sm hover:bg-gray-100 ${i === placeKeys.active ? 'bg-gray-100' : ''}`} onMouseDown={() => pickPlace(o)}>
                        {o.unknown ? (
                          <><span className="font-medium">{o.postcode}</span> — not in a delivery zone (quote on request)</>
                        ) : (
                          <>
                            <span className="font-medium">{o.suburb}</span> {o.state} {o.postcode}
                            <span className="ml-2 text-xs text-gray-700">{o.zone_name}{o.mode && o.mode !== 'fixed' ? ` · ${o.mode === 'guide' ? 'guide price' : 'quote on request'}` : ''}</span>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {placeSearch.status === 'unavailable' && <p className="mt-2 text-sm text-gray-700">Place search isn&apos;t available right now.</p>}
              {!picked && !isSearchable(place) && place.trim() && <p className="mt-2 text-sm text-gray-700">Keep typing — 3 or more digits of a postcode, or 3 or more letters of a suburb.</p>}
              {picked && (
                <p className="mt-2 text-sm" data-testid="dq-picked">
                  Delivering to <span className="font-semibold">{picked.suburb ? `${picked.suburb} ` : ''}{picked.postcode}{picked.state ? ` ${picked.state}` : ''}</span>
                  {picked.zone_name ? ` — ${picked.zone_name}` : ' — not in a delivery zone (quote on request)'}
                </p>
              )}
            </section>

            <section className="rounded-xl border bg-white p-4">
              <h2 className="mb-2 font-semibold">2. Items</h2>
              <label htmlFor="dq-product" className="text-sm font-medium">Add a product</label>
              <div className="relative">
                <input
                  id="dq-product"
                  role="combobox"
                  aria-expanded={productOpen}
                  aria-controls="dq-product-options"
                  aria-autocomplete="list"
                  aria-activedescendant={productOpen && productKeys.active >= 0 ? `dq-product-opt-${productKeys.active}` : undefined}
                  onKeyDown={productKeys.onKeyDown}
                  autoComplete="off"
                  value={productSearch}
                  onFocus={() => setProductOpen(true)}
                  onBlur={() => setTimeout(() => setProductOpen(false), 150)}
                  onChange={(e) => { setProductSearch(e.target.value); setProductOpen(true); }}
                  placeholder="Search product by SKU, name or brand…"
                  className="mt-1 w-full rounded border p-2"
                />
                {productOpen && (
                  <ul id="dq-product-options" role="listbox" aria-label="Matching products" className="absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded border bg-white shadow">
                    {productMatches.map((p, i) => (
                      <li key={p.sku} id={`dq-product-opt-${i}`} role="option" aria-selected={i === productKeys.active} className={`cursor-pointer px-2 py-1 text-sm hover:bg-gray-100 ${i === productKeys.active ? 'bg-gray-100' : ''}`} onMouseDown={() => addProduct(p)}>
                        {p.sku} — {p.name} {p.brand ? `(${p.brand})` : ''}
                      </li>
                    ))}
                    {!productMatches.length && <li role="option" aria-disabled="true" aria-selected="false" className="px-2 py-2 text-sm text-gray-700">No matches</li>}
                  </ul>
                )}
              </div>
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
                          <td className="border px-2 py-1">{l.category_label || 'No category — priced as a treadmill'}{l.category_label && l.guessed ? ' (from the name — please check)' : ''}</td>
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
    </div>
  );
}
