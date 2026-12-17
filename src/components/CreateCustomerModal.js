// components/CreateCustomerModal.js
import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import usePlaceSearch, { useListKeyboard, CUSTOMER_STATES, postcodeOptions, postcodeInput, onlyStateFor } from '../hooks/usePlaceSearch';

export default function CreateCustomerModal({
  onClose,
  onSuccess,
  // NEW:
  mode = 'create',            // 'create' | 'edit'
  customerId = null,          // when editing
  initialForm = null          // seed values when editing
}) {
  const isEdit = mode === 'edit' || !!customerId;
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    address: '',
    notes: '',
    customer_type: 'Individual',
  });

  // P47 (owner approved 16 Dec 2026): state + postcode when creating a customer, with the same postcode
  // type-ahead as Edit Customer (P11). Shown only once the server says database update 0027 is in;
  // until then (or if the check fails) the popup works exactly as before and never sends them.
  const [placeReady, setPlaceReady] = useState(false);
  const [place, setPlace] = useState({ state: '', postcode: '' });
  const [pcOpen, setPcOpen] = useState(false);
  const pcSearch = usePlaceSearch(placeReady && /^\d{3,4}$/.test(place.postcode) ? place.postcode : '');
  const pcOptions = useMemo(() => postcodeOptions(pcSearch.matches), [pcSearch]);
  const pickPostcode = (o) => { setPlace({ postcode: o.postcode, state: o.state }); setPcOpen(false); };
  const pcKeys = useListKeyboard(pcOpen ? pcOptions.length : 0, (i) => pickPostcode(pcOptions[i]), () => setPcOpen(false));

  useEffect(() => {
    if (isEdit) return undefined;
    let gone = false;
    (async () => {
      try {
        const res = await fetch('/api/customers?resource=place-ready', { method: 'GET' });
        const data = await res.json().catch(() => ({}));
        if (!gone && res.ok && data?.ready === true) setPlaceReady(true);
      } catch { /* leave the fields hidden */ }
    })();
    return () => { gone = true; };
  }, [isEdit]);

  // A full postcode typed without picking — if the list has it under exactly one state, fill that state.
  // Review m2: runs only when the postcode or its search changes, so choosing a state by hand afterwards sticks.
  useEffect(() => {
    const only = onlyStateFor(place.postcode, pcSearch);
    if (only) setPlace((p) => (p.state === only ? p : { ...p, state: only }));
  }, [pcSearch, place.postcode]);

  // Seed form for edit mode
  useEffect(() => {
    if (initialForm) {
      setForm({
        name: initialForm.name ?? '',
        email: initialForm.email ?? '',
        phone: initialForm.phone ?? '',
        address: initialForm.address ?? '',
        notes: initialForm.notes ?? '',
        customer_type: initialForm.customer_type ?? 'Individual',
      });
    }
  }, [initialForm]);

  // Close on Escape
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    // Review m1: a half-typed postcode is stopped here, not after a round trip.
    if (!isEdit && placeReady && place.postcode && !/^\d{4}$/.test(place.postcode)) {
      toast.error('Postcode must be 4 digits, e.g. 3025 or 0800 (or blank)');
      return;
    }

    const toastId = toast.loading(isEdit ? 'Updating customer...' : 'Creating customer...');

    try {
      const url = isEdit
        ? `/api/customers?id=${encodeURIComponent(customerId)}`
        : '/api/customers';

      const res = await fetch(url, {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(!isEdit && placeReady ? { ...form, state: place.state, postcode: place.postcode } : form),
      });

      const data = await res.json().catch(() => ({}));
      toast.dismiss(toastId);

      if (!res.ok) throw new Error(data.error || (isEdit ? 'Update failed' : 'Create failed'));

      toast.success(isEdit ? 'Customer updated!' : 'Customer created!');

      // Pass the updated/created row back (so caller can update UI)
      onSuccess?.(data);
      onClose?.();
    } catch (err) {
      toast.error(err.message, { id: toastId });
    }
  };

  const title = isEdit ? 'Edit Customer' : 'Create New Customer';

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-40 flex items-center justify-center z-50"
      onClick={onClose}
    >
      <div
        className="bg-white p-6 rounded shadow-md w-full max-w-lg relative"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          className="absolute top-2 right-2 text-gray-600 hover:text-black"
          aria-label="Close"
        >
          &times;
        </button>

        <h2 className="text-xl font-bold mb-4 text-center">{title}</h2>

        <form onSubmit={handleSubmit} className="space-y-3">
          {['name', 'email', 'phone', 'address', 'notes'].map((field) => (
            <input
              key={field}
              type="text"
              placeholder={field.charAt(0).toUpperCase() + field.slice(1)}
              className="border p-2 rounded w-full"
              value={form[field]}
              onChange={(e) => setForm({ ...form, [field]: e.target.value })}
            />
          ))}

          {!isEdit && placeReady && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="relative">
                <label htmlFor="new-customer-postcode" className="block text-sm font-medium text-gray-700">Postcode</label>
                <input
                  id="new-customer-postcode"
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  role="combobox"
                  aria-expanded={pcOpen && pcOptions.length > 0}
                  aria-controls={pcOpen && pcOptions.length > 0 ? 'new-customer-postcode-options' : undefined}
                  aria-autocomplete="list"
                  aria-activedescendant={pcOpen && pcKeys.active >= 0 ? `new-customer-postcode-opt-${pcKeys.active}` : undefined}
                  onKeyDown={(e) => {
                    // Escape closes the list first; only a second Escape (list shut) closes the popup.
                    if (e.key === 'Escape' && pcOpen && pcOptions.length > 0) e.nativeEvent.stopImmediatePropagation?.();
                    pcKeys.onKeyDown(e);
                  }}
                  autoComplete="off"
                  className="border p-2 rounded w-full mt-1"
                  value={place.postcode}
                  onFocus={() => setPcOpen(true)}
                  onBlur={() => setTimeout(() => setPcOpen(false), 150)}
                  onChange={(e) => { setPlace({ ...place, postcode: postcodeInput(e.target.value) }); setPcOpen(true); }}
                />
                {pcOpen && pcOptions.length > 0 && (
                  <ul id="new-customer-postcode-options" role="listbox" aria-label="Postcodes" className="dropdown-portal absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded border bg-white shadow">
                    {pcOptions.map((o, i) => (
                      <li key={o.key} id={`new-customer-postcode-opt-${i}`} role="option" aria-selected={i === pcKeys.active}
                        className={`cursor-pointer px-2 py-1 text-sm hover:bg-gray-100 ${i === pcKeys.active ? 'bg-gray-100' : ''}`}
                        onMouseDown={() => pickPostcode(o)}>
                        {o.postcode} {o.state}{o.hint ? <span className="text-gray-700"> — {o.hint}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <label htmlFor="new-customer-state" className="block text-sm font-medium text-gray-700">State</label>
                <select id="new-customer-state" className="border p-2 rounded w-full mt-1" value={place.state}
                  onChange={(e) => setPlace({ ...place, state: e.target.value })}>
                  <option value="">Not set</option>
                  {CUSTOMER_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </div>
          )}

          <label className="block text-sm font-medium text-gray-700">
            Customer type
            <select
              className="border p-2 rounded w-full mt-1"
              value={form.customer_type}
              onChange={(e) => setForm({ ...form, customer_type: e.target.value })}
            >
              <option value="Individual">Individual</option>
              <option value="Business">Business</option>
            </select>
          </label>

          <button
            type="submit"
            className="w-full bg-[#B50B1D] text-white px-4 py-2 rounded hover:bg-[#8f0917]"
          >
            {isEdit ? 'Save Changes' : 'Create Customer'}
          </button>
        </form>
      </div>
    </div>
  );
}
