// scripts/website-drift-lighter-smoke.mjs — offline smoke for P50 (owner approved 16 Dec 2026): lighter
// website-drift plumbing. Strictly read-only toward the website; mock/fake only — never the live site.
//
//   1. The weekly drift report gives its database connection back BEFORE it reads the website (the slow
//      part), and takes one again only for the single INSERT — as "Check now" already does.
//   2. GET /api/website-stock?resource=report&summary=1 → counts only (no rows) for the dashboard tile.
//
//   node scripts/website-drift-lighter-smoke.mjs

import { readFileSync } from 'node:fs';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p50-smoke-secret';
const jwt = (await import('jsonwebtoken')).default;
const { runWeeklyDriftReport, handleWebsiteStock, handleWebsiteStockDrift } = await import('../lib/websiteStockView.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const flat = (t) => String(t).replace(/\s+/g, ' ').trim();

const PORTAL = [
  { sku: 'A-1', name: 'Bike', brand: 'b', stock: 2 },
  { sku: 'B-2', name: 'Rower', brand: 'b', stock: 0 },
  { sku: 'C-3', name: 'Rack', brand: 'b', stock: 5 },
];

/** A fake pool: counts connections checked out right now, and the peak while the website is read. */
function fakePool() {
  const pool = { out: 0, opened: 0, inserts: [], outDuringWebsite: [], sql: [] };
  pool.getClient = async () => {
    pool.out += 1; pool.opened += 1;
    let released = false;
    return {
      async query(text, params = []) {
        const t = flat(text);
        pool.sql.push(t);
        if (/to_regclass\('public.integration_sync_log'\)/.test(t)) return { rows: [{ t: 'integration_sync_log' }] };
        if (/^SELECT sku, name, brand, stock FROM product/i.test(t)) return { rows: PORTAL };
        if (/^INSERT INTO integration_sync_log/i.test(t)) { pool.inserts.push(JSON.parse(params[2])); return { rows: [] }; }
        return { rows: [] };
      },
      release() { if (!released) { released = true; pool.out -= 1; } },
    };
  };
  return pool;
}
/** A fake website (read-only API surface): records how many DB connections were out at each read. */
function fakeSite(pool) {
  const site = { reads: 0, writes: 0,
    async findProductsBySkus(list) {
      site.reads += 1;
      pool.outDuringWebsite.push(pool.out);
      await new Promise((r) => setTimeout(r, 5));
      return list.map((sku, j) => ({ id: j + 1, sku, stock_quantity: sku === 'C-3' ? 4 : PORTAL.find((p) => p.sku === sku).stock, manage_stock: true, status: 'publish' }));
    },
    async updateProduct() { site.writes += 1; }, async createDraftProduct() { site.writes += 1; },
  };
  return site;
}

console.log('1. weekly report holds no connection while it reads the website');
{
  const pool = fakePool();
  const site = fakeSite(pool);
  const r = await runWeeklyDriftReport(pool.getClient, { env: {}, woo: site, deadline: Date.now() + 10000 });
  check('report stored (one INSERT), status ok, one mismatch (C-3: 5 vs 4)', r.ok === true && r.status === 'ok' && pool.inserts.length === 1 && pool.inserts[0].counts.mismatches === 1, JSON.stringify(r));
  check('ZERO database connections were out while the website was being read', site.reads > 0 && pool.outDuringWebsite.every((n) => n === 0), JSON.stringify(pool.outDuringWebsite));
  check('two short borrows (portal list, then the INSERT), both given back', pool.opened === 2 && pool.out === 0);
  check('the website was only read, never written', site.writes === 0);
}
{
  const pool = fakePool();
  const site = fakeSite(pool);
  await handleWebsiteStockDrift({ method: 'GET', headers: { authorization: 'Bearer s50' } }, { status() { return this; }, json() { return this; }, setHeader() {} },
    { getClient: pool.getClient, env: { CRON_SECRET: 's50' }, report: (g, o) => runWeeklyDriftReport(g, { ...o, woo: site }) });
  check('the cron path (GET /api/website-stock-drift) also holds nothing during the website read', site.reads > 0 && pool.outDuringWebsite.every((n) => n === 0) && pool.out === 0, JSON.stringify(pool.outDuringWebsite));
}
{
  const pool = fakePool();
  const failing = { async findProductsBySkus() { throw new Error('boom'); } };
  const r = await runWeeklyDriftReport(pool.getClient, { env: {}, woo: failing, deadline: Date.now() + 2000 });
  check('a website failure still stores a partial report and leaves no connection out', pool.out === 0 && r.status === 'partial' && pool.inserts.length === 1, JSON.stringify(r));
}
{
  const pool = fakePool();
  const c = await pool.getClient();
  const site = fakeSite(pool);
  await runWeeklyDriftReport(c, { env: {}, woo: site, deadline: Date.now() + 10000 });
  check('older callers passing a client keep the old behaviour (caller owns and releases it)', pool.inserts.length === 1 && pool.out === 1);
  c.release();
}
{
  const pool = fakePool();
  const r = await runWeeklyDriftReport(pool.getClient, { env: {} });
  check('website not set up → skipped before any connection is taken', r.skipped === true && pool.opened === 0);
}

{
  // Review m5: every failure path gives its connections back.
  const failingPool = (failOn) => {
    const pool = fakePool();
    const base = pool.getClient;
    let borrows = 0;
    pool.getClient = async () => {
      borrows += 1;
      if (failOn === 'second-connect' && borrows === 2) throw new Error('pool exhausted');
      const c = await base();
      const q = c.query.bind(c);
      c.query = async (t, p) => {
        const s = flat(t);
        if (failOn === 'table-check' && /to_regclass\('public.integration_sync_log'\)/.test(s)) throw new Error('db down');
        if (failOn === 'insert' && /^INSERT INTO integration_sync_log/i.test(s)) throw new Error('insert failed');
        return q(t, p);
      };
      return c;
    };
    return pool;
  };
  for (const failOn of ['table-check', 'insert', 'second-connect']) {
    const pool = failingPool(failOn);
    const r = await runWeeklyDriftReport(pool.getClient, { env: {}, woo: fakeSite(pool), deadline: Date.now() + 5000 });
    check(`review m5: failure at ${failOn} → ok:false, no connection left out`, r.ok === false && pool.out === 0, JSON.stringify({ r, out: pool.out }));
  }
}

console.log('\n2. counts-only report for the dashboard tile (?resource=report&summary=1)');
const tok = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;
function reportDb() {
  const db = { sql: [], released: 0, async query(text) {
    const t = flat(text);
    db.sql.push(t);
    if (/to_regclass\('public.integration_sync_log'\)/.test(t)) return { rows: [{ t: 'integration_sync_log' }] };
    if (/p50:report-summary/.test(t)) return { rows: [{ created_at: '2026-12-14T21:00:00Z', status: 'ok', error: null, counts: { checked: 965, unknown: 0, mismatches: 3, notOnWebsite: 1 }, checked_at: '2026-12-14T21:00:05Z', source: 'live' }] };
    if (/FROM integration_sync_log/.test(t)) return { rows: [{ created_at: '2026-12-14T21:00:00Z', status: 'ok', error: null, payload: { checkedAt: 'x', source: 'live', counts: { checked: 965 }, rows: [{ sku: 'A' }, { sku: 'B' }] } }] };
    return { rows: [] };
  }, release() { db.released += 1; } };
  return db;
}
async function call(query, auth = tok('GS', ['superadmin'])) {
  const db = reportDb();
  const res = { statusCode: 200, payload: null, headers: {} };
  res.status = (s) => { res.statusCode = s; return res; };
  res.json = (p) => { res.payload = p; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  let wooCalls = 0;
  const woo = new Proxy({}, { get: () => { wooCalls += 1; return async () => { throw new Error('the report must never call the website'); }; } });
  await handleWebsiteStock({ method: 'GET', query, headers: { authorization: auth } }, res, { getClient: async () => db, env: { WOO_STOCK_SYNC_VIEWERS: 'GS' }, woo });
  return { res, db, wooCalls };
}
{
  const s = await call({ resource: 'report', summary: '1' });
  const r = s.res.payload?.report;
  check('summary=1 → counts, status, when and source — and NO rows', s.res.statusCode === 200 && r && r.counts.mismatches === 3 && r.counts.notOnWebsite === 1 && r.checkedAt === '2026-12-14T21:00:05Z' && r.source === 'live' && r.status === 'ok' && !('rows' in r), JSON.stringify(s.res.payload));
  check('…the SQL reads only payload->counts / checkedAt / source (never the whole payload)', s.db.sql.some((t) => /p50:report-summary/.test(t) && /payload->'counts'/.test(t) && !/SELECT created_at, status, payload,/.test(t)));
  check('…never calls the website, connection released', s.wooCalls === 0 && s.db.released === 1);
  const full = await call({ resource: 'report' });
  check('without summary the full stored report (rows included) is unchanged', Array.isArray(full.res.payload?.report?.rows) && full.res.payload.report.rows.length === 2);
  const staff = await call({ resource: 'report', summary: '1' }, tok('GM', ['staff']));
  check('still superadmin only (others 403)', staff.res.statusCode === 403);
}

console.log('\n3. the dashboard tile asks for the summary');
{
  const dash = readFileSync(new URL('../src/pages/dashboard.js', import.meta.url), 'utf8');
  check("dashboard.js fetches '/api/website-stock?resource=report&summary=1'", /fetch\('\/api\/website-stock\?resource=report&summary=1'\)/.test(dash));
  const view = readFileSync(new URL('../lib/websiteStockView.js', import.meta.url), 'utf8');
  check('no website write anywhere in lib/websiteStockView.js (read-only toward the website)', !/updateProduct\(|createDraftProduct\(|method:\s*'(PUT|POST|PATCH|DELETE)'/.test(view));
}

console.log(`\nwebsite-drift-lighter smoke: ${passed} checks passed`);
