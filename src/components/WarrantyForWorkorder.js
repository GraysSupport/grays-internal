import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { warrantyApi, statusChip } from '../utils/warranty';

// W1: warranty tickets on the workorder page. Renders nothing until the server says it is ready (migration 0030).
export default function WarrantyForWorkorder({ workorderId }) {
  const [tickets, setTickets] = useState(null);
  useEffect(() => {
    let live = true;
    warrantyApi('for-workorder', { params: { workorder_id: workorderId } })
      .then((d) => { if (live && d.ready) setTickets(d.tickets || []); })
      .catch(() => { /* the workorder page works without it */ });
    return () => { live = false; };
  }, [workorderId]);
  if (!tickets) return null;
  return (
    <section aria-label="Warranty tickets" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-white p-3 text-sm">
      <span className="font-semibold">Warranty</span>
      {tickets.map((t) => (
        <span key={t.ticket_id} className="flex items-center gap-2">
          <Link className="font-medium text-[#B50B1D] underline" to={`/warranty/${t.ticket_id}`}>{t.number}</Link>
          <span className="max-w-xs truncate">{t.title}</span>
          <span className={statusChip(t.status)}>{t.status}</span>
        </span>
      ))}
      <Link to={`/warranty/new?workorder=${workorderId}`} className="rounded-md border px-3 py-1 hover:bg-gray-50">Raise a ticket</Link>
    </section>
  );
}
