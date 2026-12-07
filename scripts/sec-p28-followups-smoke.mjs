// scripts/sec-p28-followups-smoke.mjs — P28 (owner approved): the five SEC1 code-review follow-ups.
// Fake pg clients only — no network, no database.
//
//   (a) one helper decides "is this a superadmin" (rbac isSuperadmin) — both former call sites use it
//   (b) login ids are normalised once (upper case) in the signed-token reader
//   (c) the delivery API rolls back an open transaction before answering 500
//   (d) GET /api/users: non-superadmins get id + name only; superadmin keeps the full list
//   (e) removing one collection line (DELETE ?resource=item) is superadmin only
//
//   node scripts/sec-p28-followups-smoke.mjs

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p28_smoke_secret';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://nobody:nothing@127.0.0.1:1/none';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(join(ROOT, p), 'utf8');

const jwt = (await import('jsonwebtoken')).default;
const rbac = await import('../lib/rbac.js');
const { canSeeWebsiteStockLog } = await import('../lib/wooStock.js');
const { apiLoginGate } = await import('../lib/apiLogin.js');
const { resolveWorkshopActor, isWorkshopRestricted } = await import('../lib/workshopAccess.js');
const { default: collectionsHandler } = await import('../lib/handlers/collections.js');
const { default: deliveryHandler } = await import('../lib/handlers/delivery.js');
const usersAdmin = await import('../lib/usersAdmin.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;
function fakeRes() {
  const res = { statusCode: 200, body: undefined, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}
const req = ({ method = 'GET', query = {}, headers = {}, body = {} }) => ({ method, query, headers, body });

// ---------------------------------------------------------------------------------------------
console.log('P28 (a) — one superadmin helper');
check('rbac exports isSuperadmin', typeof rbac.isSuperadmin === 'function');
const { isSuperadmin } = rbac;
for (const [roles, want] of [
  [['superadmin'], true], [['SuperAdmin'], true], [['admin', 'superadmin'], true],
  [['admin'], false], [['staff', 'sales'], false], [[], false], [undefined, false], [null, false],
]) {
  check(`isSuperadmin(${JSON.stringify(roles)}) → ${want}`, isSuperadmin(roles) === want);
  // Former call site 1 (wooStock canSeeWebsiteStockLog): a superadmin login always sees the lines.
  // An id outside the viewer list (ZZ), so only the role can grant it.
  check(`…website-stock viewer agrees for ${JSON.stringify(roles)}`,
    canSeeWebsiteStockLog({ id: 'ZZ', roles: roles || [] }, { WOO_STOCK_LOG_VIEWERS: '' }) === want);
}
// Former call site 2 (collections requireSuperadmin): the users.access value decides.
for (const [access, want] of [['superadmin', true], ['SUPERADMIN', true], ['admin', false], ['staff', false]]) {
  const db = { release() {}, async query(t, p = []) {
    const s = String(t).replace(/\s+/g, ' ');
    if (/SELECT id, access FROM users WHERE id/i.test(s)) return { rows: [{ id: p[0], access }] };
    return { rows: [], rowCount: 0 };
  } };
  const res = fakeRes();
  // reset-inventory-apply: the first thing after the guard is a lookup; a refused guard answers 403.
  await collectionsHandler(req({ method: 'POST', query: { resource: 'reset-inventory-apply', id: '3' }, headers: { authorization: bearer('GA', ['admin']) } }), res, [], { getClient: async () => db });
  check(`collections superadmin guard agrees with isSuperadmin for access "${access}"`,
    (res.statusCode !== 403) === want && isSuperadmin([access]) === want, `${res.statusCode} ${JSON.stringify(res.body)}`);
}
check('collections.js no longer hand-rolls the superadmin comparison',
  /isSuperadmin\(/.test(src('lib/handlers/collections.js')) && !/['"]superadmin['"]\s*\)?\s*[!=]==|[!=]==\s*['"]superadmin['"]/.test(src('lib/handlers/collections.js')));
check('wooStock.js no longer hand-rolls the superadmin comparison',
  /isSuperadmin\(/.test(src('lib/wooStock.js')) && !/[!=]==\s*['"]superadmin['"]/.test(src('lib/wooStock.js')));

// ---------------------------------------------------------------------------------------------
console.log('P28 (b) — login ids normalised once');
{
  const a = rbac.getAuthUser(req({ headers: { authorization: bearer('gs', ['superadmin']) } }));
  check('a lower-case id in the token reads back upper-case', a?.id === 'GS', JSON.stringify(a));
  const b = rbac.getAuthUser(req({ headers: { authorization: bearer(' ga ', ['admin']) } }));
  check('…and trimmed', b?.id === 'GA', JSON.stringify(b));
  const u = rbac.getAuthUser(req({ headers: { authorization: bearer('GS', ['superadmin']) } }));
  check('an upper-case id is unchanged', u?.id === 'GS');
  check('no id stays falsy (still refused by the login gate)',
    !rbac.getAuthUser(req({ headers: { authorization: bearer(undefined, ['staff']) } }))?.id);
}
{
  const r = req({ method: 'PUT', headers: { authorization: bearer('ga', ['admin']), 'x-user-id': 'GS' }, body: { user_id: 'GS' } });
  apiLoginGate('workorder', r);
  check('the login gate stamps the upper-case signed id (header + body)', r.headers['x-user-id'] === 'GA' && r.body.user_id === 'GA', JSON.stringify(r.headers));
}
{
  // The WK kiosk is an `admin` login — restricted by id. A lower-case token must not escape that.
  const db = { async query() { throw new Error('no lookup expected'); } };
  const lower = await resolveWorkshopActor(req({ headers: { authorization: bearer('wk', ['admin']) } }), db);
  const upper = await resolveWorkshopActor(req({ headers: { authorization: bearer('WK', ['admin']) } }), db);
  check('WK kiosk: lower-case token restricted exactly like upper-case', lower.restricted === true && upper.restricted === true && lower.id === 'WK' && upper.id === 'WK', JSON.stringify({ lower, upper }));
  // Signed GA + claimed "ga": the same person, not a different (looked-up) user.
  const same = await resolveWorkshopActor(req({ headers: { authorization: bearer('ga', ['admin']), 'x-user-id': 'GA' } }), db);
  check('signed "ga" and claimed "GA" are the same login (no lookup)', same.restricted === false && same.id === 'GA', JSON.stringify(same));
  check('isWorkshopRestricted still upper-cases a raw id', isWorkshopRestricted({ id: 'wk', roles: ['admin'] }) === true);
}
{
  // canSeeWebsiteStockLog by id (GM) — lower-case token treated the same.
  const a = rbac.getAuthUser(req({ headers: { authorization: bearer('gm', ['staff']) } }));
  check('marketing lead with a lower-case token still sees website-stock lines', canSeeWebsiteStockLog(a, {}) === true);
}

// ---------------------------------------------------------------------------------------------
console.log('P28 (c) — delivery API rolls back before a 500');
function throwingDeliveryDb(failOn) {
  const db = {
    sql: [], released: 0,
    release(err) { db.released += 1; db.releaseArg = err; },
    async query(text) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      db.sql.push(t);
      if (failOn.test(t)) { const e = new Error('boom: connection reset'); e.code = '08006'; throw e; }
      if (/FROM delivery WHERE delivery_id = \$1/i.test(t)) return { rows: [{ delivery_id: 7, workorder_id: 41, delivery_status: 'To Be Booked', cur_removalist_id: 3, cur_delivery_date: '2026-11-28' }] };
      if (/SELECT outstanding_balance FROM workorder/i.test(t)) return { rows: [{ outstanding_balance: '0' }] };
      if (/^INSERT INTO delivery/i.test(t)) return { rows: [{ delivery_id: 9, workorder_id: 41, delivery_status: 'To Be Booked' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  };
  return db;
}
const quietly = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };
for (const [label, method, query, body, failOn] of [
  ['PUT: the UPDATE throws', 'PUT', { id: '7' }, { notes: 'x' }, /^UPDATE delivery/i],
  ['PUT: the workorder log insert throws', 'PUT', { id: '7' }, { delivery_status: 'Booked for Delivery', removalist_id: 3, delivery_date: '2026-11-28' }, /^INSERT INTO workorder_logs/i],
  ['POST: the INSERT throws', 'POST', {}, { invoice_id: 'INV-1', customer_id: 7, delivery_state: 'VIC', workorder_id: 41 }, /^INSERT INTO delivery/i],
]) {
  const db = throwingDeliveryDb(failOn);
  const res = fakeRes();
  await quietly(() => deliveryHandler(req({ method, query, headers: { authorization: bearer('LG', ['logistics']), 'x-user-id': 'LG' }, body }), res, [], { getClient: async () => db }));
  const began = db.sql.indexOf('BEGIN');
  check(`${label} → ROLLBACK issued after BEGIN`, began >= 0 && db.sql.lastIndexOf('ROLLBACK') > began && !db.sql.includes('COMMIT'), JSON.stringify(db.sql));
  check(`${label} → clean 500 JSON`, res.statusCode === 500 && res.body && typeof res.body.error === 'string' && !/boom/.test(res.body.error), `${res.statusCode} ${JSON.stringify(res.body)}`);
  check(`${label} → connection released once`, db.released === 1);
}
{
  // A ROLLBACK that itself fails (dead connection) must not turn into an unhandled rejection.
  const db = throwingDeliveryDb(/^UPDATE delivery|^ROLLBACK/i);
  const res = fakeRes();
  await quietly(() => deliveryHandler(req({ method: 'PUT', query: { id: '7' }, headers: { authorization: bearer('LG', ['logistics']), 'x-user-id': 'LG' }, body: { notes: 'x' } }), res, [], { getClient: async () => db }));
  check('a failing ROLLBACK still answers 500 and releases', res.statusCode === 500 && db.released === 1);
  check('a failing ROLLBACK releases WITH the error, so pg drops the dead connection', !!db.releaseArg, String(db.releaseArg));
}
{
  // A clean ROLLBACK returns the connection to the pool (release() with no error).
  const db = throwingDeliveryDb(/^UPDATE delivery/i);
  const res = fakeRes();
  await quietly(() => deliveryHandler(req({ method: 'PUT', query: { id: '7' }, headers: { authorization: bearer('LG', ['logistics']), 'x-user-id': 'LG' }, body: { notes: 'x' } }), res, [], { getClient: async () => db }));
  check('a successful ROLLBACK releases the connection back to the pool (no error)', res.statusCode === 500 && db.released === 1 && !db.releaseArg);
}

// ---------------------------------------------------------------------------------------------
console.log('P28 (d) — GET /api/users');
check('usersAdmin exports listUsers', typeof usersAdmin.listUsers === 'function');
const FULL_ROWS = [
  { id: 'GS', name: 'Grays Super', email: 'gs@x', access: 'superadmin', podium_user_id: 'p1', roles: ['superadmin'] },
  { id: 'TE', name: 'Tech', email: 'te@x', access: 'technician', podium_user_id: null, roles: ['technician'] },
];
function usersDb() {
  const db = {
    sql: [], release() {},
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      db.sql.push({ t, params });
      // Answer only the columns the SQL actually asks for, so a narrowed SELECT is visible here.
      const cols = (t.match(/^SELECT (.*?) FROM users/i)?.[1] || '').split(',').map((c) => c.trim().replace(/^u\./, ''));
      const wantAll = cols.some((c) => /array_agg/.test(c)) || cols.includes('email');
      const rows = FULL_ROWS.filter((r) => !params[0] || r.access === params[0]).map((r) => {
        if (/SELECT \*|\bpassword\b/i.test(t)) return { ...r, password: '$2b$10$shouldneverbehere' };
        if (wantAll) return { ...r };
        const o = {};
        for (const c of cols) if (c in r) o[c] = r[c];
        return o;
      });
      return { rows };
    },
  };
  return db;
}
const listAs = async (auth, query = {}) => {
  const db = usersDb();
  const r = req({ method: 'GET', query, headers: auth ? { authorization: bearer(...auth) } : {} });
  return { out: await usersAdmin.listUsers(r, db), db };
};
{
  const { out, db } = await listAs(['GA', ['admin']]);
  check('admin: 200 with every user', out.status === 200 && Array.isArray(out.body) && out.body.length === 2, JSON.stringify(out));
  check('admin: only id + name (no email, access, roles, podium id)',
    out.body.every((u) => Object.keys(u).sort().join(',') === 'id,name'), JSON.stringify(out.body));
  check('admin: no password hash anywhere', !JSON.stringify(out.body).includes('$2b$'));
  check('admin: email is not even read from the database', !db.sql.some((q) => /email/i.test(q.t)), JSON.stringify(db.sql));
}
{
  const { out } = await listAs(['TE', ['technician']], { access: 'technician' });
  check('technician dropdown (?access=technician) for a non-superadmin: filtered, id + name',
    out.status === 200 && out.body.length === 1 && out.body[0].id === 'TE' && out.body[0].name === 'Tech' && !('email' in out.body[0]), JSON.stringify(out));
}
{
  // Review fix: a non-superadmin may only filter by technician — ?access=superadmin must not reveal
  // who the superadmins are. Any other value is ignored (the normal id + name list).
  const { out, db } = await listAs(['SF', ['staff']], { access: 'superadmin' });
  check('staff ?access=superadmin is NOT filtered to superadmins (whole id + name list)',
    out.status === 200 && out.body.length === 2 && out.body.every((u) => Object.keys(u).sort().join(',') === 'id,name'), JSON.stringify(out));
  check('…and no access value reaches the SQL', db.sql.every((q) => !q.params.length && !/WHERE/i.test(q.t)), JSON.stringify(db.sql));
  const t2 = await listAs(['SF', ['staff']], { access: 'admin' });
  check('staff ?access=admin is ignored too', t2.out.body.length === 2);
  const t3 = await listAs(['SF', ['staff']], { access: 'technician' });
  check('staff ?access=technician still filters', t3.out.body.length === 1 && t3.out.body[0].id === 'TE', JSON.stringify(t3.out));
}
{
  // Review fix: spoofed identity headers never widen the list — only the signed login counts.
  const db = usersDb();
  const r = req({ method: 'GET', query: {}, headers: { authorization: bearer('GA', ['admin']), 'x-user-access': 'superadmin', 'x-user-id': 'GS' } });
  const out = await usersAdmin.listUsers(r, db);
  check('admin token + spoofed x-user-access: superadmin / x-user-id: GS → still id + name only',
    out.status === 200 && out.body.length === 2 && out.body.every((u) => Object.keys(u).sort().join(',') === 'id,name'), JSON.stringify(out.body));
}
{
  const { out } = await listAs(['GS', ['superadmin']], { access: 'superadmin' });
  check('superadmin may still filter by any access value', out.status === 200 && out.body.length === 1 && out.body[0].id === 'GS' && 'email' in out.body[0], JSON.stringify(out.body));
}
{
  const { out } = await listAs(['gs', ['superadmin']]);
  check('superadmin: full list keeps email, access and roles', out.status === 200 && out.body.length === 2
    && out.body.every((u) => 'email' in u && 'access' in u && Array.isArray(u.roles)), JSON.stringify(out.body));
  check('superadmin: still no password hash', out.body.every((u) => !('password' in u)));
}
{
  const { out } = await listAs(null);
  check('no login → 401 (the router gate answers first; this is belt and braces)', out.status === 401);
}

// ---------------------------------------------------------------------------------------------
console.log('P28 (e) — removing one collection line is superadmin only');
function recordingDb() {
  const db = { sql: [], release() {}, async query(t) { db.sql.push(String(t).replace(/\s+/g, ' ').trim()); return { rows: [], rowCount: 1 }; } };
  return db;
}
const deleteLine = async (auth, extraHeaders = {}) => {
  const db = recordingDb();
  const res = fakeRes();
  await collectionsHandler(req({ method: 'DELETE', query: { resource: 'item' }, body: { collection_items_id: 55 },
    headers: { ...(auth ? { authorization: bearer(...auth) } : {}), ...extraHeaders } }), res, [], { getClient: async () => db });
  return { res, db };
};
for (const [label, auth, extra] of [
  ['admin', ['GA', ['admin']], {}],
  ['staff', ['SF', ['staff']], {}],
  ['logistics', ['LG', ['logistics']], {}],
  ['admin claiming x-user-id GS + x-user-access superadmin', ['GA', ['admin']], { 'x-user-id': 'GS', 'x-user-access': 'superadmin' }],
]) {
  const { res, db } = await deleteLine(auth, extra);
  check(`${label}: DELETE one line → 403, no DELETE issued`, res.statusCode === 403 && !db.sql.some((q) => /^DELETE FROM/i.test(q)), `${res.statusCode} ${JSON.stringify(res.body)} ${JSON.stringify(db.sql)}`);
  check(`${label}: the refusal says why`, /superadmin/i.test(res.body?.error || ''), JSON.stringify(res.body));
}
{
  const { res, db } = await deleteLine(null);
  check('no login → 401, no DELETE issued', res.statusCode === 401 && !db.sql.some((q) => /^DELETE FROM/i.test(q)));
}
{
  const { res, db } = await deleteLine(['GS', ['superadmin']]);
  check('superadmin: the line is removed (204)', res.statusCode === 204 && db.sql.some((q) => /^DELETE FROM collection_items WHERE collection_items_id = \$1/i.test(q)), `${res.statusCode} ${JSON.stringify(db.sql)}`);
}

console.log(`\nP28 smoke: ${passed} checks passed`);
