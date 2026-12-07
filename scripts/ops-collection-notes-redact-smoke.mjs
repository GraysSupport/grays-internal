// scripts/ops-collection-notes-redact-smoke.mjs — offline smoke for P9 (owner approved, Dec 2026):
// workshop logins (technician / workshop without an office role, and the WK kiosk) never see a
// collection's free-text notes.
//
// Since G24 (2 Nov 2026) collections are closed to workshop logins — but the dashboard's
// "Collections This Week / Next Week" counts are shown to them (unlinked), and since P7/SEC1 every
// dashboard call carries the login, so those counts were refused ("Not available"). P9 lets a
// workshop login read the collection LIST only, as a redacted projection: id, date and status only —
// never the notes, description or extraction costs. Detail, items, carriers, website and every
// write stay refused (G24). Everyone else sees collections exactly as before.
//
// Fake pg clients only — no network, no database, no secrets.
//
//   node scripts/ops-collection-notes-redact-smoke.mjs

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p9_smoke_secret';

const jwt = (await import('jsonwebtoken')).default;
const access = await import('../lib/workshopAccess.js');
const { apiLoginGate } = await import('../lib/apiLogin.js');
const collectionsHandler = (await import('../lib/handlers/collections.js')).default;

let passed = 0;
function check(name, cond, detail) {
  if (!cond) {
    console.error(`  ✗ FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
    process.exit(1);
  }
  passed += 1;
  console.log(`  ✓ ${name}`);
}

// users table as prod has it: technicians, WS = workshop role, WK kiosk = admin, GA admin, GS superadmin.
const USERS = {
  ED: { access: 'technician', roles: ['technician'] },
  WS: { access: 'staff', roles: ['workshop'] },
  WK: { access: 'admin', roles: ['admin'] },
  GA: { access: 'admin', roles: ['admin'] },
  GS: { access: 'superadmin', roles: ['superadmin'] },
  SF: { access: 'staff', roles: ['staff'] },
  MX: { access: 'technician', roles: ['technician', 'logistics'] },
};
const NOTE = 'Call Dave on 0400 111 222 — gate code 4471';
const COLL = {
  id: 5, name: 'Anytime Fitness Altona', suburb: 'Altona', state: 'VIC', description: 'Strip-out, rear dock',
  removalist_id: 2, removalist_name: 'Fast Movers', collection_date: '2026-12-09', status: 'Booked',
  notes: NOTE, est_extraction: '1795.00', act_extraction: '1650.00', inventory_applied_at: null,
};
const COLL2 = { ...COLL, id: 6, name: 'Gym Two', notes: 'Second note', collection_date: '2026-12-15' };
const ITEM = { collection_items_id: 1, collection_id: 5, product_sku: 'TREAD', quantity: 2, purchase_price: '900', notes: 'Item note', name: 'Treadmill', brand: 'Life' };

function fakeClient() {
  const c = {
    sql: [], released: false,
    release() { c.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      c.sql.push({ t, params });
      if (/FROM users u LEFT JOIN user_roles/i.test(t)) {
        const u = USERS[String(params[0]).toUpperCase()];
        return { rows: u ? [{ access: u.access, roles: u.roles }] : [] };
      }
      if (/FROM collection_items/i.test(t)) return { rows: [{ ...ITEM }] };
      if (/FROM collections c/i.test(t) && /WHERE c\.id = \$1/i.test(t)) return { rows: [{ ...COLL }] };
      if (/FROM collections c/i.test(t)) return { rows: [{ ...COLL }, { ...COLL2 }] };
      if (/FROM removalist/i.test(t)) return { rows: [{ id: 2, name: 'Fast Movers', phone: '0400', email: 'm@x' }] };
      return { rows: [], rowCount: 0 };
    },
  };
  return c;
}
function fakeRes() {
  const res = { statusCode: 200, body: undefined, headers: {} };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@graysfitness.com.au`, roles }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;

/** A request as the router hands it on: signed login, then the SEC1 gate stamps x-user-id. */
async function call({ id, roles, method = 'GET', query = {}, body = {}, claim } = {}) {
  const headers = { authorization: bearer(id, roles) };
  if (claim) headers['x-user-id'] = claim;
  const req = { method, query, body, headers };
  const gate = apiLoginGate('collections', req);
  if (!gate.ok) throw new Error('gate refused a signed login');
  const client = fakeClient();
  const res = fakeRes();
  await collectionsHandler(req, res, [], { getClient: async () => client });
  return { res, client };
}
const hasNotes = (x) => JSON.stringify(x ?? null).includes(NOTE) || JSON.stringify(x ?? null).includes('Second note');
const rowsOf = (body) => (Array.isArray(body) ? body : []);
const EXACT_KEYS = ['collection_date', 'id', 'status'];
const exactKeys = (row) => JSON.stringify(Object.keys(row || {}).sort()) === JSON.stringify(EXACT_KEYS);
const writes = (client) => client.sql.filter((q) => /^(INSERT|UPDATE|DELETE|BEGIN)/i.test(q.t));

console.log('P9 — the redaction helper');
check('workshopAccess exports redactCollection', typeof access.redactCollection === 'function');
{
  const r = access.redactCollection({ ...COLL });
  check('redactCollection drops notes', r && !('notes' in r));
  check('…and the free-text description', !('description' in r));
  check('…and the extraction costs', !('est_extraction' in r) && !('act_extraction' in r));
  check('…keeps what the dashboard counts on (id, collection_date, status)', r.id === 5 && r.collection_date === '2026-12-09' && r.status === 'Booked');
  check('…and EXACTLY those keys — no free-text name, suburb, state or removalist', exactKeys(r), JSON.stringify(Object.keys(r)));
  check('…keeps a column the database adds later out (allow-list, not deny-list)', !('supplier_phone' in access.redactCollection({ ...COLL, supplier_phone: '0400' })));
  check('…passes null through', access.redactCollection(null) === null);
}

console.log('\nP9 — restricted logins: the list, without notes');
for (const [who, id, roles] of [
  ['technician', 'ED', ['technician']],
  ['workshop role', 'WS', ['workshop']],
  ['WK kiosk (an admin login)', 'WK', ['admin']],
]) {
  const { res, client } = await call({ id, roles });
  check(`${who}: dashboard list GET answers 200`, res.statusCode === 200, JSON.stringify(res.body));
  check(`${who}: every collection is still counted`, rowsOf(res.body).length === 2);
  check(`${who}: no collection carries notes`, rowsOf(res.body).every((c) => !('notes' in c)) && !hasNotes(res.body));
  check(`${who}: no extraction costs either`, !JSON.stringify(res.body).includes('1795') && !JSON.stringify(res.body).includes('1650'));
  check(`${who}: dates survive for the week counts`, rowsOf(res.body).every((c) => typeof c.collection_date === 'string'));
  check(`${who}: every row has EXACTLY id, collection_date, status`, rowsOf(res.body).every(exactKeys), JSON.stringify(rowsOf(res.body)[0]));
  check(`${who}: no collection name (free text) reaches them`, !JSON.stringify(res.body).includes('Anytime Fitness') && !JSON.stringify(res.body).includes('Gym Two'));
  check(`${who}: the client is released`, client.released === true);
  for (const completed of ['true', 'false']) {
    const r = await call({ id, roles, query: { completed } });
    check(`${who}: ?completed=${completed} list has no notes`, r.res.statusCode === 200 && !hasNotes(r.res.body));
  }
}

console.log('\nP9 — restricted logins: the single collection and everything else stays closed (G24)');
for (const [who, id, roles] of [['technician', 'ED', ['technician']], ['WK kiosk', 'WK', ['admin']]]) {
  const single = await call({ id, roles, query: { id: '5' } });
  check(`${who}: single collection → 403, no notes`, single.res.statusCode === 403 && !hasNotes(single.res.body));
  const withItems = await call({ id, roles, query: { id: '5', include: 'items' } });
  check(`${who}: single collection with items → 403, no notes`, withItems.res.statusCode === 403 && !hasNotes(withItems.res.body) && !JSON.stringify(withItems.res.body).includes('Item note'));
  const items = await call({ id, roles, query: { resource: 'items', collection_id: '5' } });
  check(`${who}: collection items → 403`, items.res.statusCode === 403 && !JSON.stringify(items.res.body).includes('Item note'));
  const carriers = await call({ id, roles, query: { resource: 'carriers' } });
  check(`${who}: carriers (removalist contacts) → 403`, carriers.res.statusCode === 403);
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    const w = await call({ id, roles, method, query: method === 'POST' ? {} : { id: '5' }, body: { name: 'x', notes: 'y' } });
    check(`${who}: ${method} → 403, nothing written`, w.res.statusCode === 403 && writes(w.client).length === 0);
  }
}

console.log('\nP9 — a claimed x-user-id cannot unlock notes');
{
  const r = await call({ id: 'ED', roles: ['technician'], claim: 'GS' });
  check('technician login claiming GS (superadmin) → still no notes', r.res.statusCode === 200 && !hasNotes(r.res.body));
  const r2 = await call({ id: 'WK', roles: ['admin'], claim: 'GA' });
  check('WK kiosk claiming GA (admin) → still no notes', r2.res.statusCode === 200 && !hasNotes(r2.res.body));
  const r3 = await call({ id: 'ED', roles: ['technician'], claim: 'GS', query: { id: '5' } });
  check('technician claiming GS on the single collection → still 403', r3.res.statusCode === 403 && !hasNotes(r3.res.body));
  // Handler reached without the router's gate (defence in depth): the signed login still decides.
  const req = { method: 'GET', query: {}, body: {}, headers: { authorization: bearer('ED', ['technician']), 'x-user-id': 'GS' } };
  const res = fakeRes();
  await collectionsHandler(req, res, [], { getClient: async () => fakeClient() });
  check('…even if the handler is reached without the gate overwriting the header', res.statusCode === 200 && !hasNotes(res.body));
}

console.log('\nP9 — everyone else sees notes exactly as before');
for (const [who, id, roles] of [
  ['superadmin', 'GS', ['superadmin']],
  ['admin', 'GA', ['admin']],
  ['staff', 'SF', ['staff']],
  ['technician who is also logistics', 'MX', ['technician', 'logistics']],
]) {
  const list = await call({ id, roles });
  check(`${who}: list keeps notes and every column`, list.res.statusCode === 200 && rowsOf(list.res.body)[0].notes === NOTE
    && rowsOf(list.res.body)[0].est_extraction === '1795.00' && rowsOf(list.res.body)[0].description === COLL.description);
  const single = await call({ id, roles, query: { id: '5' } });
  check(`${who}: single collection keeps notes`, single.res.statusCode === 200 && single.res.body.notes === NOTE);
  const withItems = await call({ id, roles, query: { id: '5', include: 'items' } });
  check(`${who}: single + items keeps notes`, withItems.res.statusCode === 200 && withItems.res.body.collection.notes === NOTE && withItems.res.body.items[0].notes === 'Item note');
}

console.log(`\n✅ P9 collection notes redaction smoke: ${passed} checks passed`);
