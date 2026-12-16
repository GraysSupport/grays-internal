// P48 (owner approved 16 Dec 2026): see and correct the delivery place after the workorder is created —
// on To Be Booked (the delivery) and on the workorder edit screen. Same picker as Create Workorder (P41):
// type 3+ letters of the suburb and pick from the postcode list (delivery_zone_postcode), which fills the
// state and the postcode. Free text is still allowed — it saves with no postcode and a note asks staff to
// check the spelling. A postcode that disagrees with the suburb is refused by the server.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import usePlaceSearch, { suburbOptions, useListKeyboard, placeListNote, postcodeForSave } from '../hooks/usePlaceSearch';

export const DELIVERY_PLACE_STATES = ['VIC', 'NSW', 'ACT', 'TAS', 'QLD', 'WA', 'SA', 'NT'];

/** "Bathurst 2795" / "Bathurst" / "—" — the suburb with its postcode next to it. */
export function placeLabel(suburb, postcode) {
  const s = String(suburb || '').trim();
  const p = String(postcode || '').trim();
  if (!s && !p) return '—';
  return [s, p].filter(Boolean).join(' ');
}

/** Has the place changed from what was loaded? (Only then is it sent — an ordinary save never touches it.) */
export function placeChanged(before, after) {
  const n = (v) => String(v ?? '').trim();
  return n(before?.suburb) !== n(after?.suburb) || n(before?.state) !== n(after?.state) || n(before?.postcode) !== n(after?.postcode);
}

/**
 * Controlled editor. `value` = { suburb, state, postcode }; `onChange(next)` gets the same shape, where
 * postcode is set only while the place is exactly as picked from the list (any hand edit drops it).
 * `showPostcode` false before database update 0024 (the record has no postcode field).
 */
export default function DeliveryPlaceEditor({ value, onChange, idPrefix = 'place', showPostcode = true }) {
  const v = value || { suburb: '', state: '', postcode: null };
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const search = usePlaceSearch(query);
  const options = useMemo(() => suburbOptions(search.matches, search.query), [search]);
  const picked = Boolean(v.postcode);
  const pick = (o) => { onChange({ suburb: o.suburb, state: o.state, postcode: o.postcode }); setOpen(false); setQuery(''); };
  const keys = useListKeyboard(open ? options.length : 0, (i) => pick(options[i]), () => setOpen(false));
  const note = placeListNote({ suburb: v.suburb, picked, search, options });
  const states = v.state && !DELIVERY_PLACE_STATES.includes(v.state) ? [...DELIVERY_PLACE_STATES, v.state] : DELIVERY_PLACE_STATES;

  return (
    <div className="space-y-2">
      <div className="relative">
        <label htmlFor={`${idPrefix}-suburb`} className="block text-sm text-gray-600 mb-1">Delivery Suburb</label>
        <input
          id={`${idPrefix}-suburb`}
          type="text"
          role="combobox"
          aria-expanded={open && options.length > 0}
          aria-controls={`${idPrefix}-suburb-options`}
          aria-autocomplete="list"
          aria-activedescendant={open && keys.active >= 0 ? `${idPrefix}-suburb-opt-${keys.active}` : undefined}
          aria-describedby={note && !open ? `${idPrefix}-suburb-note` : undefined}
          onKeyDown={(e) => {
            // Escape closes the list first; only a second Escape (list shut) reaches a surrounding dialog.
            if (e.key === 'Escape' && open && options.length > 0) e.stopPropagation();
            keys.onKeyDown(e);
          }}
          autoComplete="off"
          placeholder="Type 3+ letters and pick from the list"
          className="w-full border rounded p-2"
          value={v.suburb || ''}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(e) => {
            const s = e.target.value;
            onChange({ suburb: s, state: v.state, postcode: null });
            setQuery(s);
            setOpen(true);
          }}
        />
        {open && options.length > 0 && (
          <ul id={`${idPrefix}-suburb-options`} role="listbox" aria-label="Suburbs matching" className="dropdown-portal absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded border bg-white shadow">
            {options.map((o, i) => (
              <li key={o.key} id={`${idPrefix}-suburb-opt-${i}`} role="option" aria-selected={i === keys.active}
                className={`cursor-pointer px-2 py-1 text-sm hover:bg-gray-100 ${i === keys.active ? 'bg-gray-100' : ''}`}
                onMouseDown={() => pick(o)}>
                {o.suburb} {o.state} {o.postcode}
              </li>
            ))}
          </ul>
        )}
        {note && !open && <p id={`${idPrefix}-suburb-note`} className="mt-1 text-sm text-amber-800">{note}</p>}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor={`${idPrefix}-state`} className="block text-sm text-gray-600 mb-1">Delivery State</label>
          <select id={`${idPrefix}-state`} className="w-full border rounded p-2" value={v.state || ''}
            onChange={(e) => onChange({ suburb: v.suburb, state: e.target.value, postcode: null })}>
            <option value="" disabled>Choose</option>
            {states.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        {showPostcode && (
          <div>
            <div className="block text-sm text-gray-600 mb-1">Postcode</div>
            <div className="p-2 text-sm" data-testid={`${idPrefix}-postcode`}>
              {postcodeForSave(v.postcode) || <span className="text-gray-600">— not set</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** To Be Booked: a small dialog around the editor, with Save / Cancel. `onSave(place)` returns a promise. */
export function DeliveryPlaceDialog({ title = 'Correct the delivery place', initial, showPostcode = true, onSave, onClose }) {
  const [place, setPlace] = useState(() => ({ suburb: initial?.suburb || '', state: initial?.state || '', postcode: initial?.postcode || null }));
  const [busy, setBusy] = useState(false);
  // Review M3: focus moves into the dialog (the suburb box) and back to what opened it on close.
  useEffect(() => {
    const opener = document.activeElement;
    document.getElementById('tbb-place-suburb')?.focus();
    return () => { if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus(); };
  }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const changed = placeChanged(initial, place);
  const save = async () => {
    if (!changed || busy) return;
    setBusy(true);
    try { await onSave(place); } finally { setBusy(false); }
  };
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="place-dialog-title" className="w-full max-w-md rounded-lg bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-gray-200 px-5 py-3">
          <h2 id="place-dialog-title" className="text-lg font-semibold text-gray-900">{title}</h2>
        </div>
        <div className="px-5 py-4">
          <DeliveryPlaceEditor value={place} onChange={setPlace} idPrefix="tbb-place" showPostcode={showPostcode} />
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-gray-200 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded border px-4 py-2 text-sm text-gray-700 hover:bg-gray-50">Cancel</button>
          <button type="button" onClick={save} disabled={!changed || busy}
            className="rounded bg-[#B50B1D] px-4 py-2 text-sm font-medium text-white hover:bg-[#8f0917] disabled:opacity-50">
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
