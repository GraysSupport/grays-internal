// scripts/website-golive-checklist-smoke.mjs — offline smoke for P27 (owner approved 8 Dec 2026):
// a READ-ONLY superadmin "go-live checklist" card for the website stock sync.
//
// It shows, from the database and the env switches only, everything that must be true for the
// website sync to run live: database updates applied, sync on, website connection set, cron
// secret set, the latest Monday drift report read every product, no outbox rows that need a
// person or failed, no collection lines left over from the dry run (P22), and whether dry run is
// on. It NEVER calls the website and NEVER writes anything (no env change, no DB write).
//
//   node scripts/website-golive-checklist-smoke.mjs

import { buildGoLiveChecklist } from '../lib/goLiveChecklist.js';
import { goLiveSummary } from '../src/utils/goLiveChecklist.js';

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const now = new Date('2026-12-09T03:00:00Z');
const LIVE = { FEATURE_WOO_STOCK_SYNC: 'true', WOO_STOCK_SYNC_DRY_RUN: 'false', WOO_BASE_URL: 'https://example.test', WOO_CONSUMER_KEY: 'ck_x', WOO_CONSUMER_SECRET: 'cs_x', CRON_SECRET: 'shh' };
const goodReport = { created_at: new Date('2026-12-07T21:00:00Z'), status: 'ok', payload: { source: 'live', counts: { checked: 965, unknown: 0, mismatches: 3, notOnWebsite: 1 } } };

function fakeDb({ schema = {}, report = goodReport, problems = [], dryLines = { rows: 0, units: 0, collections: 0 }, throwOn = null } = {}) {
  const st = { sql: [] };
  const sch = { outbox: true, claimed_at: true, kind: true, collection_id: true, auto_ticked: true, sync_log: true, ...schema };
  const res = (rows) => ({ rows, rowCount: rows.length });
  return {
    st,
    async query(sql, params = []) {
      const t = String(sql).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/^(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE)\b/i.test(t)) throw new Error(`the checklist must never write: ${t.slice(0, 60)}`);
      if (throwOn && new RegExp(throwOn).test(t)) { const e = new Error('relation does not exist'); e.code = '42P01'; throw e; }
      if (/p27:schema/.test(t)) return res([{ ...sch }]);
      // P58: the drift report is read with the P50 counts-only query — never the whole stored payload (its
      // `rows` hold every mismatch). The fake answers with exactly the columns that query names.
      if (/FROM integration_sync_log/.test(t)) {
        if (!/p50:report-summary/.test(t)) throw new Error(`P58: the checklist must use the counts-only query: ${t.slice(0, 120)}`);
        if (JSON.stringify(params) !== '["stock_drift_report"]') throw new Error(`P58: wrong report type asked for: ${JSON.stringify(params)}`);
        if (!report) return res([]);
        const p = report.payload || {};
        return res([{ created_at: report.created_at, status: report.status, error: null, counts: p.counts ?? null, checked_at: p.checkedAt ?? null, source: p.source ?? null }]);
      }
      if (/p27:problems/.test(t)) {
        if (!/needs_human/.test(t) || !/failed/.test(t)) throw new Error('problems query must count needs_human and failed');
        if (!sch.claimed_at && /claimed_at/.test(t)) { const e = new Error('column "claimed_at" does not exist'); e.code = '42703'; throw e; }
        return res(problems);
      }
      if (/p27:dryrun-lines/.test(t)) {
        if (!/status = 'dry_run'/.test(t) || !/collection_id IS NOT NULL/.test(t)) throw new Error('dry-run lines = collection rows in dry_run');
        return res([dryLines]);
      }
      return res([]);
    },
  };
}
const byKey = (r) => Object.fromEntries(r.items.map((x) => [x.key, x]));

