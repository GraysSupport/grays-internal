// scripts/website-drift-cron-slot-smoke.mjs — offline smoke for P25 (owner approved 14 Dec 2026): the
// Monday website drift report gets its OWN Vercel Cron slot (/api/website-stock-drift, weekly), so it
// has the whole function time instead of what was left after the daily stock retries (the 23 Nov
// report read 200 of 965 SKUs). The daily /api/website-stock-cron keeps running the retries only.
//
// Vercel Hobby (this project's plan) allows 100 cron jobs per project, each at most once a day
// (vercel.com/docs/cron-jobs/usage-and-pricing, updated 15 Jul 2026) — a weekly slot is allowed.
// Strictly read-only toward the website; proven here against the mock (WOO_MOCK), never the live site.
//
//   node scripts/website-drift-cron-slot-smoke.mjs

import { readFileSync } from 'node:fs';

const { handleWebsiteStockDrift, runWeeklyDriftReport, REPORT_DEADLINE_MS, isDriftDay } = await import('../lib/websiteStockView.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
function fakeRes() {
  const res = { statusCode: null, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}

console.log('vercel.json');
const vj = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const crons = vj.crons || [];
const daily = crons.filter((c) => c.path === '/api/website-stock-cron');
const drift = crons.filter((c) => c.path === '/api/website-stock-drift');
check('the daily retry cron is unchanged (20:00 UTC every day)', daily.length === 1 && daily[0].schedule === '0 20 * * *', JSON.stringify(crons));
check('the drift report has its own cron slot', drift.length === 1, JSON.stringify(crons));
check('…one path segment (two-segment /api/a/b paths 404 on this Vercel setup)', drift[0].path.split('/').filter(Boolean).length === 2);
const [min, hour, dom, mon, dow] = drift[0].schedule.split(' ');
check('…weekly: Sunday 21:00 UTC (one run a week — inside Hobby\'s once-a-day rule)', min === '0' && hour === '21' && dom === '*' && mon === '*' && dow === '0', drift[0].schedule);
check('…a different hour from the daily job, so the two never compete for the database', hour !== daily[0].schedule.split(' ')[1]);
check('…well under Hobby\'s 100 cron jobs per project', crons.length <= 100);
// Sunday 21:00 UTC = Monday 08:00 AEDT (summer) / 07:00 AEST (winter); Hobby may fire up to 59 min late.
for (const at of ['2026-12-13T21:00:00Z', '2026-12-13T21:59:00Z', '2026-06-14T21:00:00Z', '2026-06-14T21:59:00Z']) {
  check(`…${at} (+0–59 min) is a Monday in Melbourne`, isDriftDay(new Date(at)));
}
check('the shared API function keeps its 60 s limit', vj.functions?.['api/[...path].js']?.maxDuration === 60);

console.log('\n/api/website-stock-drift against the mock website');
function fakeDb() {
  const st = { sql: [], inserts: [] };
  return {
    st,
    release() { st.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/to_regclass\('public.integration_sync_log'\)/.test(t)) return { rows: [{ t: 'integration_sync_log' }] };
      if (/^SELECT sku, name, brand, stock FROM product/i.test(t)) return { rows: [{ sku: 'A', name: 'A', brand: 'B', stock: 2 }, { sku: 'B', name: 'B', brand: 'B', stock: 0 }] };
      if (/^INSERT INTO integration_sync_log/i.test(t)) { st.inserts.push(params); return { rows: [], rowCount: 1 }; }
      if (/^(INSERT|UPDATE|DELETE)/i.test(t)) throw new Error(`the drift report must not write anything else: ${t.slice(0, 60)}`);
      return { rows: [] };
    },
  };
}
{
  const db = fakeDb();
  const res = fakeRes();
  const t0 = Date.now();
  await handleWebsiteStockDrift({ method: 'GET', headers: { authorization: 'Bearer s3' } }, res, { getClient: async () => db, env: { CRON_SECRET: 's3', WOO_MOCK: 'true' } });
  check('runs the full report and stores exactly one row (integration_sync_log)', res.statusCode === 200 && res.body.ok === true && db.st.inserts.length === 1, JSON.stringify(res.body));
  const payload = JSON.parse(db.st.inserts[0][2]);
  check('…from the mock website (labelled "mock"), every product read (no "unknown")', payload.source === 'mock' && payload.counts.checked === 2 && payload.counts.unknown === 0, JSON.stringify(payload.counts));
  check('…client released', db.st.released === true);
  check('…finished well inside the function time', Date.now() - t0 < 5000);
}
{
  const seen = [];
  const t0 = Date.now();
  await handleWebsiteStockDrift({ method: 'GET', headers: { authorization: 'Bearer s3' } }, fakeRes(), {
    getClient: async () => fakeDb(), env: { CRON_SECRET: 's3' },
    report: async (c, opts) => { seen.push(opts.deadline); return { ok: true }; },
  });
  check('on its own slot the report gets the whole budget (deadline = start + 52 s, not what the retries left)', seen.length === 1 && seen[0] - t0 >= REPORT_DEADLINE_MS - 50 && seen[0] - t0 <= REPORT_DEADLINE_MS + 50, String(seen[0] - t0));
}
{
  const r1 = fakeRes();
  await handleWebsiteStockDrift({ method: 'GET', headers: {} }, r1, { getClient: async () => fakeDb(), env: { CRON_SECRET: 's3', WOO_MOCK: 'true' } });
  const r2 = fakeRes();
  await handleWebsiteStockDrift({ method: 'POST', headers: { authorization: 'Bearer s3' } }, r2, { getClient: async () => fakeDb(), env: { CRON_SECRET: 's3', WOO_MOCK: 'true' } });
  check('still CRON_SECRET-checked (401 without it) and GET-only (405)', r1.statusCode === 401 && r2.statusCode === 405);
}

console.log('\nreview I1: full slot vs leftover time, ~965 products on a slow "live" website (fake, offline)');
{
  const N = 965;
  const portal = Array.from({ length: N }, (_, i) => ({ sku: `SKU-${String(i).padStart(4, '0')}`, name: 'x', brand: 'b', stock: i % 4 }));
  const makeSlowSite = () => {
    const site = { calls: 0, writes: 0,
      async findProductsBySkus(list) {
        site.calls += 1;
        await new Promise((r) => setTimeout(r, 40)); // every batch read takes time
        return list.map((sku, j) => ({ id: j + 1, sku, stock_quantity: Number(sku.slice(-4)) % 4, manage_stock: true, status: 'publish' }));
      },
      async updateProduct() { site.writes += 1; }, async createDraftProduct() { site.writes += 1; },
    };
    return site;
  };
  const dbFor = () => {
    const st = { inserts: [] };
    return { st, release() {}, async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      if (/to_regclass\('public.integration_sync_log'\)/.test(t)) return { rows: [{ t: 'integration_sync_log' }] };
      if (/^SELECT sku, name, brand, stock FROM product/i.test(t)) return { rows: portal };
      if (/^INSERT INTO integration_sync_log/i.test(t)) { st.inserts.push(JSON.parse(params[2])); return { rows: [] }; }
      return { rows: [] };
    } };
  };
  const full = makeSlowSite();
  const dbFull = dbFor();
  const r1 = await runWeeklyDriftReport(dbFull, { env: {}, woo: full, deadline: Date.now() + 10000 });
  const p1 = dbFull.st.inserts[0];
  check(`own slot (ample time): all ${N} products read — status ok, none unknown`, r1.status === 'ok' && p1.counts.checked === N && p1.counts.unknown === 0, JSON.stringify(p1?.counts));
  check('…and the website was only read, never written', full.writes === 0 && full.calls >= Math.ceil(N / 50));
  const left = makeSlowSite();
  const dbLeft = dbFor();
  const r2 = await runWeeklyDriftReport(dbLeft, { env: {}, woo: left, deadline: Date.now() + 3100 });
  const p2 = dbLeft.st.inserts[0];
  check('leftover time (the old Monday squeeze, scaled down): stored as partial with products unread', r2.status === 'partial' && p2.counts.unknown > 0 && p2.errors.some((e) => /out of time/i.test(e)), JSON.stringify(p2?.counts));
}

console.log('\nsafety');
{
  const src = readFileSync(new URL('../lib/websiteStockView.js', import.meta.url), 'utf8');
  check('the drift report module never calls a website write (updateProduct / createDraftProduct)', !/updateProduct|createDraftProduct/.test(src));
  const vjText = readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
  check('vercel.json sets no WOO_* or other environment values', !/WOO_|"env"\s*:/.test(vjText));
}

console.log(`\nwebsite-drift-cron-slot smoke: ${passed} checks passed`);
