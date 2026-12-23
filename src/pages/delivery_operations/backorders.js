import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import DeliveryTabs from '../../components/DeliveryTabs';
import { blockWorkshop } from '../../components/WorkshopBlocked';
import { identityHeaders } from '../../utils/workshopAccess';
import { placeText, sourceText } from '../../utils/backorder';

// P62 (owner, 23 Dec 2026): what is on backorder, where it is coming from and who it is for.
// Read-only: units are given out by the server the moment stock comes in, first placed first served.

function fmtDate(iso) {
  if (!iso) return '';
  const s = String(iso);
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00` : s);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}

function ComingFrom({ row }) {
  // P63: nothing tells the portal when an Other item comes in.
  if (row.is_custom) return <span className="text-gray-700">Not tracked in stock. Mark it as arrived on the workorder when it comes in.</span>;
  const covered = row.expected.reduce((s, e) => s + e.quantity, 0);
  const missing = Math.round((row.backorder_qty - covered) * 1000) / 1000;
  return (
    <ul className="space-y-1">
      {row.expected.map((e) => (
        <li key={e.collection_id}>
          {e.quantity} from <Link className="text-[#B50B1D] underline" to={`/delivery_operations/collections/${e.collection_id}`}>{e.name}</Link>
          <span className="text-gray-600"> ({e.status === 'Completed' ? 'arrived, stock not applied yet' : e.collection_date ? `collection ${fmtDate(e.collection_date)}` : 'no date yet'})</span>
        </li>
      ))}
      {row.supplier && missing > 0 && (
        <li>
          Supplier: {row.supplier.name}
          <span className="text-gray-600">{row.supplier.stock != null ? ` (${row.supplier.stock} in their stock)` : ''}{row.supplier.lead_time ? `, ${row.supplier.lead_time}` : ''}</span>
        </li>
      )}
      {!row.supplier && missing > 0 && <li className="text-amber-800">{row.expected.length ? `${missing} more: no collection has it yet` : 'No collection has it yet'}</li>}
    </ul>
  );
}

const WoLink = ({ row }) => (
  <>
    <Link className="font-medium text-[#B50B1D] underline" to={`/delivery_operations/workorder/${row.workorder_id}`}>#{row.invoice_id}</Link>
    <div className="text-gray-700">{row.customer_name || '—'}</div>
    <div className="text-gray-600">Sales: {row.salesperson}</div>
  </>
);
const Item = ({ row }) => (
  <>
    <div className="font-medium">{row.product_name}</div>
    <div className="font-mono text-gray-600">{row.is_custom ? 'Other item' : row.sku}</div>
  </>
);
const TH = 'p-3 text-left font-semibold';
const TD = 'p-3 align-top';

function BackordersPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const r = await fetch('/api/backorders', { headers: identityHeaders() });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || 'Could not load backorders');
      setData(d);
    } catch (e) {
      setError(e.message || 'Could not load backorders');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const match = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (r) => {
      const text = `${r.is_custom ? 'other item' : r.sku} ${r.product_name} ${r.invoice_id} ${r.customer_name || ''} ${r.salesperson} ${r.collection_name || ''} ${(r.expected || []).map((e) => e.name).join(' ')} ${(r.lot_numbers || []).join(' ')}`.toLowerCase();
      return words.every((w) => text.includes(w));
    };
  }, [query]);
  const waiting = (data?.waiting || []).filter(match);
  const allocated = (data?.allocated || []).filter(match);

  return (
    <div className="flex min-h-screen flex-col bg-gray-50 text-gray-900">
      <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 p-4">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold">Backorders</h1>
            <p className="text-sm text-gray-600">When stock comes in it goes to the first backorder placed for that product, automatically.</p>
          </div>
          <input
            type="search"
            aria-label="Search backorders"
            placeholder="Search product, invoice, customer…"
            className="w-full rounded border bg-white p-2 sm:w-72"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </header>

        {error && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded border border-red-300 bg-white p-3 text-red-700">
            {error}
            <button type="button" onClick={load} className="rounded border border-gray-300 px-3 py-1 text-sm text-gray-900 hover:bg-gray-50">Try again</button>
          </div>
        )}
        {!data && !error && <p className="text-gray-600">Loading backorders…</p>}
        {data && !data.ready && <p className="rounded border bg-white p-4 text-gray-700">Backorders need database update 0029, which has not been applied yet.</p>}

        {data?.ready && (
          <>
            <section aria-labelledby="bo-waiting" className="rounded-xl border bg-white">
              <h2 id="bo-waiting" className="border-b p-3 font-semibold">Waiting for stock ({waiting.length})</h2>
              {waiting.length ? (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-100 text-gray-700"><tr>
                      <th className={TH}>Item</th><th className={TH}>Still to come</th><th className={TH}>Coming from</th><th className={TH}>Allocated to</th><th className={TH}>Placed</th>
                    </tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {waiting.map((r) => (
                        <tr key={r.workorder_items_id}>
                          <td className={TD}><Item row={r} /></td>
                          <td className={TD}>{r.backorder_qty} of {r.quantity}</td>
                          <td className={TD}><ComingFrom row={r} /></td>
                          <td className={TD}><WoLink row={r} /></td>
                          <td className={`${TD} whitespace-nowrap`}>{r.position && <div className="font-medium">{placeText(r.position)}</div>}<div className="text-gray-600">{fmtDate(r.backordered_at)}{r.backordered_by ? ` by ${r.backordered_by}` : ''}</div></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="p-4 text-gray-600">{query ? 'Nothing waiting matches your search.' : 'Nothing is on backorder. Tick Backorder on a workorder item that isn’t in stock and it shows here.'}</p>}
            </section>

            <section aria-labelledby="bo-filled" className="rounded-xl border bg-white">
              <h2 id="bo-filled" className="border-b p-3 font-semibold">Came in and allocated, last 90 days ({allocated.length})</h2>
              {allocated.length ? (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-100 text-gray-700"><tr>
                      <th className={TH}>Item</th><th className={TH}>Quantity</th><th className={TH}>Came from</th><th className={TH}>Allocated to</th><th className={TH}>Date</th>
                    </tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {allocated.map((r) => (
                        <tr key={r.id}>
                          <td className={TD}><Item row={r} /></td>
                          <td className={TD}>{r.quantity}{r.still_owed > 0 && <div className="text-amber-800">{r.still_owed} still to come</div>}</td>
                          <td className={TD}>
                            {r.source === 'collection' && r.collection_id
                              ? <Link className="text-[#B50B1D] underline" to={`/delivery_operations/collections/${r.collection_id}`}>{sourceText(r)}</Link>
                              : sourceText(r)}
                            {r.lot_numbers?.length > 0 && <div className="font-mono text-gray-600">{r.lot_numbers.join(', ')}</div>}
                          </td>
                          <td className={TD}><WoLink row={r} /></td>
                          <td className={`${TD} whitespace-nowrap`}>{fmtDate(r.allocated_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="p-4 text-gray-600">{query ? 'Nothing allocated matches your search.' : 'No backorders have been filled yet.'}</p>}
            </section>
          </>
        )}
      </main>
      <DeliveryTabs />
    </div>
  );
}

// Same people who can create workorders: everyone except workshop logins.
export default blockWorkshop(BackordersPage, 'Backorders');
