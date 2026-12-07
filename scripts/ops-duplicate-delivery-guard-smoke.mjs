// scripts/ops-duplicate-delivery-guard-smoke.mjs — P8 (owner-approved 8 Dec 2026).
//
// Bug: on a workorder that is already Completed, moving an item off Completed and back
// re-ran the "items just all completed" transition and INSERTed a SECOND 'To Be Booked'
// delivery (delivery.workorder_id has no unique constraint). G17 blocked it for workshop
// logins only; office logins could still trigger it.
//
// Rule now: the handler creates a delivery on completion ONLY when the workorder has no
// delivery that is still open (To Be Booked / Booked for Delivery). A workorder whose
// earlier deliveries are all Delivery Completed can still get a new one — prod has 8
// workorders with two completed deliveries weeks apart (genuine split deliveries, e.g. an
// item added after the first trip), and that must keep working.
//
//   node scripts/ops-duplicate-delivery-guard-smoke.mjs

import handler from '../lib/handlers/workorder.js';

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

// pg-shaped fake that records every statement. `deliveries` = existing delivery rows for
// the workorder (only their status matters).
function fakeClient({ workorder, before, after, deliveries }) {
  const log = [];
  const guardCalls = [];
  let countCalls = 0;
  const client = {
    log,
    guardCalls,
    released: false,
    async query(sql, params) {
      const text = String(sql);
      log.push({ sql: text.replace(/\s+/g, ' ').trim(), params });
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i.test(text)) return { rows: [], rowCount: 0 };
      if (/SELECT access FROM users/i.test(text)) return { rows: [{ access: 'admin' }], rowCount: 1 };
      if (/SELECT \* FROM workorder WHERE workorder_id/i.test(text)) return { rows: [workorder], rowCount: 1 };
      if (/COUNT\(\*\) FILTER \(WHERE status = 'Completed'\)/i.test(text)) {
        countCalls += 1;
        const c = countCalls === 1 ? before : after;
        return { rows: [{ done: String(c.done), total: String(c.total) }], rowCount: 1 };
      }
      if (/SELECT status FROM workorder WHERE workorder_id/i.test(text)) {
        return { rows: [{ status: workorder.status }], rowCount: 1 };
      }
      // The P8 guard. Honoured only in its exact NULL-safe form, so flipping the operator
      // (to = or a NULL-unsafe <>) is caught: any other shape answers "no rows".
      if (/FROM delivery\b/i.test(text) && !/INSERT/i.test(text)) {
        guardCalls.push(params);
        if (!/delivery_status IS DISTINCT FROM 'Delivery Completed'/i.test(text)) return { rows: [], rowCount: 0 };
        const open = deliveries.filter((d) => d.delivery_status !== 'Delivery Completed');
        return { rows: open.map((d, i) => ({ delivery_id: i + 1 })), rowCount: open.length };
      }
      // The item being moved back to Completed (the update loop reads it first).
      if (/FROM workorder_items\s+WHERE workorder_items_id = \$1 AND workorder_id = \$2/i.test(text)) {
        return { rows: [{ workorder_items_id: 9, status: 'In Workshop', technician_id: 'TA', in_workshop: true,
          product_id: 'SKU-1', quantity: 1, item_sn: null, selling_price: null, is_custom: false }], rowCount: 1 };
      }
      if (/WITH base AS/i.test(text)) return { rows: [{ workorder_id: workorder.workorder_id }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() { client.released = true; },
  };
  return client;
}

function fakeRes() {
  const res = { statusCode: null, payload: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (p) => { res.payload = p; return res; };
  res.end = () => res;
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}

const WO = {
  workorder_id: 41, invoice_id: 'INV-41', customer_id: 7, status: 'Completed',
  outstanding_balance: 0, delivery_state: 'VIC', delivery_suburb: 'Altona North',
  delivery_charged: 150, notes: null, delivery_type: 'Standard', free_delivery: false,
  cash_to_removalist: false, installation_cost: null,
};

const deliveryInserts = (c) => c.log.filter((q) => /INSERT INTO delivery/i.test(q.sql));
const events = (c) => c.log.filter((q) => /INSERT INTO workorder_logs/i.test(q.sql)).map((q) => q.params[2]);

// An office (admin) login puts the item back to Completed on a workorder whose items were
// 1 of 2 done before this request and 2 of 2 after — the "transition" the bug re-ran.
async function reComplete({ deliveries, status = 'Completed', explicit = false, before = { done: 1, total: 2 } }) {
  const client = fakeClient({
    workorder: { ...WO, status }, before, after: { done: 2, total: 2 }, deliveries,
  });
  const req = {
    method: 'PUT', query: { id: '41' },
    body: explicit ? { status: 'Completed' } : { items: [{ workorder_items_id: 9, status: 'Completed' }] },
    headers: { 'x-user-id': 'GA' },
  };
  const res = fakeRes();
  await handler(req, res, [], { getClient: async () => client });
  return { client, res };
}

console.log('P8 duplicate To-Be-Booked delivery guard — no DB, no network\n');

{
  const { client, res } = await reComplete({ deliveries: [{ delivery_status: 'To Be Booked' }] });
  check('open To Be Booked delivery: the save still succeeds', res.statusCode === 200, String(res.statusCode));
  check('open To Be Booked delivery: NO second delivery is created', deliveryInserts(client).length === 0);
  check('open To Be Booked delivery: no DELIVERY_ORDER_CREATED log', !events(client).includes('DELIVERY_ORDER_CREATED'));
  check('the item round-trip really ran (item status update issued)', client.log.some((q) => /UPDATE workorder_items/i.test(q.sql)));
  check('the guard looked up THIS workorder', client.guardCalls.length === 1 && String(client.guardCalls[0][0]) === '41', JSON.stringify(client.guardCalls));
}
{
  const { client } = await reComplete({ deliveries: [{ delivery_status: null }] });
  check('delivery with no status counts as open: NO second delivery', deliveryInserts(client).length === 0);
}
{
  // Explicit override path: workorder not yet Completed, body status Completed, items all done
  // before and after (so only the explicit override could create a delivery).
  const { client } = await reComplete({ deliveries: [{ delivery_status: 'To Be Booked' }], status: 'Work Ordered', explicit: true, before: { done: 2, total: 2 } });
  check('explicit Completed with an open delivery: NO second delivery', deliveryInserts(client).length === 0);
  const r2 = await reComplete({ deliveries: [], status: 'Work Ordered', explicit: true, before: { done: 2, total: 2 } });
  check('explicit Completed with no delivery: the delivery IS created', deliveryInserts(r2.client).length === 1);
}
{
  const { client } = await reComplete({ deliveries: [{ delivery_status: 'Booked for Delivery' }] });
  check('open Booked for Delivery delivery: NO second delivery is created', deliveryInserts(client).length === 0);
}
{
  const { client } = await reComplete({ deliveries: [{ delivery_status: 'Delivery Completed' }] });
  check('earlier delivery already completed: a new delivery IS created (split delivery)', deliveryInserts(client).length === 1);
  check('and DELIVERY_ORDER_CREATED is logged', events(client).includes('DELIVERY_ORDER_CREATED'));
}
{
  const { client } = await reComplete({ deliveries: [], status: 'Work Ordered' });
  check('first completion with no delivery yet: the delivery IS created', deliveryInserts(client).length === 1);
  check('the client is released', client.released === true);
}

console.log(`\n${passed} checks passed`);
