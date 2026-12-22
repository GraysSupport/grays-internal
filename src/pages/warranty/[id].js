import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import { blockWorkshop } from '../../components/WorkshopBlocked';
import { COVERAGE, INPUT, PRIMARY, PRIORITIES, SECONDARY, STATUSES, dateTime, deliveredText, eventText, priorityChip, shortDate, statusChip, warrantyApi } from '../../utils/warranty';

const CARD = 'space-y-3 rounded-xl border bg-white p-4';
const LABEL = 'block space-y-1 text-sm font-medium';
const DETAILS = [['title', 'Short title'], ['description', 'Description'], ['contact_name', 'Contact name'], ['contact_phone', 'Phone'], ['contact_email', 'Email'], ['site_address', 'Where the equipment is'], ['invoice_ref', 'Invoice number']];

function TicketPage() {
  const { id } = useParams();
  const [ticket, setTicket] = useState(null);
  const [error, setError] = useState('');
  const [people, setPeople] = useState([]);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(null);       // the details form, while open
  const [serials, setSerials] = useState({});
  const [decision, setDecision] = useState({ coverage: 'Not decided', coverage_reason: '' });
  const [outcome, setOutcome] = useState('');
  const [reopen, setReopen] = useState(null);
  const [note, setNote] = useState({ kind: 'note', text: '' });

  // Fill the boxes from the server. `keep` leaves half-typed boxes alone when only something else was saved.
  const show = useCallback((t, keep = []) => {
    setTicket(t);
    if (!keep.includes('decision')) setDecision({ coverage: t.coverage, coverage_reason: t.coverage_reason || '' });
    if (!keep.includes('outcome')) setOutcome(t.resolution || '');
    if (!keep.includes('serials')) setSerials(Object.fromEntries(t.items.map((i) => [i.id, i.serial_number || ''])));
  }, []);
  const load = useCallback(async () => {
    setError('');
    try {
      const d = await warrantyApi('ticket', { params: { id } });
      if (d.ready === false) setError('Warranty tickets need database update 0030, which has not been applied yet.'); else show(d.ticket);
    } catch (e) { setError(e.message); }
  }, [id, show]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { warrantyApi('people').then((d) => setPeople(d.people || [])).catch(() => {}); }, []);

  if (!ticket) {
    return (
      <>
        <div className="fixed top-4 left-6 z-50 flex gap-2"><HomeButton /><BackButton /></div>
        <main className="p-6 pt-16">{error ? <p role="alert" className="text-red-700">{error}</p> : 'Loading…'}</main>
      </>
    );
  }

  const resolved = ticket.status === 'Resolved';
  const decisionDirty = decision.coverage !== ticket.coverage || decision.coverage_reason !== (ticket.coverage_reason || '');
  const outcomeDirty = outcome !== (ticket.resolution || '');
  const serialsDirty = ticket.items.some((i) => (serials[i.id] || '') !== (i.serial_number || ''));
  const typedElsewhere = (mine) => [decisionDirty && 'decision', outcomeDirty && 'outcome', serialsDirty && 'serials'].filter((x) => x && !mine.includes(x));

  const run = async (fn, mine = [], done = 'Saved') => {
    if (busy) return false;
    setBusy(true);
    try {
      const { ticket: t } = await fn();
      show(t, typedElsewhere(mine));
      toast.success(done);
      return true;
    } catch (e) {
      toast.error(e.message, { duration: 7000 });
      return false;
    } finally { setBusy(false); }
  };
  const save = (changes, mine, done, items) => run(() => warrantyApi('ticket', { method: 'PATCH', params: { id }, body: { version: ticket.version, changes, ...(items ? { items } : {}) } }), mine, done);
  // Resolving sends what is typed in both boxes, so nobody has to save them one by one first.
  const resolve = () => save({ status: 'Resolved', resolution: outcome, ...(decisionDirty ? decision : {}) }, ['decision', 'outcome'], `${ticket.number} resolved`);
  const names = Object.fromEntries(people.map((p) => [p.id, p.name]));

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2"><HomeButton /><BackButton /></div>
      <main className="mx-auto min-h-screen max-w-6xl space-y-4 bg-gray-50 p-4 pt-16 text-gray-900">
        <header className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">{ticket.number}</span>
            <span className={priorityChip(ticket.priority)}>{ticket.priority}</span>
            <span className={statusChip(ticket.status)}>{ticket.status}</span>
            <span className="text-gray-600">Raised {shortDate(ticket.created_at)} by {ticket.created_name || ticket.created_by}</span>
          </div>
          <h1 className="break-words text-2xl font-semibold">{ticket.title}</h1>
        </header>

        <div className="grid items-start gap-4 lg:grid-cols-[3fr_2fr]">
          <div className="space-y-4">
            <section aria-label="Working this ticket" className={CARD}>
              {resolved ? (
                <>
                  <p>Resolved {shortDate(ticket.resolved_at)} by {names[ticket.resolved_by] || ticket.resolved_by}.</p>
                  {reopen === null ? <button type="button" className={SECONDARY} onClick={() => setReopen('')}>Reopen ticket</button> : (
                    <div className="space-y-2">
                      <label className={LABEL}>Why is it being reopened?<textarea rows={2} className={INPUT} value={reopen} onChange={(e) => setReopen(e.target.value)} /></label>
                      <button type="button" className={PRIMARY} disabled={busy} onClick={async () => { if (await save({ status: 'In progress', reopen_reason: reopen }, [], 'Reopened')) setReopen(null); }}>Reopen</button>{' '}
                      <button type="button" className={SECONDARY} onClick={() => setReopen(null)}>Keep it resolved</button>
                    </div>
                  )}
                </>
              ) : (
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className={LABEL}>Assigned to
                    <select className={INPUT} disabled={busy} value={ticket.assigned_to || ''} onChange={(e) => save({ assigned_to: e.target.value || null })}>
                      <option value="">Nobody yet</option>
                      {ticket.assigned_to && !names[ticket.assigned_to] && <option value={ticket.assigned_to}>{ticket.assigned_name || ticket.assigned_to}</option>}
                      {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </label>
                  <label className={LABEL}>Status
                    <select className={INPUT} disabled={busy} value={ticket.status} onChange={(e) => save({ status: e.target.value })}>
                      {STATUSES.filter((s) => s !== 'Resolved' && (s !== 'New' || ticket.status === 'New')).map((s) => <option key={s}>{s}</option>)}
                    </select>
                  </label>
                  <label className={LABEL}>Importance
                    <select className={INPUT} disabled={busy} value={ticket.priority} onChange={(e) => save({ priority: e.target.value })}>{PRIORITIES.map((p) => <option key={p}>{p}</option>)}</select>
                  </label>
                </div>
              )}
            </section>

            <section aria-labelledby="t-issue" className={CARD}>
              <div className="flex items-center justify-between gap-2">
                <h2 id="t-issue" className="font-semibold">The issue</h2>
                {!resolved && !edit && <button type="button" className={SECONDARY} onClick={() => setEdit(Object.fromEntries(DETAILS.map(([k]) => [k, ticket[k] || ''])))}>Edit details</button>}
              </div>
              {edit ? (
                <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await save(edit)) setEdit(null); }}>
                  {DETAILS.filter(([k]) => k !== 'invoice_ref' || !ticket.workorder_id).map(([k, text]) => (
                    <label key={k} className={LABEL}>{text}
                      {k === 'description' ? <textarea rows={6} className={INPUT} value={edit[k]} onChange={(e) => setEdit((f) => ({ ...f, [k]: e.target.value }))} />
                        : <input className={INPUT} maxLength={k === 'title' ? 120 : undefined} value={edit[k]} onChange={(e) => setEdit((f) => ({ ...f, [k]: e.target.value }))} />}
                    </label>
                  ))}
                  <button type="submit" className={PRIMARY} disabled={busy}>Save details</button>{' '}
                  <button type="button" className={SECONDARY} onClick={() => setEdit(null)}>Cancel</button>
                </form>
              ) : (
                <>
                  <p className="whitespace-pre-wrap break-words">{ticket.description}</p>
                  <dl className="grid gap-x-4 gap-y-2 border-t pt-3 text-sm sm:grid-cols-2">
                    <div><dt className="text-gray-600">Contact</dt><dd>{ticket.contact_name}</dd></div>
                    <div><dt className="text-gray-600">Phone</dt><dd>{ticket.contact_phone ? <a className="underline" href={`tel:${ticket.contact_phone.replace(/[^\d+]/g, '')}`}>{ticket.contact_phone}</a> : '—'}</dd></div>
                    <div><dt className="text-gray-600">Email</dt><dd className="break-words">{ticket.contact_email ? <a className="underline" href={`mailto:${ticket.contact_email}`}>{ticket.contact_email}</a> : '—'}</dd></div>
                    <div><dt className="text-gray-600">Where the equipment is</dt><dd>{ticket.site_address || '—'}</dd></div>
                  </dl>
                </>
              )}
            </section>

            <section aria-labelledby="t-items" className={CARD}>
              <h2 id="t-items" className="font-semibold">Equipment</h2>
              <p className="text-sm text-gray-600">
                {ticket.workorder_id
                  ? <><Link className="text-[#B50B1D] underline" to={`/delivery_operations/workorder/${ticket.workorder_id}`}>Invoice {ticket.invoice}</Link>, sold {shortDate(ticket.sale_date)} by {ticket.salesperson}. {deliveredText(ticket.deliveries)}.</>
                  : `Not linked to an order in the portal${ticket.invoice ? ` (invoice ${ticket.invoice})` : ''}.`}
              </p>
              {ticket.items.map((i) => (
                <div key={i.id} className="grid gap-2 border-t pt-3 text-sm sm:grid-cols-2">
                  <div>
                    <div className="font-medium">{i.quantity} × {i.name}{i.condition ? ` (${i.condition})` : ''}</div>
                    <div className="text-gray-600">{[i.sku, i.lot_numbers.length && `Lot ${i.lot_numbers.join(', ')}`].filter(Boolean).join(' · ')}</div>
                  </div>
                  <label className={LABEL}>Serial number
                    <input className={INPUT} disabled={resolved} value={serials[i.id] || ''} onChange={(e) => setSerials((s) => ({ ...s, [i.id]: e.target.value }))} placeholder="Not recorded" />
                  </label>
                </div>
              ))}
              {serialsDirty && !resolved && <button type="button" className={SECONDARY} disabled={busy} onClick={() => save({}, ['serials'], 'Saved', ticket.items.map((i) => ({ id: i.id, serial_number: serials[i.id] })))}>Save serial numbers</button>}
            </section>

            <section aria-labelledby="t-decision" className={CARD}>
              <h2 id="t-decision" className="font-semibold">Warranty decision and outcome</h2>
              <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
                <label className={LABEL}>Decision
                  <select className={INPUT} disabled={resolved} value={decision.coverage} onChange={(e) => setDecision((d) => ({ ...d, coverage: e.target.value }))}>{COVERAGE.map((c) => <option key={c}>{c}</option>)}</select>
                </label>
                {decision.coverage !== 'Not decided' && (
                  <label className={LABEL}>Reason *<input className={INPUT} disabled={resolved} value={decision.coverage_reason} onChange={(e) => setDecision((d) => ({ ...d, coverage_reason: e.target.value }))} /></label>
                )}
              </div>
              {decisionDirty && !resolved && <button type="button" className={SECONDARY} disabled={busy} onClick={() => save(decision, ['decision'])}>Save decision</button>}
              <label className={LABEL}>What was the outcome?
                <textarea rows={3} className={INPUT} disabled={resolved} value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="Belt replaced on site, customer happy" />
              </label>
              {!resolved && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={PRIMARY} disabled={busy} onClick={resolve}>Mark as resolved</button>
                  {outcomeDirty && <button type="button" className={SECONDARY} disabled={busy} onClick={() => save({ resolution: outcome }, ['outcome'])}>Save outcome for now</button>}
                </div>
              )}
            </section>
          </div>

          <section aria-labelledby="t-history" className={CARD}>
            <h2 id="t-history" className="font-semibold">History</h2>
            <form
              className="space-y-2"
              onSubmit={async (e) => {
                e.preventDefault();
                if (await run(() => warrantyApi('note', { method: 'POST', params: { id }, body: note }), [], 'Added')) setNote((n) => ({ ...n, text: '' }));
              }}
            >
              <label className="sr-only" htmlFor="t-kind">Type</label>
              <select id="t-kind" className="rounded border bg-white p-2 text-sm" value={note.kind} onChange={(e) => setNote((n) => ({ ...n, kind: e.target.value }))}>
                <option value="note">Note</option><option value="call">Phone call</option><option value="email">Email</option>
              </select>
              <textarea aria-label="Add to the history" rows={3} className={INPUT} value={note.text} onChange={(e) => setNote((n) => ({ ...n, text: e.target.value }))} placeholder="Called the customer, sending photos tomorrow" />
              <button type="submit" className={SECONDARY} disabled={busy || !note.text.trim()}>Add to history</button>
            </form>
            <ol className="divide-y">
              {ticket.events.map((e) => {
                const t = eventText(e, (who) => names[who] || who);
                return (
                  <li key={e.id} className="py-3 text-sm">
                    <div className="font-medium">{t.title}</div>
                    {t.body && <p className="whitespace-pre-wrap break-words">{t.body}</p>}
                    <div className="text-gray-600">{e.user_name || e.user_id}, {dateTime(e.created_at)}</div>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>
      </main>
    </>
  );
}

export default blockWorkshop(TicketPage, 'Warranty ticket');