console.log('everything in place, live');
{
  const db = fakeDb();
  const r = await buildGoLiveChecklist(db, { env: LIVE, now });
  const k = byKey(r);
  check('items in a fixed order', JSON.stringify(r.items.map((x) => x.key)) === JSON.stringify(['migrations', 'sync_on', 'connection', 'cron', 'drift_report', 'outbox_problems', 'dryrun_lines', 'dry_run']), JSON.stringify(r.items.map((x) => x.key)));
  check('database updates: ok', k.migrations.state === 'ok');
  check('sync on: ok', k.sync_on.state === 'ok');
  check('website connection set: ok', k.connection.state === 'ok');
  check('cron secret set: ok', k.cron.state === 'ok');
  check('drift report read every product: ok, with the count and date', k.drift_report.state === 'ok' && /965/.test(k.drift_report.detail), k.drift_report.detail);
  check('no outbox problems: ok', k.outbox_problems.state === 'ok');
  check('no dry-run collection lines left: ok', k.dryrun_lines.state === 'ok');
  check('dry run off → "Live"', k.dry_run.state === 'ok' && /live/i.test(k.dry_run.detail));
  check('ready = true, live = true', r.ready === true && r.live === true);
  check('never shows a secret or key value', !JSON.stringify(r).includes('ck_x') && !JSON.stringify(r).includes('cs_x') && !JSON.stringify(r).includes('shh') && !JSON.stringify(r).includes('example.test'));
  check('read-only: only SELECTs ran', db.st.sql.every((s) => /^\/\* p(27|50):[a-z-]+ \*\/ SELECT/i.test(s)), db.st.sql.join('\n'));
}

console.log('each item turns amber on its own');
{
  let k = byKey(await buildGoLiveChecklist(fakeDb({ schema: { auto_ticked: false, claimed_at: false } }), { env: LIVE, now }));
  check('missing 0018 and 0015 → warn naming both', k.migrations.state === 'warn' && /0018/.test(k.migrations.detail) && /0015/.test(k.migrations.detail), k.migrations.detail);
  k = byKey(await buildGoLiveChecklist(fakeDb({ schema: { outbox: false, claimed_at: false, kind: false, collection_id: false } }), { env: LIVE, now }));
  check('no outbox table → warn 0014', k.migrations.state === 'warn' && /0014/.test(k.migrations.detail));
  check('…and outbox checks say they cannot be checked, not "ok"', k.outbox_problems.state !== 'ok' && k.dryrun_lines.state !== 'ok');
  k = byKey(await buildGoLiveChecklist(fakeDb(), { env: { ...LIVE, FEATURE_WOO_STOCK_SYNC: '' }, now }));
  check('sync switched off → warn', k.sync_on.state === 'warn');
  k = byKey(await buildGoLiveChecklist(fakeDb(), { env: { ...LIVE, WOO_CONSUMER_SECRET: '' }, now }));
  check('website connection incomplete → warn', k.connection.state === 'warn');
  k = byKey(await buildGoLiveChecklist(fakeDb(), { env: { ...LIVE, WOO_MOCK: 'true' }, now }));
  check('mock website → warn (not the real website)', k.connection.state === 'warn' && /sample|mock/i.test(k.connection.detail));
  k = byKey(await buildGoLiveChecklist(fakeDb(), { env: { ...LIVE, CRON_SECRET: '' }, now }));
  check('no cron secret → warn', k.cron.state === 'warn');
  k = byKey(await buildGoLiveChecklist(fakeDb({ report: null }), { env: LIVE, now }));
  check('no drift report yet → warn', k.drift_report.state === 'warn' && /no .*report/i.test(k.drift_report.detail));
  k = byKey(await buildGoLiveChecklist(fakeDb({ report: { ...goodReport, status: 'partial', payload: { source: 'live', counts: { checked: 965, unknown: 200 } } } }), { env: LIVE, now }));
  check('report read only part of the website → warn with how many', k.drift_report.state === 'warn' && /765/.test(k.drift_report.detail) && /965/.test(k.drift_report.detail), k.drift_report.detail);
  k = byKey(await buildGoLiveChecklist(fakeDb({ report: { ...goodReport, created_at: new Date('2026-11-23T21:00:00Z') } }), { env: LIVE, now }));
  check('report older than 8 days → warn', k.drift_report.state === 'warn' && /old|last/i.test(k.drift_report.detail), k.drift_report.detail);
  k = byKey(await buildGoLiveChecklist(fakeDb({ problems: [{ status: 'needs_human', n: 2 }, { status: 'failed', n: 1 }, { status: 'stuck', n: 1 }] }), { env: LIVE, now }));
  check('needs-you / failed / stuck rows → warn with the counts', k.outbox_problems.state === 'warn' && /2 need you/.test(k.outbox_problems.detail) && /1 failed/.test(k.outbox_problems.detail) && /1 stuck/.test(k.outbox_problems.detail), k.outbox_problems.detail);
  k = byKey(await buildGoLiveChecklist(fakeDb({ dryLines: { rows: 3, units: 6, collections: 2 } }), { env: LIVE, now }));
  check('collection lines from the dry run → warn pointing at P22', k.dryrun_lines.state === 'warn' && /3 lines/.test(k.dryrun_lines.detail) && /2 collections/.test(k.dryrun_lines.detail) && /send dry-run lines live/i.test(k.dryrun_lines.detail), k.dryrun_lines.detail);
  const r = await buildGoLiveChecklist(fakeDb(), { env: { ...LIVE, WOO_STOCK_SYNC_DRY_RUN: 'true' }, now });
  k = byKey(r);
  check('dry run on → info (not a fault), live = false', k.dry_run.state === 'info' && /dry run is on/i.test(k.dry_run.detail) && r.live === false);
  check('dry run on but everything else ok → ready = true', r.ready === true);
  check('any warn → ready = false', (await buildGoLiveChecklist(fakeDb(), { env: { ...LIVE, CRON_SECRET: '' }, now })).ready === false);
}

