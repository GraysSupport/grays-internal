// scripts/workshop-find-smoke.mjs — offline smoke for the workshop phone home search (owner, 11 Dec
// 2026): GET /api/lots?resource=workshop-find&q=… takes a lot number (L…) or an invoice number
// (digits). Read-only; token required; workshop + office roles (and the WK kiosk by id).
//
//   node scripts/workshop-find-smoke.mjs
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'workshop-find-smoke-secret';
const { classifyQuery, handleWorkshopFind, WORKSHOP_FIND_ROLES } = await import('../lib/workshopFind.js');
const screen = await import('../src/utils/workshopFind.js');
const lotsHandler = (await import('../lib/handlers/lots.js')).default;

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

const LOTS = [
  { lot_id: 1, lot_number: 'L00012', product_sku: 'LIF-95T', status: 'In Stock', serial_number: null, workorder_items_id: null, product_name: '95T Treadmill' },
  { lot_id: 2, lot_number: 'L00013', product_sku: 'LIF-95T', status: 'Assigned', serial_number: 'SN1', workorder_items_id: 501, product_name: '95T Treadmill', workorder_id: 731, item_status: 'In Workshop', invoice_id: '19545', workorder_status: 'Work Ordered' },
  { lot_id: 3, lot_number: 'L00099', product_sku: 'LIF-95C', status: 'Void', serial_number: null, workorder_items_id: null, product_name: '95C Bike' },
];
const OPEN_ITEMS = [{ workorder_items_id: 777, workorder_id: 800, quantity: 1, item_status: 'Not in Workshop', product_name: '95T Treadmill', invoice_id: '19600', workorder_status: 'Work Ordered' }];
const WOS = [
  { workorder_id: 731, invoice_id: '19545', workorder_status: 'Work Ordered' },
  { workorder_id: 650, invoice_id: '19545/19546', workorder_status: 'Completed' },
];
const ITEMS = [
  { workorder_items_id: 501, workorder_id: 731, product_id: 'LIF-95T', quantity: 1, item_status: 'In Workshop', product_name: '95T Treadmill', lots: ['L00013'] },
  { workorder_items_id: 502, workorder_id: 650, product_id: 'LIF-95C', quantity: 1, item_status: 'Completed', product_name: '95C Bike', lots: [] },
];

function makeDb() {
  const st = { sql: [], params: [], writes: 0 };
  const rows = (r) => ({ rows: r, rowCount: r.length });
  return {
    st,
    release() {},
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t); st.params.push(params);
      if (/^(INSERT|UPDATE|DELETE|BEGIN|ALTER|CREATE|DROP)/i.test(t)) { st.writes += 1; throw new Error('workshop-find must not write'); }
      if (/wf:lot/.test(t)) {
        const [lot, digits] = params;
        const hit = LOTS.find((l) => l.lot_number === lot) || LOTS.find((l) => l.lot_number.slice(1).replace(/^0+/, '') === digits);
        return rows(hit ? [hit] : []);
      }
      if (/wf:open-items/.test(t)) return rows(params[0] === 'LIF-95T' ? OPEN_ITEMS : []);
      if (/wf:invoice-items/.test(t)) return rows(ITEMS.filter((i) => params[0].includes(i.workorder_id)));
      if (/wf:invoice/.test(t)) return rows(WOS.filter((w) => w.invoice_id === params[0] || new RegExp(`(^|[^0-9])${params[0]}([^0-9]|$)`).test(w.invoice_id)));
      return rows([]);
    },
  };
}

