import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import { blockWorkshop } from '../../components/WorkshopBlocked';
import { FileButton } from '../../components/WarrantyFiles';
import { formatBytes } from '../../utils/dispatchEvidence';
import { addFiles } from '../../utils/warrantyUploads';
import { INPUT, PRIMARY, PRIORITIES, SECONDARY, deliveredText, fileProblem, shortDate, warrantyApi } from '../../utils/warranty';

const newKey = () => (window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
const blankItem = () => ({ name: '', quantity: 1, serial_number: '' });
const NO_CONTACT = { contact_name: '', contact_phone: '', contact_email: '', site_address: '' };

function OrderSearch({ onPick }) {
  const [q, setQ] = useState('');
  const [state, setState] = useState({ q: '', orders: null, error: '' });
  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) { setState({ q: s, orders: null, error: '' }); return undefined; }
    let live = true;
    const t = setTimeout(() => {
      warrantyApi('find-order', { params: { q: s } })
        .then((d) => live && setState({ q: s, orders: d.orders || [], error: '' }))
        .catch((e) => live && setState({ q: s, orders: null, error: e.message }));
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  return (
    <div className="space-y-2">
      <input type="search" aria-label="Find the order" className={INPUT} placeholder="Invoice number, workorder number or customer name" value={q} onChange={(e) => setQ(e.target.value)} />
      {state.error && <p role="alert" className="text-sm text-red-700">{state.error}</p>}
      {state.orders?.length === 0 && <p className="text-sm text-gray-600">No order matches “{state.q}”. Orders before May 2025 aren’t in the portal.</p>}
      {state.orders?.length > 0 && (
        <ul aria-label="Matching orders" className="max-h-72 divide-y overflow-y-auto rounded border bg-white">
          {state.orders.map((o) => (
            <li key={o.workorder_id}>
              <button type="button" className="w-full p-3 text-left text-sm hover:bg-gray-50" onClick={() => onPick(o.workorder_id)}>
                <span className="font-medium">Invoice {o.invoice_id}</span> · {o.customer_name || 'No customer'} · {shortDate(o.date_created)}{o.status === 'Cancelled' ? ' · Cancelled' : ''}
                <span className="block text-gray-600">{o.items_text || 'No items'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewTicketPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const key = useRef(newKey());
  const [manual, setManual] = useState(false);
  const [order, setOrder] = useState(null);
  const [picked, setPicked] = useState({}); // workorder_items_id → { quantity, serial_number }
  const [typed, setTyped] = useState([blankItem()]);
  const [form, setForm] = useState({ title: '', description: '', priority: 'Normal', assigned_to: '', invoice_ref: '', ...NO_CONTACT });
  const [people, setPeople] = useState([]);
  const [files, setFiles] = useState([]); // sent once the ticket is saved
  const [filesOff, setFilesOff] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  useEffect(() => { warrantyApi('files').then((d) => setFilesOff(d.off_because || '')).catch(() => {}); }, []);
  useEffect(() => { warrantyApi('people').then((d) => setPeople(d.people || [])).catch(() => {}); }, []);

  const pickOrder = useCallback(async (workorderId) => {
    try {
      const { order: o } = await warrantyApi('order', { params: { workorder_id: workorderId } });
      if (!o) return;
      setOrder(o);
      setManual(false);
      setPicked(o.items.length === 1 ? { [o.items[0].workorder_items_id]: { quantity: Math.min(1, o.items[0].quantity), serial_number: o.items[0].serial_number || '' } } : {});
      setForm((f) => ({ ...f, contact_name: o.customer_name || '', contact_phone: o.customer_phone || '', contact_email: o.customer_email || '', site_address: o.customer_address || '' }));
    } catch (e) { toast.error(e.message); }
  }, []);
  const fromUrl = params.get('workorder');
  useEffect(() => { if (fromUrl) pickOrder(fromUrl); }, [fromUrl, pickOrder]);

  const changeOrder = () => { setOrder(null); setPicked({}); setForm((f) => ({ ...f, ...NO_CONTACT })); };
  const toggle = (it) => setPicked((p) => {
    const next = { ...p };
    if (next[it.workorder_items_id]) delete next[it.workorder_items_id];
    else next[it.workorder_items_id] = { quantity: Math.min(1, it.quantity), serial_number: it.serial_number || '' };
    return next;
  });
  const setPick = (id, k, v) => setPicked((p) => ({ ...p, [id]: { ...p[id], [k]: v } }));
  const setTypedItem = (i, k, v) => setTyped((l) => l.map((x, n) => (n === i ? { ...x, [k]: v } : x)));

  const save = async (e) => {
    e.preventDefault();
    if (saving) return;
    setError('');
    setSaving(true);
    try {
      const { ticket_id: ticketId, ticket, existing } = await warrantyApi('ticket', {
        method: 'POST',
        body: {
          ...form, create_key: key.current,
          ...(order
            ? { workorder_id: order.workorder_id, order_items: Object.entries(picked).map(([id, v]) => ({ workorder_items_id: Number(id), ...v })) }
            : { typed_items: typed.filter((t) => t.name.trim() || t.serial_number.trim()) }),
        },
      });
      if (existing) toast('This ticket was already created a moment ago. Check it has your latest details', { duration: 9000 });
      else toast.success(`${ticket?.number || 'Ticket'} created`);
      // The ticket is safe now. Its files upload from here on, shown (with Retry) on the ticket page.
      addFiles(ticketId, files.filter((f) => !fileProblem(f)));
      navigate(`/warranty/${ticketId}`, { replace: true });
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  const label = 'block space-y-1 text-sm font-medium';
  const card = 'space-y-3 rounded-xl border bg-white p-4';
  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2"><HomeButton /><BackButton /></div>
      <main className="min-h-screen bg-gray-50 p-4 pt-16 text-gray-900"><div className="mx-auto max-w-3xl space-y-4">
        <h1 className="text-2xl font-semibold">New warranty or service ticket</h1>
        <form onSubmit={save} className="space-y-4">
          <section aria-labelledby="w-order" className={card}>
            <h2 id="w-order" className="font-semibold">1. The order and the item</h2>
            {!order && !manual && (
              <>
                <OrderSearch onPick={pickOrder} />
                <button type="button" className="text-sm text-[#B50B1D] underline" onClick={() => setManual(true)}>The order isn’t in the portal</button>
              </>
            )}
            {order && (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2 text-sm">
                  <p>
                    <span className="font-medium">Invoice {order.invoice_id}</span> · {order.customer_name || 'No customer'}
                    <span className="block text-gray-600">Sold {shortDate(order.date_created)} by {order.salesperson}. {deliveredText(order.deliveries)}.</span>
                    {order.status === 'Cancelled' && <span className="block text-amber-800">This workorder was cancelled.</span>}
                  </p>
                  <button type="button" className={SECONDARY} onClick={changeOrder}>Change order</button>
                </div>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">Which items have the problem?</legend>
                  {order.items.map((it) => {
                    const p = picked[it.workorder_items_id];
                    const serials = [it.serial_number, ...it.lots.map((l) => l.serial_number)].filter(Boolean);
                    return (
                      <div key={it.workorder_items_id} className={`rounded border p-3 text-sm ${p ? 'border-gray-500 bg-gray-50' : ''}`}>
                        <label className="flex items-start gap-2">
                          <input type="checkbox" className="mt-1" checked={Boolean(p)} onChange={() => toggle(it)} />
                          <span>
                            <span className="font-medium">{it.quantity} × {it.name}</span>{it.condition ? ` (${it.condition})` : ''}
                            <span className="block text-gray-600">
                              {[it.sku, it.lots.length && `Lot ${it.lots.map((l) => l.lot_number).join(', ')}`, serials.length ? `Serial ${serials.join(', ')}` : 'No serial recorded'].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                        </label>
                        {it.open_tickets.length > 0 && (
                          <p className="mt-1 text-amber-800">Already on an open ticket: {it.open_tickets.map((t) => <Link key={t.ticket_id} className="mr-2 underline" to={`/warranty/${t.ticket_id}`}>{t.number}</Link>)}</p>
                        )}
                        {p && (
                          <div className="mt-2 grid gap-2 sm:grid-cols-[7rem_1fr]">
                            <label className={label}>How many
                              <input type="number" min="1" max={it.quantity} step="any" className={INPUT} value={p.quantity} onChange={(e) => setPick(it.workorder_items_id, 'quantity', e.target.value)} />
                            </label>
                            <label className={label}>Serial number (if known)
                              <input className={INPUT} value={p.serial_number} onChange={(e) => setPick(it.workorder_items_id, 'serial_number', e.target.value)} />
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {!order.items.length && <p className="text-sm text-gray-600">This workorder has no items.</p>}
                </fieldset>
              </>
            )}
            {manual && !order && (
              <>
                <button type="button" className="text-sm text-[#B50B1D] underline" onClick={() => setManual(false)}>Search for the order instead</button>
                <label className={label}>Invoice number (if known)<input className={INPUT} value={form.invoice_ref} onChange={set('invoice_ref')} /></label>
                {typed.map((t, i) => (
                  <div key={i} className="grid gap-2 sm:grid-cols-[1fr_6rem_1fr]">
                    <label className={label}>Equipment *<input className={INPUT} value={t.name} onChange={(e) => setTypedItem(i, 'name', e.target.value)} /></label>
                    <label className={label}>How many<input type="number" min="1" className={INPUT} value={t.quantity} onChange={(e) => setTypedItem(i, 'quantity', e.target.value)} /></label>
                    <label className={label}>Serial number (if known)<input className={INPUT} value={t.serial_number} onChange={(e) => setTypedItem(i, 'serial_number', e.target.value)} /></label>
                  </div>
                ))}
                <button type="button" className={SECONDARY} onClick={() => setTyped((l) => [...l, blankItem()])}>Add another item</button>
              </>
            )}
          </section>

          <section aria-labelledby="w-issue" className={card}>
            <h2 id="w-issue" className="font-semibold">2. The issue</h2>
            <label className={label}>Short title *<input className={INPUT} maxLength={120} value={form.title} onChange={set('title')} placeholder="Treadmill belt slips at speed" /></label>
            <p className="text-xs text-gray-600">The title goes in email alerts to staff, so leave out phone numbers and addresses.</p>
            <label className={label}>Description *<textarea rows={6} className={INPUT} value={form.description} onChange={set('description')} placeholder="What happened, when it started, and anything the customer has already tried" /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={label}>Importance
                <select className={INPUT} value={form.priority} onChange={set('priority')}>{PRIORITIES.map((p) => <option key={p}>{p}</option>)}</select>
              </label>
              <label className={label}>Assign to
                <select className={INPUT} value={form.assigned_to} onChange={set('assigned_to')}>
                  <option value="">Nobody yet</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            </div>
          </section>

          <section aria-labelledby="w-contact" className={card}>
            <h2 id="w-contact" className="font-semibold">3. Who to contact</h2>
            <p className="text-sm text-gray-600">Changes here stay on this ticket. The customer record isn’t changed.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={label}>Name *<input className={INPUT} value={form.contact_name} onChange={set('contact_name')} /></label>
              <label className={label}>Phone<input className={INPUT} value={form.contact_phone} onChange={set('contact_phone')} /></label>
              <label className={label}>Email<input className={INPUT} value={form.contact_email} onChange={set('contact_email')} /></label>
              <label className={label}>Where the equipment is<input className={INPUT} value={form.site_address} onChange={set('site_address')} /></label>
            </div>
          </section>

          <section aria-labelledby="w-files" className={card}>
            <h2 id="w-files" className="font-semibold">4. Photos, videos and documents</h2>
            {filesOff ? <p className="text-sm text-gray-600">{filesOff}. You can still create the ticket.</p> : (
              <>
                <p className="text-sm text-gray-600">Up to 300 MB each. They upload after the ticket is created.</p>
                {files.length > 0 && <ul className="divide-y text-sm" aria-label="Files to add">
                  {files.map((f, i) => (
                    <li key={i} className="flex items-center justify-between gap-2 py-2">
                      <span className="min-w-0 break-words">{f.name} <span className="text-gray-600">({formatBytes(f.size)})</span>
                        {fileProblem(f) && <span className="block text-red-700">{fileProblem(f)}. It won’t be added.</span>}
                      </span>
                      <button type="button" aria-label={`Remove ${f.name}`} className={SECONDARY} disabled={saving} onClick={() => setFiles((l) => l.filter((x) => x !== f))}>Remove</button>
                    </li>
                  ))}
                </ul>}
                <FileButton disabled={saving} onPick={(picked) => setFiles((l) => [...l, ...picked])} />
              </>
            )}
          </section>

          {error && <p role="alert" className="rounded border border-red-300 bg-white p-3 text-red-700">{error}</p>}
          <button type="submit" className={`${PRIMARY} w-full`} disabled={saving}>{saving ? 'Creating…' : 'Create ticket'}</button>
        </form>
      </div></main>
    </>
  );
}

export default blockWorkshop(NewTicketPage, 'New warranty ticket');