console.log('code review fixes (9 Dec 2026)');
{
  let k = byKey(await buildGoLiveChecklist(fakeDb({ report: { ...goodReport, payload: { ...goodReport.payload, source: 'mock' } } }), { env: LIVE, now }));
  check('I1: a drift report from sample (mock) data is never a ✅', k.drift_report.state === 'warn' && /sample/i.test(k.drift_report.detail));
  k = byKey(await buildGoLiveChecklist(fakeDb({ report: { ...goodReport, payload: { source: 'live', counts: { checked: 0, unknown: 0 } } } }), { env: LIVE, now }));
  check('I2: a report that checked no products is never a ✅', k.drift_report.state === 'warn' && /no products/i.test(k.drift_report.detail));
  k = byKey(await buildGoLiveChecklist(fakeDb({ report: { ...goodReport, payload: { source: 'live' } } }), { env: LIVE, now }));
  check('I2: a report without counts → unknown', k.drift_report.state === 'unknown');
  const r = await buildGoLiveChecklist(fakeDb(), { env: { ...LIVE, VERCEL_ENV: 'production' }, now });
  k = byKey(r);
  check('I3: env checks say which environment they read', /in Production/.test(k.connection.detail) && /in Production/.test(k.cron.detail) && r.environment === 'Production', k.connection.detail);
  const pv = byKey(await buildGoLiveChecklist(fakeDb(), { env: { ...LIVE, VERCEL_ENV: 'preview', WOO_CONSUMER_KEY: '' }, now }));
  check('I3: …e.g. "missing in Preview"', pv.connection.state === 'warn' && /in Preview/.test(pv.connection.detail));
  const { STUCK_AFTER_MINUTES } = await import('../lib/goLiveChecklist.js');
  const { STUCK_SENDING_MINUTES } = await import('../lib/wooStockRetry.js');
  check('m1: "stuck" means the same as the daily job sweep', STUCK_AFTER_MINUTES === STUCK_SENDING_MINUTES);
  const db = fakeDb();
  await buildGoLiveChecklist(db, { env: LIVE, now });
  const q = db.st.sql.find((x) => /p27:problems/.test(x));
  check('m1: the stuck interval is a parameter, not pasted into the SQL', /make_interval\(mins => \$1::int\)/.test(q), q);
  const sq = db.st.sql.find((x) => /p27:schema/.test(x));
  check('m6: 0016 needs both kind and reverses_id', /'reverses_id'/.test(sq));
  k = byKey(await buildGoLiveChecklist(fakeDb({ dryLines: { rows: 1, units: '2.5', collections: 1 } }), { env: LIVE, now }));
  check('m2: per-kg quantities are not rounded', /2\.5 units/.test(k.dryrun_lines.detail), k.dryrun_lines.detail);
}

