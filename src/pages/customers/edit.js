import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import { parseMaybeJson } from '../../utils/http';
import { blockWorkshop } from '../../components/WorkshopBlocked';
import usePlaceSearch, { useListKeyboard } from '../../hooks/usePlaceSearch'; // P11

// P11 (owner approved 14 Dec 2026): the customer's own state + postcode (migration 0027).
const CUSTOMER_STATES = ['VIC', 'NSW', 'ACT', 'TAS', 'QLD', 'WA', 'SA', 'NT'];
/** One option per postcode + state from the postcode list (localities shown as a hint). */
export function postcodeOptions(matches = [], limit = 12) {
  const seen = new Set();
  const out = [];
  for (const m of matches) {
    const key = `${m.postcode}-${m.state}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const places = String(m.localities || '').split(',').map((x) => x.trim()).filter(Boolean);
    out.push({ key, postcode: m.postcode, state: m.state, hint: places.slice(0, 3).join(', ') + (places.length > 3 ? ' …' : '') });
    if (out.length >= limit) break;
  }
  return out;
}

function EditCustomerPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [form, setForm] = useState(null);
  const [pcOpen, setPcOpen] = useState(false);
  const pcSearch = usePlaceSearch(/^\d{3,4}$/.test(String(form?.postcode || '')) ? form.postcode : '');
  const pcOptions = useMemo(() => postcodeOptions(pcSearch.matches), [pcSearch]);
  const pickPostcode = (o) => { setForm((f) => ({ ...f, postcode: o.postcode, state: o.state })); setPcOpen(false); };
  // Review m: a full postcode typed without picking — if the list has it under exactly ONE state, fill that state.
  useEffect(() => {
    if (!/^\d{4}$/.test(String(form?.postcode || '')) || pcSearch.status !== 'ready' || pcSearch.query !== form.postcode) return;
    const states = [...new Set(pcSearch.matches.filter((m) => m.postcode === form.postcode).map((m) => m.state))];
    if (states.length === 1 && form.state !== states[0]) setForm((f) => ({ ...f, state: states[0] }));
  }, [pcSearch, form?.postcode, form?.state]);
  const pcKeys = useListKeyboard(pcOpen ? pcOptions.length : 0, (i) => pickPostcode(pcOptions[i]), () => setPcOpen(false));
  // The fields appear once the record carries them (database update 0027 applied).
  const hasPlace = Boolean(form) && Object.prototype.hasOwnProperty.call(form, 'state');

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (!stored) {
      navigate('/');
      return;
    }
    (async () => {
      try {
        if (!id) throw new Error('Missing customer ID in URL');
        const res = await fetch(`/api/customers?id=${encodeURIComponent(id)}`);
        const data = await parseMaybeJson(res);
        if (!res.ok) {
          const msg = data?.error || data?.raw || `HTTP ${res.status} fetching customer`;
          throw new Error(msg);
        }
        setForm(data && Object.prototype.hasOwnProperty.call(data, 'state') ? { ...data, state: data.state ?? '', postcode: data.postcode ?? '' } : data);
      } catch (err) {
        toast.error(err.message);
        navigate('/customers');
      }
    })();
  }, [navigate, id]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const toastId = toast.loading('Updating customer...');
    try {
      const res = await fetch(`/api/customers?id=${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await parseMaybeJson(res);
      toast.dismiss(toastId);
      if (!res.ok) {
        const msg = data?.error || data?.raw || 'Update failed';
        throw new Error(msg);
      }
      toast.success('Customer updated!');
      navigate('/customers');
    } catch (err) {
      toast.error(err.message, { id: toastId });
    }
  };

  if (!form) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-100">
        <div className="text-lg font-medium text-gray-600">Loading…</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-100 p-6">
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      {/* Clears the fixed Home/Back overlay above. This page is the one that renders the overlay
          INSIDE the grey page container; padding that container would work too (a fixed child
          ignores its parent's padding), but the class sits on the card because the card is what
          has to move (F19 incr 2d). */}
      <div className="bg-white p-6 rounded shadow-md w-full max-w-lg mx-auto max-sm:mt-16">
        <h2 className="text-xl font-bold mb-4 text-center">Edit Customer</h2>
        <form onSubmit={handleSubmit} className="space-y-3">
          {['name', 'email', 'phone', 'address', 'notes'].map((field) => (
            <input
              key={field}
              type={field === 'email' ? 'email' : 'text'}
              placeholder={field.charAt(0).toUpperCase() + field.slice(1)}
              className="border p-2 rounded w-full"
              value={form[field] ?? ''}
              onChange={(e) => setForm({ ...form, [field]: e.target.value })}
            />
          ))}
          {hasPlace && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="relative">
                <label htmlFor="customer-postcode" className="block text-sm font-medium text-gray-700">Postcode</label>
                <input
                  id="customer-postcode"
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  role="combobox"
                  aria-expanded={pcOpen && pcOptions.length > 0}
                  aria-controls={pcOpen && pcOptions.length > 0 ? 'customer-postcode-options' : undefined}
                  aria-autocomplete="list"
                  aria-activedescendant={pcOpen && pcKeys.active >= 0 ? `customer-postcode-opt-${pcKeys.active}` : undefined}
                  onKeyDown={pcKeys.onKeyDown}
                  autoComplete="off"
                  className="border p-2 rounded w-full mt-1"
                  value={form.postcode ?? ''}
                  onFocus={() => setPcOpen(true)}
                  onBlur={() => setTimeout(() => setPcOpen(false), 150)}
                  onChange={(e) => { setForm({ ...form, postcode: e.target.value.replace(/\D/g, '').slice(0, 4) }); setPcOpen(true); }}
                />
                {pcOpen && pcOptions.length > 0 && (
                  <ul id="customer-postcode-options" role="listbox" aria-label="Postcodes" className="dropdown-portal absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded border bg-white shadow">
                    {pcOptions.map((o, i) => (
                      <li key={o.key} id={`customer-postcode-opt-${i}`} role="option" aria-selected={i === pcKeys.active}
                        className={`cursor-pointer px-2 py-1 text-sm hover:bg-gray-100 ${i === pcKeys.active ? 'bg-gray-100' : ''}`}
                        onMouseDown={() => pickPostcode(o)}>
                        {o.postcode} {o.state}{o.hint ? <span className="text-gray-700"> — {o.hint}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <label htmlFor="customer-state" className="block text-sm font-medium text-gray-700">State</label>
                <select id="customer-state" className="border p-2 rounded w-full mt-1" value={form.state ?? ''}
                  onChange={(e) => setForm({ ...form, state: e.target.value })}>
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
              value={form.customer_type ?? 'Individual'}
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
            Save Changes
          </button>
        </form>
      </div>
    </div>
  );
}

// G17 (Nick, 19 Oct 2026): not for workshop logins (technician / workshop / WK) — see WorkshopBlocked.
export default blockWorkshop(EditCustomerPage, 'Edit customer');