function makeRes() {
  return {
    statusCode: 200, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}
async function call({ q, auth = bearer('TC', ['technician']), method = 'GET' } = {}, db = makeDb()) {
  const res = makeRes();
  const req = { method, query: { resource: 'workshop-find', ...(q !== undefined ? { q } : {}) }, headers: auth ? { authorization: auth } : {} };
  await handleWorkshopFind(req, res, db);
  return { res, db };
}

console.log('classifyQuery');
check('digits are an invoice', classifyQuery('19545').kind === 'invoice' && classifyQuery(' 19545 ').invoice === '19545');
check('L + digits is a lot (case and spaces ignored)', classifyQuery('l 0012').kind === 'lot' && classifyQuery('l 0012').lot === 'L0012');
check('lot digits drop zero padding', classifyQuery('L00012').digits === '12' && classifyQuery('L12').digits === '12');
check('anything else is neither', [null, '', 'ABC', 'L', 'L0', 'LX12', '12A', '123456789', 'L-12'].every((v) => classifyQuery(v).kind === null));
check('the screen copy classifies the same way', ['19545', 'l 0012', 'L00012', 'L0', 'ABC', '', '0', '123456789'].every((v) => JSON.stringify(screen.classifyQuery(v)) === JSON.stringify(classifyQuery(v))));
check('the screen hint says which it is', screen.queryHint('19545') === 'Invoice number 19545' && screen.queryHint('l12') === 'Lot number L12' && screen.queryHint('') === '' && /start with L/.test(screen.queryHint('ab')));

console.log('auth');
{
  const { res } = await call({ q: '19545', auth: null });
  check('no login → 401', res.statusCode === 401);
}
{
  const { res } = await call({ q: '19545', auth: bearer('SA', ['sales']) });
  check('sales → 403', res.statusCode === 403);
}
{
  const { res } = await call({ q: '19545', auth: bearer('WK', ['admin']) });
  check('the WK kiosk (by id) → 200', res.statusCode === 200);
}
for (const role of WORKSHOP_FIND_ROLES) {
  const { res } = await call({ q: '19545', auth: bearer('U1', [role]) });
  check(`${role} → 200`, res.statusCode === 200, String(res.statusCode));
}
{
  const { res } = await call({ q: '19545', method: 'POST' });
  check('POST → 405 (read-only)', res.statusCode === 405 && res.headers.Allow === 'GET');
}

console.log('validation');
{
  const { res, db } = await call({ q: 'ABC' });
  check('bad input → 400 with the rule', res.statusCode === 400 && /all digits/.test(res.body.error) && /starts with L/.test(res.body.error));
  check('… and no query ran', db.st.sql.length === 0);
}
{
  const { res } = await call({});
  check('missing q → 400', res.statusCode === 400);
}

console.log('lot search');
{
  const { res, db } = await call({ q: 'L0012' });
  check('padded differently still finds L00012', res.statusCode === 200 && res.body.lot.lot_number === 'L00012');
  check('exact lot passed first, digits second', db.st.params[0][0] === 'L0012' && db.st.params[0][1] === '12');
  check('In Stock + unassigned → can_assign with open items', res.body.assigned === false && res.body.can_assign === true && res.body.open_items.length === 1 && res.body.open_items[0].workorder_items_id === 777);
  check('open items are for the lot SKU', db.st.params[1][0] === 'LIF-95T');
  check('open items skip cancelled items + closed workorders, and full items', /Canceled/.test(db.st.sql[1]) && /NOT IN \('Completed', 'Cancelled'\)/.test(db.st.sql[1]) && /GREATEST/.test(db.st.sql[1]));
  check('no money or customer contact in the queries', !db.st.sql.some((s) => /selling_price|unit_cost|outstanding|email|phone|customers/.test(s)));
}
{
  const { res, db } = await call({ q: 'L00013' });
  check('assigned lot → assigned, with its workorder + invoice', res.body.assigned === true && res.body.can_assign === false && res.body.lot.workorder_id === 731 && res.body.lot.invoice_id === '19545');
  check('assigned lot does not look for open items', db.st.sql.length === 1);
}
{
  const { res } = await call({ q: 'L99' });
  check('Void lot → not assignable, no open items', res.body.can_assign === false && res.body.open_items.length === 0);
}
{
  const { res } = await call({ q: 'L55555' });
  check('unknown lot → 404 naming it', res.statusCode === 404 && /L55555/.test(res.body.error));
}

console.log('invoice search');
{
  const { res, db } = await call({ q: '19545' });
  check('finds every workorder on the invoice (incl. "19545/19546")', res.statusCode === 200 && res.body.workorders.length === 2);
  check('items grouped under their workorder, with lots', res.body.workorders.find((w) => w.workorder_id === 731).items[0].lots[0] === 'L00013');
  check('whole-number match in SQL (19545 never matches 195450)', /\(\^\|\[\^0-9\]\)/.test(db.st.sql[0]));
  check('items exclude cancelled lines', /Canceled/.test(db.st.sql[1]));
}
{
  const { res } = await call({ q: '1' });
  check('unknown invoice → 404 naming it', res.statusCode === 404 && /invoice 1\b/.test(res.body.error));
}

console.log('routing');
{
  const db = makeDb();
  const res = makeRes();
  await lotsHandler({ method: 'GET', query: { resource: 'workshop-find', q: '19545' }, headers: { authorization: bearer('TC', ['technician']) } }, res, [], { getClient: async () => db });
  check('/api/lots?resource=workshop-find reaches the search (not the public lot lookup)', res.statusCode === 200 && res.body.kind === 'invoice');
}

console.log(`\n✅ workshop-find smoke: ${passed} checks passed`);