console.log('P58 — counts-only drift read (owner approved 23 Dec 2026)');
{
  const db = fakeDb();
  const k = byKey(await buildGoLiveChecklist(db, { env: LIVE, now }));
  const drift = db.st.sql.filter((x) => /FROM integration_sync_log/.test(x));
  check('one drift query, and it answers the check', drift.length === 1 && k.drift_report.state === 'ok', JSON.stringify(k.drift_report));
  check('it reads counts and source only, never the whole payload',
    /payload->'counts'/.test(drift[0]) && /payload->>'source'/.test(drift[0]) && !/\bpayload\b(?!->)/.test(drift[0]), drift[0]);
  check('same newest weekly report as before (the fake also refuses any other event type)', /event_type = \$1/.test(drift[0]) && /source = 'woocommerce'/.test(drift[0]) && /ORDER BY id DESC LIMIT 1/.test(drift[0]));
  const text = byKey(await buildGoLiveChecklist(fakeDb({ report: { ...goodReport, payload: { source: 'live', counts: JSON.stringify(goodReport.payload.counts) } } }), { env: LIVE, now }));
  check('counts arriving as text still read', text.drift_report.state === 'ok' && /965/.test(text.drift_report.detail), text.drift_report.detail);
}

console.log('42P01 / 42703-safe (prod before a migration)');
{
  const r = await buildGoLiveChecklist(fakeDb({ throwOn: 'p50:report-summary' }), { env: LIVE, now });
  const k = byKey(r);
  check('a failing query → that item "unknown", the rest still answered', k.drift_report.state === 'unknown' && k.sync_on.state === 'ok' && k.outbox_problems.state === 'ok');
  check('unknown → not ready', r.ready === false);
  const k2 = byKey(await buildGoLiveChecklist(fakeDb({ schema: { claimed_at: false } }), { env: LIVE, now }));
  check('without claimed_at the stuck check falls back (no 42703)', k2.outbox_problems.state === 'ok', k2.outbox_problems.detail);
  const k3 = byKey(await buildGoLiveChecklist(fakeDb({ schema: { collection_id: false } }), { env: LIVE, now }));
  check('without 0017 there can be no collection lines → ok, no query', k3.dryrun_lines.state === 'ok');
  const k4 = byKey(await buildGoLiveChecklist(fakeDb({ throwOn: 'p27:schema' }), { env: LIVE, now }));
  check('schema check failing → migrations unknown, nothing crashes', k4.migrations.state === 'unknown');
}

console.log('summary line (screen)');
{
  check('all ok + live', /live/i.test(goLiveSummary({ ready: true, live: true })));
  check('ready, still in dry run', /ready to switch dry run off/i.test(goLiveSummary({ ready: true, live: false })));
  check('not ready', /not ready/i.test(goLiveSummary({ ready: false, live: false })));
  check('live but something needs attention', /needs attention/i.test(goLiveSummary({ ready: false, live: true })));
}

console.log('API — /api/website-stock?resource=golive (superadmin, read-only)');
{
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'p27-smoke-secret';
  const jwt = (await import('jsonwebtoken')).default;
  const { handleWebsiteStock } = await import('../lib/websiteStockView.js');
  const tok = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;
  const call = async (auth, method = 'GET') => {
    const res = { statusCode: 200, payload: null, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (p) => { res.payload = p; return res; };
    res.setHeader = (k, v) => { res.headers[k] = v; };
    // The handler checks against the real clock (no `now` hook), so the stored report must be recent
    // relative to today — a fixed date made this suite go red once it was more than a week old (17 Dec 2026).
    const db = fakeDb({ report: { ...goodReport, created_at: new Date(Date.now() - 24 * 3600 * 1000) } });
    let released = 0;
    db.release = () => { released += 1; };
    let wooCalls = 0;
    const woo = new Proxy({}, { get: () => { wooCalls += 1; return async () => { throw new Error('the checklist must never call the website'); }; } });
    await handleWebsiteStock({ method, query: { resource: 'golive' }, headers: auth ? { authorization: auth } : {} }, res, { getClient: async () => db, env: LIVE, woo });
    return { code: res.statusCode, body: res.payload, released, wooCalls, db };
  };
  let r = await call(null);
  check('no login → 401', r.code === 401);
  r = await call(tok('GM', ['staff']));
  check('GM (can see the column) → 403: the checklist is superadmin only', r.code === 403);
  r = await call(tok('TE', ['technician']));
  check('workshop → 403', r.code === 403);
  r = await call(tok('GS', ['superadmin']), 'POST');
  check('POST → 405', r.code === 405);
  r = await call(tok('GS', ['superadmin']));
  check('superadmin → the checklist', r.code === 200 && Array.isArray(r.body.items) && r.body.items.length === 8 && r.body.ready === true);
  check('never touched the website', r.wooCalls === 0);
  check('connection released', r.released === 1);
}

console.log(`\nwebsite-golive-checklist smoke: ${passed} checks passed`);
