// scripts/ops-delivery-postcode-edit-smoke.mjs — offline smoke for P48 (owner approved 16 Dec 2026):
// staff can SEE and CORRECT the delivery postcode after creation — on To Be Booked (delivery PUT) and on
// the workorder edit screen (workorder PUT). Before this the postcode (P41, migration 0024) was set only on
// Create Workorder.
//
//   - A postcode that disagrees with the suburb or state is REFUSED on the server (400, nothing written),
//     checked against the postcode list (delivery_zone_postcode, 0021).
//   - Free text with no postcode is still allowed (the screen shows a note).
//   - A suburb/state change without a postcode clears the old postcode (never stale).
//   - Delivery GET returns `postcode` (NULL before 0024, never naming the column — 42703-safe).
//   - Existing rows are untouched: no migration, no back-fill.
//
//   node scripts/ops-delivery-postcode-edit-smoke.mjs

import { readFileSync } from 'node:fs';

const { placePostcodeMismatch, suburbInLocalities, DELIVERY_PLACE_STATES } = await import('../lib/deliveryPostcode.js');
const { default: workorderHandler } = await import('../lib/handlers/workorder.js');
const { default: deliveryHandler } = await import('../lib/handlers/delivery.js');
const { workshopPutViolations } = await import('../lib/workshopAccess.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const flat = (s) => String(s).replace(/\s+/g, ' ').trim();

const LIST = {
  '2795': [{ state: 'NSW', localities: 'Bathurst, Kelso, West Bathurst' }],
  '3025': [{ state: 'VIC', localities: 'Altona East, Altona Gate, Altona North' }],
  '2540': [{ state: 'NSW', localities: 'Bamarang, Culburra Beach' }, { state: 'ACT', localities: 'Jervis Bay' }],
};

function fakeClient({ cols = { workorder: true, delivery: true }, list = true, workorder, deliveryRow } = {}) {
  const log = [];
  const client = {
    log,
    released: false,
    async query(sql, params = []) {
      const text = flat(sql);
      log.push({ sql: text, params });
      if (/p41:postcode-cols/.test(text)) return { rows: [{ workorder: cols.workorder, delivery: cols.delivery }], rowCount: 1 };
      if (/p48:pc-list/.test(text)) return { rows: [{ has: list }], rowCount: 1 };
      if (/p48:pc-rows/.test(text)) return { rows: LIST[params[0]] || [], rowCount: (LIST[params[0]] || []).length };
      const code = text.replace(/\/\*.*?\*\//g, '');
      if (!cols.delivery && /\bd\.postcode\b/.test(code)) { const e = new Error('column d.postcode does not exist'); e.code = '42703'; throw e; }
      if (!cols.workorder && /delivery_postcode =/.test(code)) { const e = new Error('column "delivery_postcode" does not exist'); e.code = '42703'; throw e; }
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(text)) return { rows: [], rowCount: 0 };
      if (/SELECT access FROM users/i.test(text)) return { rows: [{ access: 'admin' }], rowCount: 1 };
      if (/SELECT \* FROM workorder WHERE workorder_id/i.test(text)) return { rows: [workorder], rowCount: 1 };
      if (/COUNT\(\*\) FILTER \(WHERE status = 'Completed'\)/i.test(text)) return { rows: [{ done: '0', total: '1' }], rowCount: 1 };
      if (/FROM delivery WHERE delivery_id = \$1/i.test(text)) return { rows: [deliveryRow], rowCount: 1 };
      if (/FROM delivery d/i.test(text)) return { rows: [{ delivery_id: 5, delivery_suburb: 'Bathurst', postcode: cols.delivery ? '2795' : null }], rowCount: 1 };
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

console.log('suburb in a postcode\'s localities');
check('exact name, case and spacing ignored', suburbInLocalities(' west  bathurst ', 'Bathurst, Kelso, West Bathurst'));
check('a part of a name is not a match ("Bath" is not Bathurst)', !suburbInLocalities('Bath', 'Bathurst, Kelso'));
check('blank suburb never matches', !suburbInLocalities('', 'Bathurst'));
check('states allowed for a delivery place = the 8 + Customer Collect', DELIVERY_PLACE_STATES.length === 9 && DELIVERY_PLACE_STATES.includes('Customer Collect'));

console.log('\npostcode vs suburb + state (postcode list)');
{
  const db = (list = true) => fakeClient({ list });
  check('Bathurst NSW 2795 fits', (await placePostcodeMismatch(db(), { suburb: 'Bathurst', state: 'NSW', postcode: '2795' })) === null);
  check('Orange NSW 2795 → refused, naming the suburb', /2795 doesn't cover Orange/.test(await placePostcodeMismatch(db(), { suburb: 'Orange', state: 'NSW', postcode: '2795' }) || ''));
  check('Bathurst VIC 2795 → refused, naming the right state', /2795 is in NSW, not VIC/.test(await placePostcodeMismatch(db(), { suburb: 'Bathurst', state: 'VIC', postcode: '2795' }) || ''));
  check('a postcode shared by two states: Jervis Bay ACT 2540 fits, Bamarang NSW 2540 fits', (await placePostcodeMismatch(db(), { suburb: 'Jervis Bay', state: 'ACT', postcode: '2540' })) === null && (await placePostcodeMismatch(db(), { suburb: 'Bamarang', state: 'NSW', postcode: '2540' })) === null);
  check('…but Bamarang ACT 2540 is refused (the suburb is in the NSW row)', /doesn't cover Bamarang/.test(await placePostcodeMismatch(db(), { suburb: 'Bamarang', state: 'ACT', postcode: '2540' }) || ''));
  check('no postcode / a postcode not on the list / no list at all → accepted', (await placePostcodeMismatch(db(), { suburb: 'Orange', state: 'NSW', postcode: null })) === null
    && (await placePostcodeMismatch(db(), { suburb: 'Orange', state: 'NSW', postcode: '2800' })) === null
    && (await placePostcodeMismatch(db(false), { suburb: 'Orange', state: 'NSW', postcode: '2795' })) === null);
}

const DELIVERY = { delivery_id: 5, workorder_id: 41, delivery_status: 'To Be Booked', cur_removalist_id: null, cur_delivery_date: null, cur_suburb: 'Bathurst', cur_state: 'NSW' };
async function deliveryPut(body, opts = {}) {
  const client = fakeClient({ deliveryRow: DELIVERY, ...opts });
  const res = fakeRes();
  await deliveryHandler({ method: 'PUT', query: { id: '5' }, body, headers: { 'x-user-id': 'GA' } }, res, [], { getClient: async () => client });
  return { client, res };
}

console.log('\nTo Be Booked — delivery PUT');
{
  const ok = await deliveryPut({ delivery_suburb: 'Kelso', delivery_state: 'NSW', postcode: '2795' });
  const up = writes(ok.client, /^UPDATE delivery SET/i)[0];
  check('a picked place saves suburb, state and postcode', ok.res.statusCode === 200 && up && /postcode = \$/.test(up.sql) && up.params.includes('2795') && up.params.includes('Kelso'), JSON.stringify(ok.res.payload));
  const bad = await deliveryPut({ delivery_suburb: 'Orange', delivery_state: 'NSW', postcode: '2795' });
  check('a postcode that disagrees with the suburb → 400, nothing written, rolled back', bad.res.statusCode === 400 && /doesn't cover Orange/.test(bad.res.payload?.error) && writes(bad.client, /^UPDATE/i).length === 0 && writes(bad.client, /^ROLLBACK$/i).length === 1);
  const onlyPc = await deliveryPut({ postcode: '3025' });
  check('only a postcode sent → checked against the SAVED suburb + state (Bathurst NSW) → refused', onlyPc.res.statusCode === 400 && /3025 is in VIC, not NSW/.test(onlyPc.res.payload?.error));
  const free = await deliveryPut({ delivery_suburb: 'Bathhurst', delivery_state: 'NSW', postcode: null });
  const up2 = writes(free.client, /^UPDATE delivery SET/i)[0];
  check('free text with no postcode still saves (postcode cleared)', free.res.statusCode === 200 && up2 && up2.params.includes('Bathhurst') && up2.params.includes(null));
  const pre = await deliveryPut({ delivery_suburb: 'Orange', postcode: '2795' }, { cols: { workorder: false, delivery: false } });
  check('before 0024 the postcode is ignored and never checked (suburb still saves)', pre.res.statusCode === 200 && !pre.client.log.some((q) => /p48:pc-rows/.test(q.sql)));
  const st = await deliveryPut({ delivery_suburb: 'Kelso', delivery_state: '' });
  check('review M2: a state outside the list → clear 400 before anything runs', st.res.statusCode === 400 && /Delivery state must be one of/.test(st.res.payload?.error) && !st.client.log.some((q) => /^BEGIN$/.test(q.sql)));
  const sp = await deliveryPut({ delivery_suburb: '  Bathhurst  ', delivery_state: 'NSW' });
  check('review M4: the suburb is trimmed on the delivery too', writes(sp.client, /^UPDATE delivery SET/i)[0]?.params.includes('Bathhurst'));
  const notes = await deliveryPut({ notes: 'ring first' });
  check('an edit that sends no place never runs the check', notes.res.statusCode === 200 && !notes.client.log.some((q) => /p48:/.test(q.sql)));
}

console.log('\nTo Be Booked — delivery GET shows the postcode');
{
  const c = fakeClient();
  const res = fakeRes();
  await deliveryHandler({ method: 'GET', query: {}, headers: { 'x-user-id': 'GA' } }, res, [], { getClient: async () => c });
  const sel = c.log.find((q) => /FROM delivery d/i.test(q.sql));
  check('after 0024 the list selects d.postcode', res.statusCode === 200 && sel && /\bd\.postcode\b/.test(sel.sql), JSON.stringify(res.payload));
  const c2 = fakeClient({ cols: { workorder: false, delivery: false } });
  const res2 = fakeRes();
  await deliveryHandler({ method: 'GET', query: {}, headers: { 'x-user-id': 'GA' } }, res2, [], { getClient: async () => c2 });
  const sel2 = c2.log.find((q) => /FROM delivery d/i.test(q.sql));
  check('review M1: before 0024 the list leaves the postcode field out entirely (never names the column)', res2.statusCode === 200 && sel2 && !/postcode/.test(sel2.sql));
  const c3 = fakeClient();
  const res3 = fakeRes();
  await deliveryHandler({ method: 'GET', query: { id: '5' }, headers: { 'x-user-id': 'GA' } }, res3, [], { getClient: async () => c3 });
  check('the single-delivery read selects it too', /\bd\.postcode\b/.test(c3.log.find((q) => /FROM delivery d/i.test(q.sql))?.sql || ''));
}

const WO = {
  workorder_id: 41, invoice_id: 'INV-41', customer_id: 7, status: 'Work Ordered', outstanding_balance: 0,
  delivery_state: 'NSW', delivery_suburb: 'Bathurst', delivery_postcode: '2795', delivery_charged: 150,
  notes: null, delivery_type: 'Standard', free_delivery: false, cash_to_removalist: false, installation_cost: null,
  estimated_completion: null, important_flag: false, salesperson: 'GA', ecommerce: false,
};
async function woPut(body, opts = {}) {
  const client = fakeClient({ workorder: WO, ...opts });
  const res = fakeRes();
  await workorderHandler({ method: 'PUT', query: { id: '41' }, body, headers: { 'x-user-id': 'GA' } }, res, [], { getClient: async () => client });
  return { client, res };
}

console.log('\nworkorder edit — workorder PUT');
{
  const ok = await woPut({ delivery_suburb: 'Altona North', delivery_state: 'VIC', delivery_postcode: '3025' });
  const up = writes(ok.client, /^UPDATE workorder SET/i)[0];
  check('a picked place saves delivery_suburb, delivery_state and delivery_postcode', up && /delivery_suburb = \$/.test(up.sql) && /delivery_state = \$/.test(up.sql) && /delivery_postcode = \$/.test(up.sql) && up.params.includes('3025') && up.params.includes('Altona North'), JSON.stringify(ok.res.payload));
  const bad = await woPut({ delivery_suburb: 'Orange', delivery_state: 'NSW', delivery_postcode: '2795' });
  check('a mismatch → 400, nothing written, rolled back', bad.res.statusCode === 400 && /doesn't cover Orange/.test(bad.res.payload?.error) && writes(bad.client, /^UPDATE/i).length === 0 && writes(bad.client, /^ROLLBACK$/i).length === 1);
  const st = await woPut({ delivery_state: 'Victoria' });
  check('a state outside the list → 400 before anything runs', st.res.statusCode === 400 && /Delivery state must be one of/.test(st.res.payload?.error) && !st.client.log.some((q) => /^BEGIN$/.test(q.sql)));
  const pc = await woPut({ delivery_postcode: '27x5' });
  check('a malformed postcode → 400 before anything runs', pc.res.statusCode === 400 && !pc.client.log.some((q) => /^BEGIN$/.test(q.sql)));
  const free = await woPut({ delivery_suburb: 'Bathhurst' });
  const up2 = writes(free.client, /^UPDATE workorder SET/i)[0];
  check('a suburb change with no postcode clears the old postcode (free text allowed)', up2 && /delivery_postcode = \$/.test(up2.sql) && up2.params.includes(null) && up2.params.includes('Bathhurst'));
  const pre = await woPut({ delivery_suburb: 'Orange', delivery_postcode: '2795' }, { cols: { workorder: false, delivery: false } });
  const up3 = writes(pre.client, /^UPDATE workorder SET/i)[0];
  check('before 0024 the suburb saves and the postcode is never named or checked', up3 && !/delivery_postcode/.test(up3.sql) && !pre.client.log.some((q) => /p48:pc-rows/.test(q.sql)));
  const od = writes(ok.client, /p48:open-delivery-place/)[0];
  check('review I2: the corrected place also reaches the OPEN delivery (never a completed one), same transaction', od && /delivery_suburb = \$/.test(od.sql) && /postcode = \$/.test(od.sql) && /IS DISTINCT FROM 'Delivery Completed'/.test(od.sql) && od.params.includes('3025') && od.params.includes('Altona North'));
  check('…and a refused correction touches no delivery', !bad.client.log.some((q) => /p48:open-delivery-place/.test(q.sql)));
  const other = await woPut({ notes: 'call first' });
  const up4 = writes(other.client, /^UPDATE workorder SET/i)[0];
  check('an ordinary save that sends no place leaves it untouched', up4 && !/delivery_(suburb|state|postcode) =/.test(up4.sql) && !other.client.log.some((q) => /p48:open-delivery-place/.test(q.sql)));
  const src = readFileSync(new URL('../lib/handlers/workorder.js', import.meta.url), 'utf8');
  const ins = src.slice(src.indexOf('review I1'), src.indexOf('INSERT INTO delivery ('));
  check('review I1: a delivery created in the same save is built from the corrected place', /delivery_suburb !== undefined \? \{ delivery_suburb/.test(ins) && /delivery_postcode: woPutPostcode/.test(ins));
}

console.log('\nworkshop logins (G17)');
check('a workshop login sending a place is refused by the whitelist', ['delivery_suburb', 'delivery_state', 'delivery_postcode'].every((k) => workshopPutViolations({ [k]: 'x' }).includes(k)));

console.log('\nno migration, existing rows untouched');
{
  const src = readFileSync(new URL('../lib/deliveryPostcode.js', import.meta.url), 'utf8');
  check('the place check only reads (no INSERT / UPDATE / DELETE in lib/deliveryPostcode.js)', !/\b(INSERT|UPDATE|DELETE)\b/.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')));
}

console.log(`\nops-delivery-postcode-edit smoke: ${passed} checks passed`);
