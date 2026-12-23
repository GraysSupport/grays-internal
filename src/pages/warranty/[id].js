import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import { blockWorkshop } from '../../components/WorkshopBlocked';
import WarrantyFiles from '../../components/WarrantyFiles';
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
  const [editing, setEditing] = useState(false); // the details form
  // Everything typed but not saved: field → { base: what it was when typing began, value }. A save elsewhere on
  // the page never touches these, and the server refuses a save whose base is out of date.
  const [drafts, setDrafts] = useState({});
  const [theirs, setTheirs] = useState({}); // fields someone else changed under us → what is saved now
  const [reopen, setReopen] = useState(null);
  const [note, setNote] = useState({ kind: 'note', text: '' });

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await warrantyApi('ticket', { params: { id } });
      if (d.ready === false) setError('Warranty tickets need database update 0030, which has not been applied yet.'); else setTicket(d.ticket);
    } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  // A file was added or deleted: bring in its history entry. What is being typed is kept, and a reply that is older
  // than a save made meanwhile is ignored.
  const refresh = useCallback(async () => {
    try {
      const { ticket: t } = await warrantyApi('ticket', { params: { id } });
      if (t) setTicket((now) => (now && now.ticket_id === t.ticket_id && now.updated_at > t.updated_at ? now : t));
    } catch { /* the file is saved; its history entry shows next time */ }
  }, [id]);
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
  const current = (t, f) => (f.startsWith('serial:') ? t.items.find((i) => `serial:${i.id}` === f)?.serial_number : t[f]) || '';
  const val = (f) => (resolved ? current(ticket, f) : drafts[f]?.value ?? current(ticket, f)); // a resolved ticket shows only what is saved
  const type = (f) => (e) => {
    const { value } = e.target;
    setDrafts((d) => {
      const base = d[f]?.base ?? current(ticket, f);
      const { [f]: _old, ...rest } = d;
      return value === base ? rest : { ...rest, [f]: { base, value } };
    });
  };
  const dirty = (...fields) => fields.some((f) => drafts[f]);
  const forget = (fields) => setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([f]) => !fields.includes(f))));

  const run = async (fn, done = 'Saved', onDone) => {
    if (busy) return;
    setBusy(true);
    try {
      const { ticket: t } = await fn();
      onDone?.(t);
      if (t) setTicket(t); else await load();
      toast.success(done);
    } catch (e) {
      // Someone else changed the same field: show theirs, keep what was typed, and let Save replace it knowingly.
      if (e.ticket) {
        setTicket(e.ticket);
        // Only the fields we were told about: any other clash must still be refused when it is saved.
        const told = e.clash || [];
        setTheirs(Object.fromEntries(told.map((f) => [f, current(e.ticket, f)])));
        setDrafts((d) => Object.fromEntries(Object.entries(d).map(([f, x]) => [f, told.includes(f) ? { ...x, base: current(e.ticket, f) } : x]).filter(([, x]) => x.value !== x.base)));
      }
      toast.error(e.message, { duration: 9000 });
    } finally { setBusy(false); }
  };
  /** Save what has been typed in `fields`, plus any fixed `extra` changes. */
  const save = (fields, { extra = {}, done, after } = {}) => {
    const sent = Object.fromEntries(fields.filter((f) => drafts[f]).map((f) => [f, drafts[f]]));
    const plain = Object.entries(sent).filter(([f]) => !f.startsWith('serial:'));
    const items = Object.entries(sent).filter(([f]) => f.startsWith('serial:')).map(([f, x]) => ({ id: Number(f.slice(7)), serial_number: x.value, expected: x.base }));
    const body = {
      changes: { ...Object.fromEntries(plain.map(([f, x]) => [f, x.value])), ...extra },
      expected: { ...Object.fromEntries(Object.keys(extra).map((f) => [f, ticket[f] ?? null])), ...Object.fromEntries(plain.map(([f, x]) => [f, x.base])) },
      ...(items.length ? { items } : {}),
    };
    return run(() => warrantyApi('ticket', { method: 'PATCH', params: { id }, body }), done, (t) => {
      // Saved boxes are clean again, unless more was typed while the save was running.
      setDrafts((d) => Object.fromEntries(Object.entries(d).flatMap(([f, x]) => {
        if (!sent[f]) return [[f, x]];
        return x.value === sent[f].value ? [] : [[f, { base: t ? current(t, f) : sent[f].value, value: x.value }]];
      })));
      after?.();
    });
  };
  const theirsNote = (f) => (drafts[f] && f in theirs ? <span className="block font-normal text-amber-800">Now saved as: {theirs[f] || 'blank'}. Saving replaces it.</span> : null);
  const WORK = ['assigned_to', 'status', 'priority'];
  const DETAIL_FIELDS = DETAILS.map(([k]) => k);
  const SERIALS = ticket.items.map((i) => `serial:${i.id}`);
  const DECISION = ['coverage', 'coverage_reason'];
  const names = Object.fromEntries(people.map((p) => [p.id, p.name]));

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2"><HomeButton /><BackButton /></div>
      <main className="min-h-screen bg-gray-50 p-4 pt-16 text-gray-900"><div className="mx-auto max-w-6xl space-y-4">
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
                  {Object.keys(drafts).length > 0 && (
                    <div role="alert" className="space-y-1 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
                      <p className="font-medium">Someone else resolved this ticket. What you had typed was not saved:</p>
                      {Object.entries(drafts).map(([f, x]) => <p key={f} className="whitespace-pre-wrap break-words">{x.value || 'blank'}</p>)}
                      <button type="button" className="underline" onClick={() => setDrafts({})}>Discard</button>
                    </div>
                  )}
                  {reopen === null ? <button type="button" className={SECONDARY} onClick={() => setReopen('')}>Reopen ticket</button> : (
                    <div className="space-y-2">
                      <label className={LABEL}>Why is it being reopened?<textarea rows={2} className={INPUT} value={reopen} onChange={(e) => setReopen(e.target.value)} /></label>
                      <button type="button" className={PRIMARY} disabled={busy} onClick={() => save([], { extra: { status: 'In progress', reopen_reason: reopen }, done: 'Reopened', after: () => setReopen(null) })}>Reopen</button>{' '}
                      <button type="button" className={SECONDARY} onClick={() => setReopen(null)}>Keep it resolved</button>
                    </div>
                  )}
                </>
              ) : (
                <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className={LABEL}>Assigned to
                    <select className={INPUT} value={val('assigned_to')} onChange={type('assigned_to')}>
                      <option value="">Nobody yet</option>
                      {ticket.assigned_to && !names[ticket.assigned_to] && <option value={ticket.assigned_to}>{ticket.assigned_name || ticket.assigned_to}</option>}
                      {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    {theirsNote('assigned_to')}
                  </label>
                  <label className={LABEL}>Status
                    <select className={INPUT} value={val('status')} onChange={type('status')}>
                      {STATUSES.filter((s) => s !== 'Resolved' && (s !== 'New' || ticket.status === 'New')).map((s) => <option key={s}>{s}</option>)}
                    </select>
                    {theirsNote('status')}
                  </label>
                  <label className={LABEL}>Importance
                    <select className={INPUT} value={val('priority')} onChange={type('priority')}>{PRIORITIES.map((p) => <option key={p}>{p}</option>)}</select>
                    {theirsNote('priority')}
                  </label>
                </div>
                {dirty(...WORK) && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={PRIMARY} disabled={busy} onClick={() => save(WORK)}>Save changes</button>
                    <button type="button" className={SECONDARY} onClick={() => forget(WORK)}>Undo</button>
                  </div>
                )}
                </>
              )}
            </section>

            <section aria-labelledby="t-issue" className={CARD}>
              <div className="flex items-center justify-between gap-2">
                <h2 id="t-issue" className="font-semibold">The issue</h2>
                {!resolved && !editing && <button type="button" className={SECONDARY} onClick={() => setEditing(true)}>Edit details</button>}
              </div>
              {editing && !resolved ? (
                <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (dirty(...DETAIL_FIELDS)) save(DETAIL_FIELDS, { after: () => setEditing(false) }); else setEditing(false); }}>
                  {DETAILS.filter(([k]) => k !== 'invoice_ref' || !ticket.workorder_id).map(([k, text]) => (
                    <label key={k} className={LABEL}>{text}
                      {k === 'description' ? <textarea rows={6} className={INPUT} value={val(k)} onChange={type(k)} />
                        : <input className={INPUT} maxLength={k === 'title' ? 120 : undefined} value={val(k)} onChange={type(k)} />}
                      {theirsNote(k)}
                    </label>
                  ))}
                  <button type="submit" className={PRIMARY} disabled={busy}>Save details</button>{' '}
                  <button type="button" className={SECONDARY} onClick={() => { forget(DETAIL_FIELDS); setEditing(false); }}>Cancel</button>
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
                    <input className={INPUT} disabled={resolved} value={val(`serial:${i.id}`)} onChange={type(`serial:${i.id}`)} placeholder="Not recorded" />
                    {theirsNote(`serial:${i.id}`)}
                  </label>
                </div>
              ))}
              {dirty(...SERIALS) && !resolved && <button type="button" className={SECONDARY} disabled={busy} onClick={() => save(SERIALS)}>Save serial numbers</button>}
            </section>

            <WarrantyFiles key={ticket.ticket_id} ticketId={ticket.ticket_id} onChanged={refresh} />

            <section aria-labelledby="t-decision" className={CARD}>
              <h2 id="t-decision" className="font-semibold">Warranty decision and outcome</h2>
              <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
                <label className={LABEL}>Decision
                  <select className={INPUT} disabled={resolved} value={val('coverage')} onChange={type('coverage')}>{COVERAGE.map((c) => <option key={c}>{c}</option>)}</select>
                  {theirsNote('coverage')}
                </label>
                {val('coverage') !== 'Not decided' && (
                  <label className={LABEL}>Reason *<input className={INPUT} disabled={resolved} value={val('coverage_reason')} onChange={type('coverage_reason')} />{theirsNote('coverage_reason')}</label>
                )}
              </div>
              {dirty(...DECISION) && !resolved && <button type="button" className={SECONDARY} disabled={busy} onClick={() => save(DECISION)}>Save decision</button>}
              <label className={LABEL}>What was the outcome?
                <textarea rows={3} className={INPUT} disabled={resolved} value={val('resolution')} onChange={type('resolution')} placeholder="Belt replaced on site, customer happy" />
                {theirsNote('resolution')}
              </label>
              {!resolved && (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={PRIMARY} disabled={busy} onClick={() => {
                    if (dirty(...WORK, ...DETAIL_FIELDS)) { toast.error('Save or undo your other changes on this ticket first', { duration: 7000 }); return; }
                    save([...DECISION, 'resolution', ...SERIALS], { extra: { status: 'Resolved' }, done: `${ticket.number} resolved` });
                  }}>Mark as resolved</button>
                  {dirty('resolution') && <button type="button" className={SECONDARY} disabled={busy} onClick={() => save(['resolution'])}>Save outcome for now</button>}
                </div>
              )}
            </section>
          </div>

          <section aria-labelledby="t-history" className={CARD}>
            <h2 id="t-history" className="font-semibold">History</h2>
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                const sent = note;
                run(() => warrantyApi('note', { method: 'POST', params: { id }, body: sent }), 'Added', () => setNote((n) => (n.text === sent.text ? { ...n, text: '' } : n)));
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
      </div></main>
    </>
  );
}

export default blockWorkshop(TicketPage, 'Warranty ticket');
