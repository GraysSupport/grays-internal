// scripts/ops-backorders-smoke.mjs — P62 (owner request 23 Dec 2026): backordered workorder items.
//
// The rules, offline: first come first served, partial fills, nothing allocated twice, where the units
// come from, and what the website is told. The SQL itself is proven against Neon dev (see the PR).
//
//   node scripts/ops-backorders-smoke.mjs
import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p62-smoke-secret';
const B = await import('../lib/backorders.js');
const { collectionWebsiteItems, planCollectionSend } = await import('../lib/wooCollection.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const eq = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });

console.log('who gets the next units:');
{
  const line = (id, owed) => ({ workorder_items_id: id, backorder_qty: owed });
  const give = (stock, rows) => B.planAllocation(stock, rows).map((r) => [r.workorder_items_id, r.give]);
  eq('one unit in, two waiting → the first placed gets it', give(1, [line(1, 1), line(2, 1)]), [[1, 1]]);
  eq('both are filled when enough arrives', give(5, [line(1, 1), line(2, 2)]), [[1, 1], [2, 2]]);
  eq('a partial fill keeps the first in line first', give(2, [line(1, 3), line(2, 1)]), [[1, 2]]);
  eq('no stock (or negative stock) gives nothing', [give(0, [line(1, 1)]), give(-2, [line(1, 1)])], [[], []]);
  eq('numeric strings from Postgres are read as numbers', give('2', [line(1, '1'), line(2, '3')]), [[1, 1], [2, 1]]);
}

console.log('\nwhere the units are coming from:');
{
  const w = (id, sku, owed) => ({ workorder_items_id: id, sku, backorder_qty: owed });
  const c = (id, sku, quantity, date) => ({ collection_id: id, name: `C${id}`, sku, quantity, collection_date: date, status: 'Confirmed' });
  const out = B.planIncoming([w(1, 'A', 2), w(2, 'A', 2), w(3, 'B', 1)], [c(20, 'A', 1, null), c(10, 'A', 3, '2027-01-04')]);
  eq('places in the queue are per product', out.map((r) => r.position), [1, 2, 1]);
  eq('first in line is matched to the earliest collection', out[0].expected.map((e) => [e.collection_id, e.quantity]), [[10, 2]]);
  eq('the next one gets what is left, then the undated collection', out[1].expected.map((e) => [e.collection_id, e.quantity]), [[10, 1], [20, 1]]);
  eq('nothing booked → no source', out[2].expected, []);
}

console.log('\nthe website never sells a promised unit:');
{
  const env = {};
  const items = [{ collection_items_id: 1, product_sku: 'A', quantity: 3 }, { collection_items_id: 2, product_sku: 'B', quantity: 1 }];
  const list = collectionWebsiteItems(items, new Map(), env, new Map([['A', 2]]));
  eq('held units are not left to send', list.map((i) => [i.sku, i.applied, i.held, i.remaining]), [['A', 0, 2, 1], ['B', 0, 0, 1]]);
  eq('"Send all remaining" sends only the free units', planCollectionSend(list, { all: true }).bySku, { A: 1, B: 1 });
  const part = collectionWebsiteItems(items, new Map([['A', 1]]), env, new Map([['A', 2]]));
  eq('sent + held fill the line', [part[0].applied, part[0].held, part[0].remaining], [1, 2, 0]);
}

console.log('\nallocating (fake database):');
function fakeDb({ stock, lines, lots = [], unsent = 0, outbox = true }) {
  const s = { stock, lines: lines.map((l) => ({ ...l })), lots: lots.map((l) => ({ ...l })), allocs: [], logs: [], outbox: [], sql: [] };
  s.query = async (text, p = []) => {
    const t = String(text).replace(/\s+/g, ' ').trim();
    s.sql.push(t);
    const rows = (r) => ({ rows: r, rowCount: r.length });
    if (t.includes('p62:lock-product')) return rows(p[0] in s.stock ? [{ stock: s.stock[p[0]] }] : []);
    if (t.includes('p62:queue')) return rows(s.lines.filter((l) => l.product_id === p[0] && l.backorder_qty > 0).map((l) => ({ ...l })));
    if (t.includes('p62:take-stock')) { s.stock[p[1]] = Number(p[0]); return rows([]); }
    if (t.includes('p62:fill-line')) { const l = s.lines.find((x) => x.workorder_items_id === p[1]); l.backorder_qty -= Number(p[0]); return rows([]); }
    if (t.includes('p62:lots')) {
      const [itemId, collectionId, , , n] = p;
      const pick = s.lots.filter((l) => l.status === 'In Stock' && l.collection_id === collectionId).slice(0, n);
      for (const l of pick) { l.status = 'Assigned'; l.workorder_items_id = itemId; }
      return rows(pick.map((l) => ({ lot_number: l.lot_number })));
    }
    if (t.includes('p62:unsent')) return rows([{ unsent }]);
    if (t.includes('p62:claimed')) { s.claimed = Number(p[0]); return rows([]); }
    if (t.includes('p62:listed')) return rows([{ listed: s.listed ?? 0, owed: s.lines[0]?.backorder_qty ?? 0 }]);
    if (t.includes('p62:sale-to-move')) return rows(s.sale ? [s.sale] : []);
    if (t.includes('p62:move-sale')) { s.moved = { wo: p[0], item: p[1], id: p[2] }; s.sale = null; return rows([]); }
    if (t.includes('p62:revivable')) { s.revivable = { wo: p[0], qty: Number(p[3]) }; return rows([]); }
    if (t.includes('p62:allocation')) { s.allocs.push({ item: p[0], qty: Number(p[3]), source: p[4], collection_id: p[5], lots: p[6], held: Number(p[7]) }); return rows([]); }
    if (/INSERT INTO workorder_logs/.test(t)) { s.logs.push({ wo: p[0], type: p[2], note: p[4] }); return rows([]); }
    if (/INSERT INTO woo_stock_outbox/.test(t)) { s.outbox.push({ wo: p[0], sku: p[1], qty: Number(p[2]), item: p[3], needsHuman: /needs_human/.test(t) }); return rows([]); }
    if (/to_regclass\('public.woo_stock_outbox'\)/.test(t)) return rows([{ t: outbox ? 'woo_stock_outbox' : null }]);
    if (/attname = '(kind|workorder_items_id|collection_id)'/.test(t)) return rows([{ has: outbox }]);
    return rows([]);
  };
  return s;
}
const L = (id, wo, qty, owed, salesperson = 'BR') => ({ workorder_items_id: id, workorder_id: wo, product_id: 'RACK', quantity: qty, backorder_qty: owed, salesperson });
const ON = { FEATURE_WOO_STOCK_SYNC: 'true' };
{
  const db = fakeDb({ stock: { RACK: 3 }, lines: [L(1, 41, 2, 2), L(2, 42, 2, 2)], lots: [1, 2, 3].map((n) => ({ lot_number: `L0000${n}`, collection_id: 9, status: 'In Stock' })) });
  const out = await B.allocateBackorders(db, ['RACK'], { source: 'collection', collectionId: 9, collectionName: 'Eltham', actorId: 'NK', env: {} });
  eq('stock left after filling', db.stock.RACK, 0);
  eq('first workorder is full, second still owed one', db.lines.map((l) => l.backorder_qty), [0, 1]);
  eq("the collection's lots go with the units", db.allocs.map((a) => a.lots), [['L00001', 'L00002'], ['L00003']]);
  check('each workorder gets a log line naming the source', db.logs.length === 2 && db.logs.every((l) => l.type === 'BACKORDER_ALLOCATED' && /Eltham/.test(l.note)), db.logs);
  check('the second says what is still owed', /1 still on backorder/.test(db.logs[1].note), db.logs[1]);
  eq('the caller is told who got what', out.allocated.map((a) => [a.workorder_id, a.quantity]), [[41, 2], [42, 1]]);
  eq('sync off → nothing for the website', db.outbox, []);
  const again = await B.allocateBackorders(db, ['RACK'], { source: 'collection', collectionId: 9, env: {} });
  eq('running it again gives nothing twice', [again.allocated.length, db.lines[1].backorder_qty], [0, 1]);
}
{
  const db = fakeDb({ stock: { RACK: 2 }, lines: [L(1, 41, 2, 2)], unsent: 2 });
  await B.allocateBackorders(db, ['RACK'], { source: 'collection', collectionId: 9, env: ON });
  eq('not on the website yet → held back, no website change', [db.allocs[0].held, db.outbox.length], [2, 0]);
}
{
  const db = fakeDb({ stock: { RACK: 2 }, lines: [L(1, 41, 2, 2)], unsent: 0 });
  const out = await B.allocateBackorders(db, ['RACK'], { source: 'collection', collectionId: 9, env: ON });
  eq('already on the website → taken off as a sale', db.outbox, [{ wo: 41, sku: 'RACK', qty: 2, item: 1, needsHuman: false }]);
  eq('that workorder is synced after the commit', out.websiteWorkorderIds, [41]);
}
{
  const db = fakeDb({ stock: { RACK: 1 }, lines: [L(1, 41, 1, 1, 'WB')], unsent: 0 });
  const out = await B.allocateBackorders(db, ['RACK'], { source: 'collection', collectionId: 9, env: ON });
  check('a website order (WB) is handed to GS, never automatic', db.outbox.length === 1 && db.outbox[0].needsHuman && out.websiteWorkorderIds.length === 0, db.outbox);
}

{
  // Review 3: a cancelled order's unit goes straight to the next backorder — nothing is sent to the website.
  const run = async (status, salesperson = 'BR', to = 'BR') => {
    const db = fakeDb({ stock: { RACK: 1 }, lines: [L(2, 42, 1, 1, to)] });
    db.sale = { id: 77, qty: '1', status, result: { action: 'soldout' } };
    const returned = [{ workorder_id: 41, workorder_items_id: 1, product_id: 'RACK', quantity: 1, salesperson, ecommerce: true }];
    const out = await B.allocateBackorders(db, ['RACK'], { source: 'returned', returned, env: ON });
    return { db, out, left: returned[0].quantity };
  };
  const sent = await run('sent');
  eq('its sale row moves to the new workorder', sent.db.moved, { wo: 42, item: 2, id: 77 });
  eq('no new sale, no sync, nothing left to add back', [sent.db.outbox, sent.out.websiteWorkorderIds, sent.left], [[], [], 0]);
  eq('the cancelled order can be reopened (a closed sale to revive)', sent.db.revivable, { wo: 41, qty: 1 });
  eq('a sale that never went out goes out for the new workorder', (await run('pending')).out.websiteWorkorderIds, [42]);
  const swap = await run('pending', 'BR', 'WB');
  eq('an unsent ordinary sale is not turned into a website order', [swap.db.moved, swap.left, swap.db.outbox[0].needsHuman], [undefined, 1, true]);
  const db = fakeDb({ stock: { RACK: 0 }, lines: [L(5, 45, 2, 2)] }); db.listed = 1;
  eq('already on the website before its stock is applied → comes off when backordered', [await B.claimListedUnits(db, { workorder_id: 45, workorder_items_id: 5, product_id: 'RACK', salesperson: 'BR' }, { env: ON }), db.claimed, db.outbox.length], [1, 1, 1]);
  check('a cancelled website order warns that WooCommerce may restock it', (await run('sent', 'WB')).db.logs.some((l) => /WooCommerce puts the stock back/.test(l.note)));
}

console.log('\nticking Backorder:');
{
  const run = async (stock, qty) => { try { return await B.owedForBackorder(fakeDb({ stock: { RACK: stock }, lines: [] }), { sku: 'RACK', quantity: qty }); } catch (e) { return [e.status, e.message]; } };
  eq('nothing in stock → the whole line is owed', await run(0, 2), 2);
  eq('one of three in stock → that one is taken, two owed', await run(1, 3), 2);
  const full = await run(3, 2);
  check('enough in stock → refused (it is not a backorder)', full[0] === 409 && /in stock/i.test(full[1]), full);
  const bad = await run(0, 0);
  check('a quantity of 0 is refused', bad[0] === 400, bad);
}

console.log('\nputting an existing item on backorder:');
{
  const line = { workorder_items_id: 1, product_id: 'RACK', quantity: '3', status: 'Not in Workshop', is_custom: false, backordered_at: null };
  const run = async (stock, over = {}, n = 2, lotCount = 0) => {
    const db = fakeDb({ stock: { RACK: stock }, lines: [L(1, 41, 3, 0)] });
    const q = db.query;
    db.query = async (t, p) => (String(t).includes('p62:lots-on-line') ? { rows: [{ n: lotCount }], rowCount: 1 } : q(t, p));
    try { await B.raiseBackorder(db, { ...line, ...over }, n, { workorderId: 41, salesperson: 'BR', actorId: 'BR', env: {} }); return { ok: true, stock: db.stock.RACK, log: db.logs[0] }; }
    catch (e) { return { status: e.status, msg: e.message }; }
  };
  const ok = await run(0);
  check('two of three go on backorder; stock is not given back; it is logged', ok.ok && ok.stock === 0 && ok.log.type === 'ITEM_BACKORDERED', ok);
  eq('refused: more than the item has, in the workshop, done before, lot assigned, in stock',
    [(await run(0, {}, 4)).status, (await run(0, { status: 'In Workshop' })).status, (await run(0, { backordered_at: 'x' })).status, (await run(0, {}, 3, 1)).status, (await run(2)).status],
    [400, 409, 409, 409, 409]);
  const { workshopPutViolations } = await import('../lib/workshopAccess.js');
  eq('workshop logins cannot do it', workshopPutViolations({ items: [{ workorder_items_id: 1, backorder: 1 }] }), ['items.backorder']);
}

console.log('\nOther (custom) items, which have no stock (owner, 23 Dec 2026):');
{
  const item = { workorder_items_id: 7, product_id: 'OTHER', is_custom: true, custom_description: 'Custom rig', quantity: '2', status: 'Not in Workshop', backordered_at: null, backorder_qty: 0 };
  const run = async (fn, over = {}) => {
    const db = { sql: [], logs: [], query: async (t, p = []) => { db.sql.push(String(t)); if (/workorder_logs/.test(t)) db.logs.push(p); return { rows: [{ stock: 9, n: 9 }], rowCount: 1 }; } };
    try { const out = await fn(db, { ...item, ...over }); return { out, db, touched: db.sql.some((t) => /UPDATE product\b|p62:lock-product|woo_stock_outbox|product_lots/.test(t)) }; } catch (e) { if (!e.status) throw e; return { status: e.status, msg: e.message }; }
  };
  const ctx = { workorderId: 41, salesperson: 'BR', actorId: 'BR', env: ON };
  const up = await run((db, l) => B.raiseBackorder(db, l, 2, ctx));
  check('can be put on backorder; stock, lots and the website are never touched; named in the log', up.out === 0 && !up.touched && /Custom rig/.test(up.db.logs[0][4]), up);
  const arrive = (n, of) => (db, l) => B.markArrived(db, l, n, { ...ctx, of });
  const got = await run(arrive(1, 2), { backorder_qty: 2, backordered_at: 'x' });
  check('marked as arrived by hand, some at a time', got.out === 1 && !got.touched && /1 still on backorder/.test(got.db.logs[0][4]), got);
  eq('only custom items, only what is owed', [(await run(arrive(1, 1), { is_custom: false, backorder_qty: 1 })).status, (await run(arrive(3, 2), { backorder_qty: 2 })).status, (await run(arrive(1, 0))).status], [400, 400, 409]);
  eq('refused when the page was out of date, so one arrival is never counted twice', [(await run(arrive(2, 5), { backorder_qty: 3 })).status, (await run(arrive(2), { backorder_qty: 3 })).status], [409, 409]);
  eq('the OTHER product is refused on a line that is not custom', (await run((db, l) => B.raiseBackorder(db, l, 1, ctx), { is_custom: false })).status, 400);
  check('ticked by mistake as arrived: can go back on backorder', (await run((db, l) => B.raiseBackorder(db, l, 1, ctx), { backordered_at: 'x' })).out === 0);
  const plan = B.planIncoming([{ workorder_items_id: 7, sku: 'OTHER', is_custom: true, backorder_qty: 1 }], [{ collection_id: 1, sku: 'OTHER', quantity: 5, name: 'X' }]);
  eq('no place in line and no guessed collection', [plan[0].position, plan[0].expected], [null, []]);
  const src = readFileSync(new URL('../lib/backorders.js', import.meta.url), 'utf8');
  check('stock coming in is never given to a custom item', /AND wi\.backorder_qty > 0 AND NOT wi\.is_custom/.test(src));
  const { workshopPutViolations } = await import('../lib/workshopAccess.js');
  eq('workshop logins cannot mark arrivals', workshopPutViolations({ items: [{ workorder_items_id: 1, arrived: 1 }] }), ['items.arrived']);
}

console.log('\nwho may see the list:');
{
  const res = () => { const r = { code: 200, setHeader() {}, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
  const as = (id, roles) => ({ method: 'GET', query: {}, headers: { authorization: `Bearer ${jwt.sign({ id, roles }, process.env.JWT_SECRET)}` } });
  const client = { released: 0, release() { this.released += 1; }, query: async () => ({ rows: [], rowCount: 0 }) };
  const call = async (req) => { const r = res(); await B.handleBackorders(req, r, { getClient: async () => client }); return r; };
  eq('no login → 401', (await call({ method: 'GET', query: {}, headers: {} })).code, 401);
  eq('technician and the workshop kiosk → 403', [(await call(as('TE', ['technician']))).code, (await call(as('WK', ['admin']))).code], [403, 403]);
  const before = await call(as('BR', ['sales']));
  eq('before migration 0029 → an empty, not-ready list', [before.code, before.body.ready, before.body.waiting], [200, false, []]);
  eq('POST is refused', (await call({ ...as('BR', ['sales']), method: 'POST' })).code, 405);
  check('every connection is released', client.released === 1, client.released);
}

console.log('\nthe note on a workorder says which collection:');
{
  const workorder = (await import('../lib/handlers/workorder.js')).default;
  const res = () => { const r = { code: 200, setHeader() {}, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
  // Invoice 42 is second in line: 41 takes the January collection, so 42 waits for February.
  const waiting = [{ workorder_items_id: 1, workorder_id: 41, sku: 'RACK', backorder_qty: 1 }, { workorder_items_id: 2, workorder_id: 42, sku: 'RACK', backorder_qty: 1 }];
  const incoming = [['Bay Gym', 11, '2027-02-01'], ['Anytime Wyoming', 10, '2027-01-04']].map(([name, id, date]) => ({ collection_id: id, name, sku: 'RACK', quantity: 1, collection_date: date, status: 'Confirmed' }));
  const run = async ({ id = 'BR', roles = ['sales'], query = {}, ready = true, owed = 1, fail = '' } = {}) => {
    const sql = [];
    const item = { workorder_items_id: 2, product_id: 'RACK', quantity: 1, status: 'Not in Workshop', ...(ready ? { backorder_qty: owed } : {}) };
    const log = { id: 1, event_type: 'BACKORDER_ALLOCATED', notes_log: '1 × RACK came in from collection Eltham #2 Gym #9 (lot L00001) — 1 still on backorder' };
    const client = { release() {}, query: async (text) => {
      const t = String(text); sql.push(t);
      const rows = (r) => ({ rows: r, rowCount: r.length });
      if (fail && t.includes(fail)) throw new Error('lookup down');
      if (t.includes('p62:ready')) return rows([{ ready }]);
      if (t.includes('p62:waiting')) return rows(waiting);
      if (t.includes('p62:incoming')) return rows(incoming);
      if (/WITH base AS/.test(t)) return rows([{ workorder_id: 42, status: 'Work Ordered' }]);
      if (/FROM workorder_logs l/.test(t)) return rows([log]);
      if (/GROUP BY wo\.workorder_id/.test(t)) return rows([{ workorder_id: 42, items: [item] }]);
      if (/wi\.item_sn, wi\.is_custom/.test(t)) return rows([item]);
      return rows([]);
    } };
    const r = res();
    await workorder({ method: 'GET', query, body: {}, headers: { 'x-user-id': id, authorization: `Bearer ${jwt.sign({ id, roles }, process.env.JWT_SECRET)}` } }, r, [], { getClient: async () => client, env: {} });
    const wo = Array.isArray(r.body) ? r.body[0] : r.body;
    return { code: r.code, json: JSON.stringify(r.body), item: wo.items[0], activity: wo.activity, looked: sql.some((t) => /p62:(waiting|incoming)/.test(t)), sql };
  };
  const quiet = async (fn) => { const e = console.error; const said = []; console.error = (...a) => said.push(a.join(' ')); try { return [await fn(), said]; } finally { console.error = e; } };
  for (const [name, query] of [['list', {}], ['single', { id: '42' }]]) {
    const ok = await run({ query });
    eq(`${name}: second in line gets the second collection`, ok.item.backorder_expected, [{ collection_id: 11, name: 'Bay Gym', collection_date: '2027-02-01', status: 'Confirmed', quantity: 1 }]);
    for (const [id, roles] of [['TE', ['technician']], ['WS', ['workshop']], ['WK', ['admin']]]) {
      const w = await run({ query, id, roles });
      check(`${name}: ${id} (workshop login) gets no collection name or date, still sees what is owed`, w.code === 200 && w.item.backorder_qty === 1 && !w.looked && !/Bay Gym|Wyoming|Eltham|2027|expected/.test(w.json), w.json);
    }
    for (const fail of ['p62:waiting', 'p62:incoming']) {
      const [bad, said] = await quiet(() => run({ query, fail }));
      check(`${name}: ${fail} failing leaves the workorder as it was, and is logged`, bad.code === 200 && bad.item.backorder_qty === 1 && !('backorder_expected' in bad.item) && said.some((s) => /lookup down/.test(s)), bad.json);
    }
    eq(`${name}: nothing owed, or before 0029 → no lookup`, [(await run({ query, owed: 0 })).looked, (await run({ query, ready: false })).looked], [false, false]);
  }
  check('the list sends the item id the lookup needs', (await run()).sql.some((t) => /'workorder_items_id', wi\.workorder_items_id/.test(t)));
  eq('workshop activity keeps the units and lot, not the collection', (await run({ query: { id: '42' }, id: 'TE', roles: ['technician'] })).activity[0].notes_log, '1 × RACK came in (lot L00001) — 1 still on backorder');
  check('other logins still see it in the activity', /Eltham/.test((await run({ query: { id: '42' } })).activity[0].notes_log));
}

console.log('\nwired in:');
{
  const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const wo = src('lib/handlers/workorder.js');
  check('one-segment route', /case 'backorders'/.test(src('api/[...path].js')));
  check('Completed is refused while units are owed (item and workorder)', (wo.match(/BACKORDER_NOT_COMPLETE/g) || []).length >= 3);
  check('collections allocate inside the apply transaction', /allocateBackorders\([\s\S]*?await client\.query\('COMMIT'\);[\s\S]*?waitlistNotified/.test(src('lib/handlers/collections.js')));
  check('a manual stock edit allocates too', /allocateBackorders\(/.test(src('lib/products.js')));
  check('a stale product edit is refused, and only a real increase allocates', /Stock changed from/.test(src('lib/products.js')) && /if \(hasBackorders && rose\)/.test(src('lib/products.js')));
  check('a lot cannot go on units still on backorder', /p62:lots-on-line/.test(src('lib/handlers/lots.js')) && /backorder_qty/.test(src('lib/workshopFind.js')));
  check('deliveries and run sheets say what is on backorder', (src('lib/handlers/delivery.js').match(/ON BACKORDER/g) || []).length === 2 && /ON BACKORDER/.test(src('lib/handlers/logistics.js')));
  check('a deadlock is retried once, never looped', ['workorder', 'collections'].every((f) => /'40P01' && !deps\.retried/.test(src(`lib/handlers/${f}.js`))));
  check('migration down refuses while units are owed', /RAISE EXCEPTION/.test(src('db/migrations/0029_backorders_down.sql')));
}
console.log(`\n${passed} checks passed`);
