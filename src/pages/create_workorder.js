import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import BackButton from '../components/backbutton';
import HomeButton from '../components/homebutton';
import CreateCustomerModal from '../components/CreateCustomerModal';
import { blockWorkshop } from '../components/WorkshopBlocked';
import usePlaceSearch, { suburbOptions, useListKeyboard, placeListNote, postcodeForSave } from '../hooks/usePlaceSearch'; // owner, 11 Dec 2026: postcode → suburb + state; P41 suburb search + saved postcode
import BackorderTick from '../components/BackorderTick'; // P62
import useBackorderSummary from '../hooks/useBackorderSummary';
import { afterRowsAbove, isBackordered } from '../utils/backorder';
import { conditionForPickedProduct } from '../utils/productCondition'; // P34

const DELIVERY_STATES = ['VIC', 'NSW', 'ACT', 'TAS', 'QLD', 'WA', 'SA', 'NT'];
const LEAD_OPTIONS = ['1 Week', '2 Weeks', '3 Weeks', '4 Weeks', '5 Weeks'];

function datePlusWeeks(weeks) {
  const d = new Date();
  d.setDate(d.getDate() + weeks * 7);
  return d.toISOString().slice(0, 10);
}
function parseWeeks(label) {
  const m = String(label || '').match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}
const ensureArray = (x) => (Array.isArray(x) ? x : (x && typeof x === 'object' ? [x] : []));

