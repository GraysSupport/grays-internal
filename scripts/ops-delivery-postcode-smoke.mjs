// scripts/ops-delivery-postcode-smoke.mjs — offline smoke for P41 (owner approved 14 Dec 2026):
// the delivery address is picked from the postcode reference list (delivery_zone_postcode) and the
// delivery keeps its postcode.
//
//   - Migration 0024 (additive): nullable workorder.delivery_postcode + delivery.postcode. Existing
//     rows untouched. _down drops only those two columns.
//   - Workorder POST saves delivery_postcode (4 digits, or blank → NULL; anything else → 400 before
//     any write). Before 0024 the postcode is ignored and the workorder saves exactly as before.
//   - Completing a workorder copies its delivery_postcode onto the new To Be Booked delivery.
//   - Delivery POST / PUT accept `postcode` the same way.
//   - Free text is still allowed: a suburb not picked from the list is saved as typed (the screen
//     only warns).
//
//   node scripts/ops-delivery-postcode-smoke.mjs

import { readFileSync } from 'node:fs';

const { normalisePostcode, postcodeColumns } = await import('../lib/deliveryPostcode.js');
const { default: workorderHandler } = await import('../lib/handlers/workorder.js');
const { default: deliveryHandler } = await import('../lib/handlers/delivery.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const flat = (s) => String(s).replace(/\s+/g, ' ').trim();

function fakeClient({ cols = { workorder: true, delivery: true }, workorder, before, after } = {}) {
  const log = [];
  let countCalls = 0;
  const client = {
    log,
    released: false,
    async query(sql, params = []) {
      const text = flat(sql);
      log.push({ sql: text, params });
      if (/p41:postcode-cols/.test(text)) return { rows: [{ workorder: cols.workorder, delivery: cols.delivery }], rowCount: 1 };
      const code = text.replace(/\/\*.*?\*\//g, '');
      if (!cols.workorder && /\bdelivery_postcode\b/.test(code)) { const e = new Error('column "delivery_postcode" does not exist'); e.code = '42703'; throw e; }
      if (!cols.delivery && /INSERT INTO delivery\b/i.test(code) && /\bpostcode\b/.test(code)) { const e = new Error('column "postcode" does not exist'); e.code = '42703'; throw e; }
      if (!cols.delivery && /^UPDATE delivery\b/i.test(code) && /\bpostcode\b/.test(code)) { const e = new Error('column "postcode" does not exist'); e.code = '42703'; throw e; }
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(text)) return { rows: [], rowCount: 0 };
      if (/SELECT access FROM users/i.test(text)) return { rows: [{ access: 'admin' }], rowCount: 1 };
      if (/INSERT INTO workorder \(/i.test(text)) return { rows: [{ workorder_id: 77 }], rowCount: 1 };
      if (/INTERVAL '1 day'\)::date AS d/i.test(text)) return { rows: [{ d: '2026-12-22' }], rowCount: 1 };
      if (/INSERT INTO delivery \(/i.test(text) && /RETURNING/i.test(text)) return { rows: [{ delivery_id: 5, workorder_id: null, delivery_status: 'To Be Booked' }], rowCount: 1 };
      if (/SELECT \* FROM workorder WHERE workorder_id/i.test(text)) return { rows: [workorder], rowCount: 1 };
      if (/COUNT\(\*\) FILTER \(WHERE status = 'Completed'\)/i.test(text)) {
        countCalls += 1;
        const c = countCalls === 1 ? before : after;
        return { rows: [{ done: String(c.done), total: String(c.total) }], rowCount: 1 };
      }
      if (/SELECT status FROM workorder WHERE workorder_id/i.test(text)) return { rows: [{ status: workorder.status }], rowCount: 1 };
      if (/FROM workorder_items\s+WHERE workorder_items_id = \$1 AND workorder_id = \$2/i.test(text)) {
        return { rows: [{ workorder_items_id: 9, status: 'In Workshop', technician_id: 'TA', in_workshop: true, product_id: 'SKU-1', quantity: 1, item_sn: null, selling_price: null, is_custom: false }], rowCount: 1 };
      }
      if (/SELECT delivery_status, workorder_id FROM delivery WHERE delivery_id/i.test(text) || /FROM delivery WHERE delivery_id = \$1/i.test(text)) {
        return { rows: [{ delivery_id: 5, delivery_status: 'To Be Booked', workorder_id: null }], rowCount: 1 };
      }
      if (/WITH base AS/i.test(text)) return { rows: [{ workorder_id: workorder?.workorder_id ?? 77 }], rowCount: 1 };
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
const writes = (c, re) => c.log.filter((q) => re.test(q.sql));

console.log('postcode values');
check("'' / null / undefined → null", normalisePostcode('') === null && normalisePostcode(null) === null && normalisePostcode(undefined) === null);
check("' 3025 ' → '3025', 800 → '0800' (NT postcodes keep their leading zero)", normalisePostcode(' 3025 ') === '3025' && normalisePostcode(800) === '0800' && normalisePostcode('0810') === '0810');
check("'30251' / 'ABCD' / '30' → throws BAD_POSTCODE", ['30251', 'ABCD', '30'].every((v) => { try { normalisePostcode(v); return false; } catch (e) { return e.code === 'BAD_POSTCODE'; } }));
{
  const c = fakeClient({ cols: { workorder: true, delivery: false } });
  const got = await postcodeColumns(c);
  check('postcodeColumns reads both flags in one catalogue query', got.workorder === true && got.delivery === false && c.log.length === 1 && /pg_attribute/.test(c.log[0].sql));
}

const WO_BODY = {
  invoice_id: 'INV-77', customer_id: 7, salesperson: 'GA', delivery_suburb: 'Altona North', delivery_state: 'VIC',
  lead_time: '1 week', outstanding_balance: 0, items: [],
};
async function createWo(body, cols) {
  const client = fakeClient({ cols });
  const res = fakeRes();
  await workorderHandler({ method: 'POST', query: {}, body, headers: { 'x-user-id': 'GA' } }, res, [], { getClient: async () => client });
  return { client, res };
}

console.log('\nworkorder POST');
{
  const { client, res } = await createWo({ ...WO_BODY, delivery_postcode: '3025' });
  const ins = writes(client, /^INSERT INTO workorder \(/i)[0];
  check('after 0024: the workorder saves delivery_postcode', res.statusCode === 201 && ins && /delivery_postcode/.test(ins.sql) && ins.params.includes('3025'), JSON.stringify(res.payload));
  check('…suburb and state saved as given', ins.params.includes('Altona North') && ins.params.includes('VIC'));
}
{
  const { client, res } = await createWo({ ...WO_BODY, delivery_suburb: 'Bathhurst', delivery_postcode: '' });
  const ins = writes(client, /^INSERT INTO workorder \(/i)[0];
  check('free text still allowed: a typed suburb not in the list saves, blank postcode → NULL', res.statusCode === 201 && ins.params.includes('Bathhurst') && ins.params.includes(null));
}
{
  const { client, res } = await createWo({ ...WO_BODY });
  check('no postcode in the body → saves (NULL)', res.statusCode === 201 && writes(client, /^INSERT INTO workorder \(/i).length === 1);
}
{
  const { client, res } = await createWo({ ...WO_BODY, delivery_postcode: '30x5' });
  check('a bad postcode → 400, nothing written', res.statusCode === 400 && /postcode/i.test(res.payload?.error) && writes(client, /^INSERT/i).length === 0, JSON.stringify(res.payload));
}
{
  const { client, res } = await createWo({ ...WO_BODY, delivery_postcode: '3025' }, { workorder: false, delivery: false });
  const ins = writes(client, /^INSERT INTO workorder \(/i)[0];
  check('before 0024: the postcode is ignored and the workorder saves exactly as before (no 42703)', res.statusCode === 201 && ins && !/delivery_postcode/.test(ins.sql), JSON.stringify(res.payload));
}

const WO = {
  workorder_id: 41, invoice_id: 'INV-41', customer_id: 7, status: 'Work Ordered',
  outstanding_balance: 0, delivery_state: 'VIC', delivery_suburb: 'Altona North', delivery_postcode: '3025',
  delivery_charged: 150, notes: null, delivery_type: 'Standard', free_delivery: false,
  cash_to_removalist: false, installation_cost: null,
};
async function complete(cols, workorder = WO) {
  const client = fakeClient({ cols, workorder, before: { done: 1, total: 2 }, after: { done: 2, total: 2 } });
  const res = fakeRes();
  await workorderHandler({ method: 'PUT', query: { id: '41' }, body: { items: [{ workorder_items_id: 9, status: 'Completed' }] }, headers: { 'x-user-id': 'GA' } }, res, [], { getClient: async () => client });
  return { client, res };
}

console.log('\nworkorder completed → To Be Booked delivery');
{
  const { client, res } = await complete({ workorder: true, delivery: true });
  const ins = writes(client, /^INSERT INTO delivery \(/i);
  check('the new delivery carries the workorder postcode', res.statusCode === 200 && ins.length === 1 && /\bpostcode\b/.test(ins[0].sql) && ins[0].params.includes('3025'), JSON.stringify(ins.map((q) => q.sql)));
}
{
  const { client } = await complete({ workorder: true, delivery: true }, { ...WO, delivery_postcode: null });
  const ins = writes(client, /^INSERT INTO delivery \(/i)[0];
  check('a workorder with no postcode → delivery postcode NULL', ins && ins.params.includes(null) && !ins.params.includes('3025'));
}
{
  const { client, res } = await complete({ workorder: false, delivery: false }, (({ delivery_postcode, ...w }) => w)(WO));
  const ins = writes(client, /^INSERT INTO delivery \(/i);
  check('before 0024: the delivery is created exactly as before (no postcode column named)', res.statusCode === 200 && ins.length === 1 && !/\bpostcode\b/.test(ins[0].sql));
}

async function delivery(method, body, cols, query = {}) {
  const client = fakeClient({ cols });
  const res = fakeRes();
  await deliveryHandler({ method, query, body, headers: { 'x-user-id': 'GA' } }, res, [], { getClient: async () => client });
  return { client, res };
}

console.log('\ndelivery POST / PUT');
{
  const { client, res } = await delivery('POST', { invoice_id: 'INV-9', customer_id: 7, delivery_suburb: 'Bathurst', delivery_state: 'NSW', postcode: '2795' });
  const ins = writes(client, /^INSERT INTO delivery \(/i)[0];
  check('POST saves postcode', res.statusCode === 201 && ins && /\bpostcode\b/.test(ins.sql) && ins.params.includes('2795'), JSON.stringify(res.payload));
}
{
  const { client, res } = await delivery('POST', { invoice_id: 'INV-9', customer_id: 7, delivery_state: 'NSW', postcode: '27' });
  check('POST with a bad postcode → 400, nothing written', res.statusCode === 400 && writes(client, /^INSERT/i).length === 0);
}
{
  const { client, res } = await delivery('POST', { invoice_id: 'INV-9', customer_id: 7, delivery_state: 'NSW', postcode: '2795' }, { workorder: false, delivery: false });
  const ins = writes(client, /^INSERT INTO delivery \(/i)[0];
  check('POST before 0024 → saves without the postcode (no 42703)', res.statusCode === 201 && ins && !/\bpostcode\b/.test(ins.sql));
}
{
  const { client, res } = await delivery('PUT', { postcode: '2795', delivery_suburb: 'Bathurst' }, undefined, { id: '5' });
  const up = writes(client, /^UPDATE delivery SET/i)[0];
  check('PUT sets postcode', res.statusCode === 200 && up && /postcode = \$/.test(up.sql) && up.params.includes('2795'), JSON.stringify(res.payload));
  const none = await delivery('PUT', { notes: 'ring first' }, undefined, { id: '5' });
  const up2 = writes(none.client, /^UPDATE delivery SET/i)[0];
  check('PUT that changes neither place nor postcode → postcode untouched', up2 && !/postcode = \$/.test(up2.sql));
  const moved = await delivery('PUT', { delivery_suburb: 'Orange' }, undefined, { id: '5' });
  const up3 = writes(moved.client, /^UPDATE delivery SET/i)[0];
  check('review M1: a suburb/state change with no postcode clears the old postcode (never stale)', up3 && /postcode = \$/.test(up3.sql) && up3.params.includes(null) && up3.params.includes('Orange'));
  const movedPre = await delivery('PUT', { delivery_suburb: 'Orange' }, { workorder: false, delivery: false }, { id: '5' });
  const up4 = writes(movedPre.client, /^UPDATE delivery SET/i)[0];
  check('…before 0024 the suburb change saves without naming postcode (no 42703)', movedPre.res.statusCode === 200 && up4 && !/postcode/.test(up4.sql));
  const bad = await delivery('PUT', { postcode: 'x' }, undefined, { id: '5' });
  check('PUT with a bad postcode → 400, nothing written', bad.res.statusCode === 400 && writes(bad.client, /^UPDATE/i).length === 0);
}

console.log('\nmigration 0024');
{
  const up = readFileSync(new URL('../db/migrations/0024_delivery_postcode.sql', import.meta.url), 'utf8');
  const down = readFileSync(new URL('../db/migrations/0024_delivery_postcode_down.sql', import.meta.url), 'utf8');
  const code = (s) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  check('up: nullable workorder.delivery_postcode + delivery.postcode, IF NOT EXISTS', /ALTER TABLE workorder ADD COLUMN IF NOT EXISTS delivery_postcode\b/i.test(code(up)) && /ALTER TABLE delivery ADD COLUMN IF NOT EXISTS postcode\b/i.test(code(up)) && !/NOT NULL/i.test(code(up)));
  check('up: existing rows untouched (no UPDATE / INSERT / DEFAULT back-fill)', !/\b(UPDATE|INSERT|DEFAULT)\b/i.test(code(up)));
  check('down: drops only those two columns, IF EXISTS', /ALTER TABLE workorder DROP COLUMN IF EXISTS delivery_postcode\b/i.test(code(down)) && /ALTER TABLE delivery DROP COLUMN IF EXISTS postcode\b/i.test(code(down)) && !/DROP TABLE/i.test(code(down)));
}

console.log(`\nops-delivery-postcode smoke: ${passed} checks passed`);
