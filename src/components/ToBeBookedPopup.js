// src/components/ToBeBookedPopup.js — P43 (owner, 11 Dec 2026): one-time "Recently completed —
// to be booked" popup for superadmin + logistics. Completing a workorder puts its delivery here;
// opening a row marks it seen for THIS user only and it never pops up for them again.
// The server only answers superadmin / logistics; anyone else gets 403 and sees nothing.
import { useEffect, useState } from 'react';
import { identityHeaders } from '../utils/workshopAccess';
import {
  canShowToBeBookedPopup, markToBeBookedSeen, wasDismissed, rememberDismissed,
  formatItems, formatPlace, formatCompletedAt,
} from '../utils/toBeBookedPopup';

export default function ToBeBookedPopup({ onOpen, suppressed = false }) {
  const [rows, setRows] = useState([]);
  const [open, setOpen] = useState(true);
  const allowed = canShowToBeBookedPopup();

  useEffect(() => {
    if (!allowed) return undefined;
    let alive = true;
    (async () => {
      try {
        const r = await fetch('/api/delivery?resource=to-be-booked-popup', { headers: identityHeaders() });
        if (!r.ok) return;
        const data = await r.json();
        if (alive && Array.isArray(data?.rows)) setRows(data.rows);
      } catch {
        // Best-effort: the popup is a reminder, never a blocker.
      }
    })();
    return () => { alive = false; };
  }, [allowed]);

  // `suppressed`: the page has something more urgent open (e.g. the booking-text panel) — wait.
  if (!allowed || suppressed || !open || rows.length === 0 || wasDismissed(rows)) return null;

  const close = () => { rememberDismissed(rows); setOpen(false); };
  const openRow = (row) => {
    setOpen(false);
    markToBeBookedSeen({ deliveryId: row.delivery_id }); // best-effort; the workorder page marks too
    onOpen(row);
  };

  return (
    <div className="fixed inset-0 z-[2100] bg-black/40 flex items-center justify-center p-4" onMouseDown={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tbb-popup-title"
        className="w-full max-w-4xl rounded-xl bg-white shadow-lg border"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="border-b p-4 flex items-start justify-between gap-4">
          <div>
            <h2 id="tbb-popup-title" className="text-lg font-semibold">Recently completed — to be booked</h2>
            <p className="text-sm text-gray-600">
              These workorders were completed in the workshop and are waiting to be booked for delivery.
              Open each one to book it. Once you've opened one it won't show here again for you.
            </p>
          </div>
          <button className="rounded-md border px-3 py-1 text-sm hover:bg-gray-50" onClick={close}>
            Close
          </button>
        </div>

        <div className="p-4 max-h-[60vh] overflow-auto">
          <div className="overflow-x-auto rounded-lg border">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-100">
                <tr className="text-left text-xs font-semibold uppercase tracking-wider text-gray-600">
                  <th className="px-3 py-2 w-28">Invoice</th>
                  <th className="px-3 py-2">Customer</th>
                  <th className="px-3 py-2">Suburb / state</th>
                  <th className="px-3 py-2">Items</th>
                  <th className="px-3 py-2 w-32">Completed</th>
                  <th className="px-3 py-2 w-24">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((d) => (
                  <tr key={d.delivery_id} className="bg-white align-top">
                    <td className="px-3 py-2 text-sm font-medium">{d.invoice_id ?? '—'}</td>
                    <td className="px-3 py-2 text-sm">{d.customer_name ?? '—'}</td>
                    <td className="px-3 py-2 text-sm">
                      {formatPlace(d)}
                      {d.delivery_type === 'Customer Collect' && <span className="ml-1 text-xs text-gray-600">(Customer Collect)</span>}
                    </td>
                    <td className="px-3 py-2 text-sm">{formatItems(d.items)}</td>
                    <td className="px-3 py-2 text-xs text-gray-600">{formatCompletedAt(d.completed_at)}</td>
                    <td className="px-3 py-2 text-sm">
                      <button
                        className="rounded-md bg-[#B50B1D] px-3 py-1 text-white text-sm hover:bg-[#9a0918]"
                        aria-label={`Open ${d.invoice_id ?? `workorder ${d.workorder_id}`}`}
                        onClick={() => openRow(d)}
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