function CreateWorkorderPage() {
  const navigate = useNavigate();
  const [showCustomerModal, setShowCustomerModal] = useState(false);

  const [form, setForm] = useState({
    invoice_id: '',
    customer_id: '',
    salesperson: '',
    delivery_suburb: '',
    delivery_state: '',
    delivery_charged: '',
    delivery_type: 'Standard',
    free_delivery: false,
    cash_to_removalist: false,
    installation_cost: '',
    lead_time: '',
    estimated_completion: '',
    notes: '',
    status: 'Work Ordered',
    outstanding_balance: '',
    important: false,
    items: [
      { product_id: '', quantity: '', condition: '', technician_id: '', status: 'Not in Workshop',
        is_custom: false, custom_description: '', custom_unit_price: '' }
    ]
  });

  const [customerInput, setCustomerInput] = useState('');
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  // Owner, 11 Dec 2026: delivery postcode → suggested suburbs (fills suburb + state).
  // P41 (14 Dec 2026): the suburb can be searched by name too, and the postcode is saved
  // (workorder.delivery_postcode → delivery.postcode, migration 0024). Free text is still allowed.
  const [postcode, setPostcode] = useState('');
  const [postcodeOpen, setPostcodeOpen] = useState(false);
  const postcodeSearch = usePlaceSearch(postcode);
  const postcodeOptions = useMemo(() => suburbOptions(postcodeSearch.matches, postcodeSearch.query), [postcodeSearch]);
  const [placePicked, setPlacePicked] = useState(false);
  const [suburbQuery, setSuburbQuery] = useState('');
  const [suburbOpen, setSuburbOpen] = useState(false);
  const suburbSearch = usePlaceSearch(suburbQuery);
  const suburbMatches = useMemo(() => suburbOptions(suburbSearch.matches, suburbSearch.query), [suburbSearch]);
  const pickSuburb = (o) => {
    setForm((f) => ({ ...f, delivery_suburb: o.suburb, delivery_state: o.state }));
    setPostcode(o.postcode);
    setPostcodeOpen(false);
    setSuburbOpen(false);
    setSuburbQuery('');
    setPlacePicked(true);
  };
  const postcodeKeys = useListKeyboard(postcodeOpen ? postcodeOptions.length : 0, (i) => pickSuburb(postcodeOptions[i]), () => setPostcodeOpen(false));
  const suburbKeys = useListKeyboard(suburbOpen ? suburbMatches.length : 0, (i) => pickSuburb(suburbMatches[i]), () => setSuburbOpen(false));
  const suburbNote = placeListNote({ suburb: form.delivery_suburb, picked: placePicked, search: suburbSearch, options: suburbMatches });
  const backorderSummary = useBackorderSummary(); // P62
  const [users, setUsers] = useState([]);
  const [technicians, setTechnicians] = useState([]);
  const [loading, setLoading] = useState(true);

  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false);
  const [openProductDropdownIdx, setOpenProductDropdownIdx] = useState(null);
  const [productSearch, setProductSearch] = useState({});
  const [openTechDropdownIdx, setOpenTechDropdownIdx] = useState(null);
  const [techSearch, setTechSearch] = useState({});

  const [currentUserId, setCurrentUserId] = useState('');

  const customerRef = useRef(null);

  const fetchData = async () => {
    try {
      const [cRes, pRes, uRes, tRes] = await Promise.all([
        fetch('/api/customers'),
        fetch('/api/products'),
        fetch('/api/users'),
        fetch('/api/users?access=technician'),
      ]);

      const [cData, pData, uData, tData] = await Promise.all([
        cRes.json().catch(() => []),
        pRes.json().catch(() => []),
        uRes.json().catch(() => []),
        tRes.json().catch(() => []),
      ]);

      if (!cRes.ok) throw new Error(cData?.error || 'Failed to load customers');
      if (!pRes.ok) throw new Error(pData?.error || 'Failed to load products');
      if (!uRes.ok) throw new Error(uData?.error || 'Failed to load users');
      if (!tRes.ok) throw new Error(tData?.error || 'Failed to load technicians');

      setCustomers(ensureArray(cData));
      setProducts(ensureArray(pData));
      setUsers(ensureArray(uData));
      setTechnicians(ensureArray(tData));

      try {
        const stored = localStorage.getItem('user');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed?.id) {
            setCurrentUserId(parsed.id);
            setForm((f) => ({ ...f, salesperson: parsed.id }));
          }
        }
      } catch {}

      setLoading(false);
    } catch (err) {
      toast.error(err.message || 'Failed to load data');
      setLoading(false);
    }
  };

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (!stored) {
      navigate('/');
      return;
    }
    fetchData();
  }, [navigate]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (customerRef.current && !customerRef.current.contains(e.target)) {
        setShowCustomerDropdown(false);
      }
      if (!e.target.closest('.dropdown-portal')) {
        setOpenProductDropdownIdx(null);
        setOpenTechDropdownIdx(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredCustomers = useMemo(() => {
    const q = customerInput.toLowerCase();
    return customers.filter((c) => `${c.id} ${c.name}`.toLowerCase().includes(q)).slice(0, 50);
  }, [customers, customerInput]);

  // Fast lookup of product by SKU for display
  const productBySku = useMemo(() => {
    const m = new Map();
    products.forEach((p) => m.set(String(p.sku), p));
    return m;
  }, [products]);

  // Product search logic
  const productListForRow = (idx) => {
    const q = (productSearch[idx] || '').trim().toLowerCase();
    const keywords = q.split(' ').filter(Boolean);
    return products
      .filter((p) => {
        if (String(p.sku).toUpperCase() === 'OTHER') return false; // hide sentinel
        const productText = `${p.sku} ${p.name} ${p.brand || ''}`.toLowerCase();
        return keywords.every((kw) => productText.includes(kw));
      })
      .slice(0, 50);
  };

  const techListForRow = (idx) => {
    const q = (techSearch[idx] || '').toLowerCase();
    return technicians.filter((t) => `${t.id} ${t.name}`.toLowerCase().includes(q)).slice(0, 50);
  };

  const addItemRow = () => {
    setForm((f) => ({
      ...f,
      items: [
        ...f.items,
        {
          product_id: '',
          quantity: '',
          condition: '',
          technician_id: '',
          status: 'Not in Workshop',
          is_custom: false,
          custom_description: '',
          custom_unit_price: ''
        }
      ],
    }));
  };

  const updateItem = (index, key, value) => {
    setForm((f) => {
      const updated = [...f.items];
      updated[index] = { ...updated[index], [key]: value };
      return { ...f, items: updated };
    });
  };

  const onLeadTimeChange = (leadLabel) => {
    const weeks = parseWeeks(leadLabel);
    const est = weeks ? datePlusWeeks(weeks) : '';
    setForm((f) => ({ ...f, lead_time: leadLabel, estimated_completion: est }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.invoice_id || !form.customer_id || !form.salesperson || !form.delivery_state || !form.lead_time || form.outstanding_balance === '') {
      toast.error('Please fill all required fields.');
      return;
    }
    const toastId = toast.loading('Creating workorder...');
    try {
      // Normalize and keep rows that have content OR are explicitly custom
      const cleanedItems = form.items
        // P34: condition_prefilled is screen-only state — never sent.
        // P62: the Backorder tick is sent only while the line is really short of stock.
        .map(({ condition_prefilled: _prefilled, backordered: _ticked, ...it }, i) => ({
          ...it,
          ...(backorderSummary.ready && isBackordered({ ...it, backordered: _ticked }, afterRowsAbove(productBySku.get(String(it.product_id)), form.items.slice(0, i))) ? { backordered: true } : {}),
          quantity: it.quantity === '' ? null : Number(it.quantity),
        }))
        .filter((it) => {
          const hasAny =
            it.is_custom ||
            (it.product_id && String(it.product_id).trim() !== '') ||
            it.quantity !== null ||
            (it.condition && String(it.condition).trim() !== '') ||
            (it.technician_id && String(it.technician_id).trim() !== '');
          return hasAny;
        })
        .map((it) => ({
          ...it,
          status: it.status && String(it.status).trim() ? it.status : 'Not in Workshop',
        }));

      // Validate custom rows: must have description
      for (const it of cleanedItems) {
        if (it.is_custom) {
          if (!String(it.custom_description || '').trim()) {
            toast.error('Custom items require a description.');
            return;
          }
          // If they flipped to custom and forgot a condition, default to NA on submit
          if (!it.condition) it.condition = 'NA';
          // Ensure product_id is set to OTHER for custom items
          if (!it.product_id) it.product_id = 'OTHER';
        }
      }

      const payload = {
        ...form,
        items: cleanedItems,
        delivery_charged: form.delivery_charged === '' ? null : Number(form.delivery_charged),
        outstanding_balance: Number(form.outstanding_balance),
        delivery_postcode: placePicked ? postcodeForSave(postcode) : null, // P41: only a place picked from the list
      };
      if (!payload.estimated_completion) delete payload.estimated_completion;

      // Map UI flag name to API field
      payload.important_flag = !!form.important;
      delete payload.important;

      const res = await fetch('/api/workorder', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': currentUserId || form.salesperson || '',
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = String(data?.error || '').trim();
        if (/insufficient\s+stock/i.test(msg)) {
          toast.error(msg.replace(/^Error:\s*/, ''), { id: toastId });
          // P62: stock moved since the page loaded — refresh it so the Backorder tick shows on that line.
          try { const r = await fetch('/api/products'); if (r.ok) setProducts(ensureArray(await r.json())); } catch { /* keep the old list */ }
          return;
        }
        throw new Error(msg || 'Creation failed');
      }
      toast.success('Workorder created!', { id: toastId });
      navigate('/delivery_operations');
    } catch (err) {
      toast.error(err?.message || 'Failed to create', { id: toastId });
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-100 flex justify-center items-center">
        <div className="text-gray-600 text-lg font-medium">Loading form...</div>
      </div>
    );
  }

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      {showCustomerModal && (
        <CreateCustomerModal
          onClose={() => setShowCustomerModal(false)}
          onSuccess={async () => {
            await fetchData();
            setShowCustomerModal(false);
          }}
        />
      )}

      {/* Clears the fixed Home/Back overlay above — at 375px the centred "New Workorder"
          heading lands underneath it. This container centres vertically, so a SHORT card only
          shifts by half the padding; the colliding case is a card taller than the viewport,
          which pins to padding-top and gets the full 64px (F19 incr 2d). */}
      <div className="min-h-screen bg-gray-100 flex justify-center items-center p-6 max-sm:pt-16">
        <div className="bg-white p-6 rounded shadow-md w-full max-w-6xl">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xl font-bold text-center flex-1">New Workorder</h2>
            {/* Important toggle button */}
            <button
              type="button"
              onClick={() => setForm((f) => ({ ...f, important: !f.important }))}
              className={`${form.important ? 'bg-yellow-500 text-gray-900' : 'bg-gray-200 text-gray-700'} px-3 py-1 rounded ml-2`}
              title={form.important ? 'Marked as Important' : 'Mark as Important'}
            >
              {form.important ? '★ Important' : '☆ Mark Important'}
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Responsive Two-Column Layout */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* LEFT COLUMN */}
              <div className="space-y-4">
                {/* Invoice ID */}
                <input
                  type="text"
                  placeholder="Invoice ID *"
                  className="border p-2 rounded w-full"
                  value={form.invoice_id}
                  onChange={(e) => setForm((f) => ({ ...f, invoice_id: e.target.value }))}
                  required
                />

                {/* Customer Search */}
                <div className="relative" ref={customerRef}>
                  <input
                    type="text"
                    placeholder="Search customer... *"
                    className="border p-2 rounded w-full"
                    value={customerInput}
                    onFocus={() => setShowCustomerDropdown(true)}
                    onChange={(e) => { setCustomerInput(e.target.value); setShowCustomerDropdown(true); }}
                    required
                  />
                  {showCustomerDropdown && (
                    <div className="dropdown-portal absolute z-10 bg-white border rounded w-full max-h-48 overflow-y-auto shadow">
                      {filteredCustomers.map((c) => (
                        <div
                          key={c.id}
                          onMouseDown={() => {
                            setForm((f) => ({ ...f, customer_id: c.id }));
                            setCustomerInput(`${c.id} - ${c.name}`);
                            setShowCustomerDropdown(false);
                          }}
                          className="cursor-pointer px-2 py-1 hover:bg-gray-100"
                        >
                          {c.id} - {c.name}
                        </div>
                      ))}
                      {!filteredCustomers.length && (
                        <div className="px-2 py-2 text-gray-500 text-sm">No matches</div>
                      )}
                    </div>
                  )}
                  <div
                    className="text-sm mt-1 text-blue-600 hover:underline cursor-pointer"
                    onClick={() => setShowCustomerModal(true)}
                  >
                    Can't find customer? Add one
                  </div>
                </div>

                {/* Salesperson */}
                <select
                  className="border p-2 rounded w-full"
                  value={form.salesperson}
                  onChange={(e) => setForm((f) => ({ ...f, salesperson: e.target.value }))}
                  required
                >
                  <option value="" disabled>Select Salesperson *</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.id} - {u.name}
                    </option>
                  ))}
                </select>

                {/* Delivery postcode (owner, 11 Dec 2026): type it and pick a suburb — fills Delivery Suburb and
                    Delivery State from the postcode list (migration 0021). P41: the postcode is saved with the
                    workorder and its delivery (migration 0024). */}
                <div className="relative">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    role="combobox"
                    aria-expanded={postcodeOpen && postcodeOptions.length > 0}
                    aria-controls="wo-postcode-options"
                    aria-autocomplete="list"
                    aria-activedescendant={postcodeOpen && postcodeKeys.active >= 0 ? `wo-postcode-opt-${postcodeKeys.active}` : undefined}
                    onKeyDown={postcodeKeys.onKeyDown}
                    aria-label="Delivery Postcode"
                    autoComplete="off"
                    placeholder="Delivery Postcode (fills suburb + state)"
                    className="border p-2 rounded w-full"
                    value={postcode}
                    onFocus={() => setPostcodeOpen(true)}
                    onBlur={() => setTimeout(() => setPostcodeOpen(false), 150)}
                    onChange={(e) => { setPostcode(e.target.value.replace(/\D/g, '').slice(0, 4)); setPostcodeOpen(true); setPlacePicked(false); }}
                  />
                  {postcodeOpen && postcodeOptions.length > 0 && (
                    <ul id="wo-postcode-options" role="listbox" aria-label="Suburbs for this postcode" className="dropdown-portal absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded border bg-white shadow">
                      {postcodeOptions.map((o, i) => (
                        <li
                          key={o.key}
                          id={`wo-postcode-opt-${i}`}
                          role="option"
                          aria-selected={i === postcodeKeys.active}
                          className={`cursor-pointer px-2 py-1 text-sm hover:bg-gray-100 ${i === postcodeKeys.active ? 'bg-gray-100' : ''}`}
                          onMouseDown={() => pickSuburb(o)}
                        >
                          {o.suburb} {o.state} {o.postcode}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Delivery Suburb — P41: type 3+ letters to pick from the postcode list (fills state +
                    postcode). A place not in the list can still be typed; a note asks to check the spelling. */}
                <div className="relative">
                  <input
                    type="text"
                    role="combobox"
                    aria-label="Delivery Suburb"
                    aria-expanded={suburbOpen && suburbMatches.length > 0}
                    aria-controls="wo-suburb-options"
                    aria-autocomplete="list"
                    aria-activedescendant={suburbOpen && suburbKeys.active >= 0 ? `wo-suburb-opt-${suburbKeys.active}` : undefined}
                    aria-describedby={suburbNote && !suburbOpen ? 'wo-suburb-note' : undefined}
                    onKeyDown={suburbKeys.onKeyDown}
                    autoComplete="off"
                    placeholder="Delivery Suburb"
                    className="border p-2 rounded w-full"
                    value={form.delivery_suburb}
                    onFocus={() => setSuburbOpen(true)}
                    onBlur={() => setTimeout(() => setSuburbOpen(false), 150)}
                    onChange={(e) => {
                      const v = e.target.value;
                      setForm((f) => ({ ...f, delivery_suburb: v }));
                      setSuburbQuery(v);
                      setSuburbOpen(true);
                      setPlacePicked(false);
                    }}
                  />
                  {suburbOpen && suburbMatches.length > 0 && (
                    <ul id="wo-suburb-options" role="listbox" aria-label="Suburbs matching" className="dropdown-portal absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded border bg-white shadow">
                      {suburbMatches.map((o, i) => (
                        <li
                          key={o.key}
                          id={`wo-suburb-opt-${i}`}
                          role="option"
                          aria-selected={i === suburbKeys.active}
                          className={`cursor-pointer px-2 py-1 text-sm hover:bg-gray-100 ${i === suburbKeys.active ? 'bg-gray-100' : ''}`}
                          onMouseDown={() => pickSuburb(o)}
                        >
                          {o.suburb} {o.state} {o.postcode}
                        </li>
                      ))}
                    </ul>
                  )}
                  {/* Review M5: shown once the list is closed (not mid-word). */}
                  {suburbNote && !suburbOpen && <p id="wo-suburb-note" className="mt-1 text-sm text-amber-800">{suburbNote}</p>}
                </div>

                {/* Delivery State */}
                <select
                  className="border p-2 rounded w-full"
                  value={form.delivery_state}
                  onChange={(e) => { setForm((f) => ({ ...f, delivery_state: e.target.value })); setPlacePicked(false); }}
                  required
                >
                  <option value="" disabled>Delivery State *</option>
                  {DELIVERY_STATES.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>

              {/* RIGHT COLUMN */}
              <div className="space-y-4">
                {/* Delivery Charged */}
                <input
                  type="number"
                  step="0.01"
                  placeholder="Delivery Charged ($)"
                  className="border p-2 rounded w-full"
                  value={form.delivery_charged}
                  onChange={(e) => setForm((f) => ({ ...f, delivery_charged: e.target.value }))}
                />

                {/* Delivery Type (G2) */}
                <select
                  className="border p-2 rounded w-full"
                  value={form.delivery_type}
                  onChange={(e) => setForm((f) => ({ ...f, delivery_type: e.target.value }))}
                >
                  <option value="Standard">Standard delivery</option>
                  <option value="Standard + Installation">Standard + Installation</option>
                  <option value="Customer Collect">Customer Collect (no delivery fee)</option>
                </select>

                {/* Installation cost (our cost) — only relevant when installing */}
                {form.delivery_type === 'Standard + Installation' && (
                  <input
                    type="number"
                    step="0.01"
                    placeholder="Installation cost to us ($)"
                    className="border p-2 rounded w-full"
                    value={form.installation_cost}
                    onChange={(e) => setForm((f) => ({ ...f, installation_cost: e.target.value }))}
                  />
                )}

                {/* Delivery pricing/payment flags (G2) */}
                <div className="flex flex-col gap-1 text-sm text-gray-700">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={form.free_delivery}
                      onChange={(e) => setForm((f) => ({ ...f, free_delivery: e.target.checked }))}
                    />
                    Free delivery (included in sale to win the deal)
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={form.cash_to_removalist}
                      onChange={(e) => setForm((f) => ({ ...f, cash_to_removalist: e.target.checked }))}
                    />
                    Customer pays removalist cash direct
                  </label>
                </div>

                {/* Lead Time */}
                <select
                  className="border p-2 rounded w-full"
                  value={form.lead_time}
                  onChange={(e) => onLeadTimeChange(e.target.value)}
                  required
                >
                  <option value="" disabled>Lead Time *</option>
                  {LEAD_OPTIONS.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>

                {/* Estimated Completion */}
                <input
                  type="date"
                  className="border p-2 rounded w-full"
                  value={form.estimated_completion}
                  onChange={(e) => setForm((f) => ({ ...f, estimated_completion: e.target.value }))}
                  placeholder="Estimated Completion"
                />

                {/* Outstanding Balance */}
                <input
                  type="number"
                  step="0.01"
                  placeholder="Outstanding Balance ($) *"
                  className="border p-2 rounded w-full"
                  value={form.outstanding_balance}
                  onChange={(e) => setForm((f) => ({ ...f, outstanding_balance: e.target.value }))}
                  required
                />

                {/* Notes */}
                <textarea
                  placeholder="Notes"
                  className="border p-2 rounded w-full"
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                />
              </div>
            </div>

            {/* ITEMS SECTION */}
            <div>
              <div className="flex items-center justify-between">
                <h3 className="font-semibold mb-2">Items</h3>
              </div>

              {form.items.map((item, index) => {
                const selectedProduct = item.product_id ? productBySku.get(String(item.product_id)) : null;
                const selectedDisplay = selectedProduct
                  ? `${selectedProduct.sku} — ${selectedProduct.name}`
                  : (item.product_id ? String(item.product_id) : '');

                return (
                  // One control per row on a phone; the five-column row returns at `md`.
                  // Measured in Chrome: at 375px the unconditional five columns left this row
                  // 279px wide with tracks 107/49/49/49 — the Condition select's own label
                  // ("Select Condition") is 116px, so it rendered about two characters. `md`
                  // rather than `sm` because 640px was measured with the select still clipped
                  // (100px box, 128px of content); at 768px it fits.
                  //
                  // The `max-md:` rule is the cost of stacking: once four controls sit one above
                  // the other with `gap-2`, an 8px `mb-2` between items is the same 8px as
                  // between the controls WITHIN an item, so two items read as eight anonymous
                  // fields. The divider and wider margin below `md` mark where one item ends;
                  // above `md` nothing changes (measured identical at 1280px).
                  <div
                    key={index}
                    className="grid grid-cols-1 md:grid-cols-5 gap-2 mb-2 max-md:mb-4 max-md:border-b max-md:border-gray-200 max-md:pb-4"
                  >
                    {/* Product */}
                    <div className="relative md:col-span-2">
                      {!item.is_custom ? (
                        <>
                          <input
                            type="text"
                            className="border p-2 rounded w-full"
                            placeholder="Search product..."
                            value={
                              openProductDropdownIdx === index
                                ? (productSearch[index] ?? '')
                                : selectedDisplay
                            }
                            onFocus={() => {
                              setOpenProductDropdownIdx(index);
                              setProductSearch((s) => ({ ...s, [index]: '' }));
                            }}
                            onChange={(e) =>
                              setProductSearch((s) => ({ ...s, [index]: e.target.value }))
                            }
                          />
                          {openProductDropdownIdx === index && (
                            <div className="dropdown-portal absolute z-10 bg-white border rounded w-full max-h-48 overflow-y-auto shadow">
                              {productListForRow(index).map((p) => (
                                <div
                                  key={p.sku}
                                  className="cursor-pointer px-2 py-1 hover:bg-gray-100"
                                  onMouseDown={() => {
                                    updateItem(index, 'product_id', p.sku);
                                    updateItem(index, 'backordered', false); // P62: a tick belongs to the product it was made for
                                    updateItem(index, 'is_custom', false);
                                    // P34: pre-fill the line's condition from the product (still editable);
                                    // a product with no condition leaves the line as it was.
                                    const picked = conditionForPickedProduct(p, item.condition, item.condition_prefilled);
                                    updateItem(index, 'condition', picked.condition);
                                    updateItem(index, 'condition_prefilled', picked.prefilled);
                                    setOpenProductDropdownIdx(null);
                                    setProductSearch((s) => ({ ...s, [index]: '' }));
                                  }}
                                >
                                  {p.sku} — {p.name} {p.brand ? `(${p.brand})` : ''}
                                </div>
                              ))}
                              <div className="border-t my-1" />
                              {/* OTHER — Custom item */}
                              <div
                                className="cursor-pointer px-2 py-1 hover:bg-gray-100"
                                onMouseDown={() => {
                                  updateItem(index, 'product_id', 'OTHER');
                                  updateItem(index, 'is_custom', true);
                                  updateItem(index, 'backordered', false); // P63: ticked for the product, not this
                                  if (!item.condition) updateItem(index, 'condition', 'NA'); // default NA if empty
                                  setOpenProductDropdownIdx(null);
                                  setProductSearch((s) => ({ ...s, [index]: '' }));
                                }}
                              >
                                OTHER — Custom item
                              </div>

                              {!productListForRow(index).length && (
                                <div className="px-2 py-2 text-gray-500 text-sm">No matches</div>
                              )}
                            </div>
                          )}
                        </>
                      ) : (
                        // CUSTOM MODE
                        <div className="space-y-2">
                          <div className="flex gap-2">
                            <input
                              type="text"
                              className="border p-2 rounded w-full"
                              placeholder="Custom description *"
                              value={item.custom_description || ''}
                              onChange={(e) =>
                                updateItem(index, 'custom_description', e.target.value)
                              }
                              required
                            />
                            <button
                              type="button"
                              className="px-2 py-1 rounded border text-sm"
                              title="Switch back to catalog product"
                              onClick={() => {
                                updateItem(index, 'is_custom', false);
                                updateItem(index, 'product_id', '');
                                updateItem(index, 'custom_description', '');
                                updateItem(index, 'custom_unit_price', '');
                                updateItem(index, 'backordered', false);
                              }}
                            >
                              Use Catalog
                            </button>
                          </div>
                          <input
                            type="number"
                            step="0.01"
                            className="border p-2 rounded w-full"
                            placeholder="Unit price (optional)"
                            value={item.custom_unit_price || ''}
                            onChange={(e) =>
                              updateItem(index, 'custom_unit_price', e.target.value)
                            }
                          />
                          <div className="text-xs text-gray-500">SKU: OTHER (custom item)</div>
                        </div>
                      )}
                    </div>

                    {/* Qty */}
                    <input
                      type="number"
                      step="1"
                      placeholder="Qty"
                      className="border p-2 rounded"
                      value={item.quantity}
                      onChange={(e) => updateItem(index, 'quantity', e.target.value)}
                    />

                    {/* Condition dropdown */}
                    <select
                      className="border p-2 rounded"
                      value={item.condition}
                      onChange={(e) => {
                        updateItem(index, 'condition', e.target.value);
                        updateItem(index, 'condition_prefilled', false); // P34: chosen by hand — keep it
                      }}
                    >
                      <option value="" disabled>Select Condition</option>
                      <option value="New">New</option>
                      <option value="Reco">Reco</option>
                      <option value="CS">CS</option>
                      <option value="AT">AT</option>
                      <option value="CCG">CCG</option>
                      {/* NEW: NA for custom */}
                      <option value="NA">NA</option>
                    </select>

                    {/* Technician */}
                    <div className="relative">
                      <input
                        type="text"
                        className="border p-2 rounded w-full"
                        placeholder="Search technician..."
                        value={
                          openTechDropdownIdx === index
                            ? (techSearch[index] ?? '')
                            : (item.technician_id ? String(item.technician_id) : '')
                        }
                        onFocus={() => { setOpenTechDropdownIdx(index); setTechSearch((s) => ({ ...s, [index]: '' })); }}
                        onChange={(e) => setTechSearch((s) => ({ ...s, [index]: e.target.value }))}
                      />
                      {openTechDropdownIdx === index && (
                        <div className="dropdown-portal absolute z-10 bg-white border rounded w-full max-h-48 overflow-y-auto shadow">
                          {techListForRow(index).map((t) => (
                            <div
                              key={t.id}
                              className="cursor-pointer px-2 py-1 hover:bg-gray-100"
                              onMouseDown={() => {
                                updateItem(index, 'technician_id', t.id);
                                setOpenTechDropdownIdx(null);
                              }}
                            >
                              {t.id} — {t.name}
                            </div>
                          ))}
                          {!techListForRow(index).length && (
                            <div className="px-2 py-2 text-gray-500 text-sm">No matches</div>
                          )}
                        </div>
                      )}
                    </div>
                    <BackorderTick
                      className="md:col-span-5"
                      row={item}
                      product={afterRowsAbove(selectedProduct, form.items.slice(0, index))}
                      summary={backorderSummary}
                      onChange={(v) => updateItem(index, 'backordered', v)}
                    />
                  </div>
                );
              })}
              <button
                type="button"
                className="text-blue-600 mt-1"
                onClick={addItemRow}
              >
                + Add another product
              </button>
            </div>

            {/* SUBMIT */}
            <button
              type="submit"
              className="w-full bg-[#B50B1D] text-white px-4 py-2 rounded hover:bg-[#8f0917]"
            >
              Save Workorder
            </button>
          </form>
        </div>
      </div>
    </>
  );
}

// G17 (Nick, 19 Oct 2026): not for workshop logins (technician / workshop / WK) — see WorkshopBlocked.
export default blockWorkshop(CreateWorkorderPage, 'Create Work Order');
