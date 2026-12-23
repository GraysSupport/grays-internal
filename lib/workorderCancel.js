// lib/workorderCancel.js — G23 (owner, 30 Oct 2026): cancelling and reopening a workorder.
//
// Owner decisions:
//  • Cancelling cancels every live item (status 'Canceled', the existing item spelling), returns
//    its stock (custom items hold none) and frees any lot assigned to it (back to In Stock,
//    unlinked). Each item remembers its status in workorder_items.status_before_cancel.
//  • Reopening (Cancelled → Work Ordered) puts those items back and takes the stock again.
//    Items removed BEFORE the cancel have no marker and stay removed. Freed lots are not
//    re-assigned automatically — the log says so.
//  • Only superadmin / admin / logistics / sales may cancel or reopen (JWT roles, server-side).
//  • A workorder that already has a delivery cannot be cancelled until the delivery is removed;
//    a Completed one must be set back to Work Ordered first (handler). The caller holds the
//    workorder row lock (SELECT … FOR UPDATE) for the whole save.
// Both run inside the caller's transaction; a refusal throws CancelRefused (caller rolls back).

export const CANCELLED = 'Cancelled';
export const WORKORDER_CANCEL_ROLES = ['superadmin', 'admin', 'logistics', 'sales'];

export class CancelRefused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function cancelWorkorder(client, { id, actorId, logEvent, adjustProductStock, hasBackorders = false }) {
  const delivery = await client.query(`SELECT delivery_id FROM delivery WHERE workorder_id = $1 LIMIT 1`, [id]);
  if (delivery.rowCount) {
    throw new CancelRefused(409, 'This workorder already has a delivery, so it cannot be cancelled here — the delivery has to be removed first (ask a superadmin)');
  }

  const { rows: live } = await client.query(
    `SELECT workorder_items_id, product_id, quantity, is_custom, status${hasBackorders ? ', backorder_qty, backordered_at' : ''}
       FROM workorder_items WHERE workorder_id = $1 AND status <> 'Canceled'
      ORDER BY workorder_items_id FOR UPDATE`,
    [id]
  );
  const itemIds = live.map((r) => Number(r.workorder_items_id));
  for (const row of live) {
    row.backordered = row.backordered_at != null; // P62: units still on backorder were never taken
    if (row.backordered) row.quantity = Number(row.quantity) - Number(row.backorder_qty || 0);
    if (!row.is_custom && Number(row.quantity) !== 0) await adjustProductStock(client, row.product_id, +Number(row.quantity));
  }

  if (itemIds.length) {
    await client.query(
      `UPDATE workorder_items SET status_before_cancel = status, status = 'Canceled' WHERE workorder_items_id = ANY($1::int[])`,
      [itemIds]
    );
    for (const itemId of itemIds) {
      await logEvent(client, { workorder_id: id, workorder_items_id: itemId, event_type: 'ITEM_STATUS_CHANGED', user_id: actorId, item_status: 'Canceled' });
    }
  }
  // Every lot still assigned to ANY item of this workorder — including items removed before the cancel.
  const lots = await client.query(
    `UPDATE product_lots SET status = 'In Stock', workorder_items_id = NULL, updated_at = NOW()
      WHERE workorder_items_id IN (SELECT workorder_items_id FROM workorder_items WHERE workorder_id = $1)
        AND status = 'Assigned'
      RETURNING lot_number`,
    [id]
  );
  const lotNumbers = lots.rows.map((r) => r.lot_number);

  await client.query(`UPDATE workorder SET status = 'Cancelled' WHERE workorder_id = $1`, [id]);
  const parts = [`Workorder cancelled — ${itemIds.length} item(s) cancelled and their stock returned`];
  if (lotNumbers.length) parts.push(`lot(s) back in stock: ${lotNumbers.join(', ')}`);
  await logEvent(client, { workorder_id: id, event_type: 'WORKORDER_STATUS_CHANGED', user_id: actorId, notes_log: `${parts.join('; ')}.` });
  // G25e1: the cancelled items, so the caller can put them back on the website.
  const cancelledItems = live.map((r) => ({ workorder_items_id: r.workorder_items_id, product_id: r.product_id, quantity: r.quantity, is_custom: !!r.is_custom, ...(r.backordered ? { backordered: true } : {}) }));
  return { items: itemIds.length, lots: lotNumbers, cancelledItems };
}

export async function reopenCancelledWorkorder(client, { id, actorId, logEvent, adjustProductStock, hasBackorders = false }) {
  const { rows: back } = await client.query(
    `SELECT workorder_items_id, product_id, quantity, is_custom, status_before_cancel${hasBackorders ? ', backordered_at' : ''}
       FROM workorder_items WHERE workorder_id = $1 AND status = 'Canceled' AND status_before_cancel IS NOT NULL
      ORDER BY workorder_items_id FOR UPDATE`,
    [id]
  );
  // Throws "Insufficient stock …" when a machine went elsewhere meanwhile; the caller answers 409.
  // P62: a backordered line takes nothing here — it goes back in the queue, owing everything.
  const queued = back.filter((r) => r.backordered_at != null && !r.is_custom); // P63: an Other item keeps what it still owes
  for (const row of back) {
    if (!row.is_custom && !queued.includes(row)) await adjustProductStock(client, row.product_id, -Number(row.quantity));
  }
  const itemIds = back.map((r) => Number(r.workorder_items_id));
  if (itemIds.length) {
    await client.query(
      `UPDATE workorder_items SET status = status_before_cancel, status_before_cancel = NULL WHERE workorder_items_id = ANY($1::int[])`,
      [itemIds]
    );
    for (const row of back) {
      await logEvent(client, { workorder_id: id, workorder_items_id: Number(row.workorder_items_id), event_type: 'ITEM_STATUS_CHANGED', user_id: actorId, item_status: queued.includes(row) ? 'Not in Workshop' : row.status_before_cancel });
    }
  }
  const requeuedIds = queued.map((r) => Number(r.workorder_items_id));
  await client.query(`UPDATE workorder SET status = 'Work Ordered' WHERE workorder_id = $1`, [id]);
  await logEvent(client, {
    workorder_id: id, event_type: 'WORKORDER_STATUS_CHANGED', user_id: actorId,
    notes_log: `Workorder reopened from Cancelled — ${itemIds.length} item(s) restored and their stock taken again${queued.length ? ` (${queued.length} back on the backorder list)` : ''}. Lots freed at the cancel are not re-assigned; assign them again if needed.`,
  });
  // G25e1 (E-D4): the restored items, so the caller can take them off the website again.
  const restoredItems = back.map((r) => ({ workorder_items_id: r.workorder_items_id, product_id: r.product_id, quantity: r.quantity, is_custom: !!r.is_custom }))
    .filter((r) => !requeuedIds.includes(Number(r.workorder_items_id))); // P62
  return { items: itemIds.length, restoredItems, requeuedIds, requeued: queued.map((r) => ({ workorder_items_id: Number(r.workorder_items_id), product_id: r.product_id })) };
}
