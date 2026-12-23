import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import BackButton from '../../components/backbutton';
import HomeButton from '../../components/homebutton';
import { blockWorkshop } from '../../components/WorkshopBlocked';
import { getStoredUser } from '../../utils/auth';
import { VIEWS, PRIMARY, SECONDARY, priorityChip, statusChip, shortDate, warrantyApi } from '../../utils/warranty';

// W4: superadmin only — are staff alerts on, and does the mailbox work?
function EmailAlerts() {
  const [off, setOff] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { warrantyApi('email').then((d) => setOff(d.off_because ?? null)).catch(() => {}); }, []);
  if (off === null) return null;
  const test = async () => {
    setBusy(true);
    try { const d = await warrantyApi('email', { method: 'POST', body: {} }); toast.success(`Test sent to ${d.to}`); } catch (e) { toast.error(e.message, { duration: 10000 }); }
    setBusy(false);
  };
  return (
    <p className="flex flex-wrap items-center gap-3 text-sm text-gray-600">
      Email alerts to staff: {off ? `off. ${off}.` : 'on.'}
      {!off && <button type="button" className={SECONDARY} disabled={busy} onClick={test}>Send me a test</button>}
    </p>
  );
}

function WarrantyListPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = VIEWS.some((v) => v.key === params.get('view')) ? params.get('view') : 'mine';
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [data, setData] = useState(null);
  const [counts, setCounts] = useState({});
  const [error, setError] = useState('');
  const isSuperadmin = getStoredUser()?.access === 'superadmin';

  useEffect(() => { const t = setTimeout(() => setSearched(query.trim()), 300); return () => clearTimeout(t); }, [query]);

  useEffect(() => { setData(null); }, [view, searched]); // never show one list's rows under another's tab
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    setError('');
    Promise.all([warrantyApi('list', { params: { view, q: searched } }), warrantyApi('counts')])
      .then(([list, c]) => { if (live) { setData(list); setCounts(c); } })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [view, searched, attempt]);

  const tickets = data?.tickets || [];
  const empty = searched ? 'No tickets match your search.'
    : { mine: 'No open tickets are assigned to you.', unassigned: 'Every open ticket has someone on it.', urgent: 'No urgent tickets.', open: 'No open tickets.', resolved: 'No resolved tickets yet.' }[view];

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2"><HomeButton /><BackButton /></div>
      <main className="min-h-screen bg-gray-50 p-4 pt-16 text-gray-900"><div className="mx-auto max-w-6xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Warranty &amp; service</h1>
          <Link to="/warranty/new" className={PRIMARY}>New ticket</Link>
        </header>
        {data?.ready === false ? <p className="rounded border bg-white p-4">Warranty tickets need database update 0030, which has not been applied yet.</p> : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div role="group" aria-label="Ticket lists" className="flex flex-wrap gap-1">
                {VIEWS.map((v) => (
                  <button
                    key={v.key} type="button" aria-pressed={!searched && view === v.key}
                    onClick={() => { setQuery(''); setSearched(''); setParams({ view: v.key }, { replace: true }); }}
                    className={`rounded-xl px-3 py-2 text-sm ${!searched && view === v.key ? 'bg-gray-200 font-semibold' : 'hover:bg-gray-100'}`}
                  >
                    {v.label}{v.count && counts[v.count] > 0 ? ` (${counts[v.count]})` : ''}
                  </button>
                ))}
              </div>
              <input
                type="search" aria-label="Search all tickets" placeholder="Search all tickets: number, invoice, customer, product, serial…"
                className="w-full rounded border bg-white p-2 sm:w-96" value={query} onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {error && (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded border border-red-300 bg-white p-3 text-red-700">
                {error}<button type="button" className={SECONDARY} onClick={reload}>Try again</button>
              </div>
            )}
            <div className="overflow-x-auto rounded-xl border bg-white">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-100 text-left text-gray-700"><tr>
                  {['Ticket', 'Importance', 'Issue', 'Customer', 'Status', 'Assigned to', 'Raised'].map((h) => <th key={h} className="p-3 font-semibold">{h}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {tickets.map((t) => (
                    <tr key={t.ticket_id} className="cursor-pointer align-top hover:bg-gray-50" onClick={() => navigate(`/warranty/${t.ticket_id}`)}>
                      <td className="p-3"><Link className="whitespace-nowrap font-medium text-[#B50B1D] underline" to={`/warranty/${t.ticket_id}`} onClick={(e) => e.stopPropagation()}>{t.number}</Link></td>
                      <td className="p-3"><span className={priorityChip(t.priority)}>{t.priority}</span></td>
                      <td className="p-3"><div className="font-medium">{t.title}</div><div className="text-gray-600">{t.items_text}</div></td>
                      <td className="p-3">{t.contact_name}{t.invoice && <div className="text-gray-600">Invoice {t.invoice}</div>}</td>
                      <td className="p-3"><span className={statusChip(t.status)}>{t.status}</span></td>
                      <td className="p-3">{t.assigned_name || <span className="text-gray-600">Nobody yet</span>}</td>
                      <td className="whitespace-nowrap p-3">{shortDate(t.created_at)}</td>
                    </tr>
                  ))}
                  {!tickets.length && <tr><td colSpan={7} className="p-6 text-center text-gray-600">{data ? empty : error ? '' : 'Loading…'}</td></tr>}
                </tbody>
              </table>
            </div>
            {data?.more && <p className="text-sm text-gray-600">Showing the first 300. Search to narrow it down.</p>}
            {isSuperadmin && <EmailAlerts />}
          </>
        )}
      </div></main>
    </>
  );
}

export default blockWorkshop(WarrantyListPage, 'Warranty & service');
