// scripts/sms-health-smoke.mjs — offline smoke for S6, office-phone alerts (owner, interactive
// 21 Dec 2026: "S6 phone alerts"). Health rules, office hours (Melbourne, incl. daylight saving),
// the superadmin ?resource=health view and the secret-keyed /api/sms-health address an uptime
// monitor polls. Fake pg client — no network, no database.
//
//   node scripts/sms-health-smoke.mjs

process.env.JWT_SECRET = process.env.JWT_SECRET || 'smoke_secret';

const jwt = (await import('jsonwebtoken')).default;
const health = await import('../lib/smsHealth.js');
const pilot = await import('../lib/smsPilot.js');
const { readFileSync } = await import('node:fs');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const token = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;
const SUPER = token('GS', ['superadmin']);
const STAFF = token('AB', ['staff']);
const ENV = { FEATURE_SMS_PILOT: 'true', SMS_GATEWAY_USERNAME: 'u', SMS_GATEWAY_PASSWORD: 'p', SMS_GATEWAY_SIGNING_KEY: 'k', SMS_HEALTH_KEY: 'monitor-key-123' };
const at = (iso) => new Date(iso);
const minsBefore = (d, m) => new Date(d.getTime() - m * 60000).toISOString();

// ---- office hours (Mon–Fri 8:30–17:00 Melbourne) ----
console.log('office hours');
check('Tue 22 Dec 09:00 AEDT (21 Dec 22:00Z) → in', health.isOfficeHours(at('2026-12-21T22:00:00Z')));
check('Tue 08:29 → out, 08:30 → in', !health.isOfficeHours(at('2026-12-21T21:29:00Z')) && health.isOfficeHours(at('2026-12-21T21:30:00Z')));
check('Mon 16:59 → in, 17:00 → out', health.isOfficeHours(at('2026-12-21T05:59:00Z')) && !health.isOfficeHours(at('2026-12-21T06:00:00Z')));
check('Saturday 10:00 → out', !health.isOfficeHours(at('2026-12-25T23:00:00Z')));
check('Sunday 10:00 → out', !health.isOfficeHours(at('2026-12-26T23:00:00Z')));
check('winter (AEST, UTC+10): Wed 16 Jun 2027 09:30 → in', health.isOfficeHours(at('2027-06-15T23:30:00Z')));
check('winter: 08:00 AEST → out (a UTC+11 assumption would say 09:00)', !health.isOfficeHours(at('2027-06-15T22:00:00Z')));
// Review I3: Victorian public holidays are not office hours (the Christmas break starts 25 Dec 2026).
check('Fri 25 Dec 2026 10:00 → out (Christmas)', !health.isOfficeHours(at('2026-12-24T23:00:00Z')));
check('Mon 28 Dec 2026 → out (Boxing Day substitute)', !health.isOfficeHours(at('2026-12-27T23:00:00Z')));
check('Fri 1 Jan 2027 → out', !health.isOfficeHours(at('2026-12-31T23:00:00Z')));
check('Tue 29 Dec 2026 → in (an ordinary weekday)', health.isOfficeHours(at('2026-12-28T23:00:00Z')));
check('SMS_HEALTH_QUIET_DATES adds closure days (Melbourne dates)', !health.isOfficeHours(at('2026-12-28T23:00:00Z'), { SMS_HEALTH_QUIET_DATES: '2026-12-29, 2026-12-30' }));
check('quiet-dates junk is ignored', health.isOfficeHours(at('2026-12-28T23:00:00Z'), { SMS_HEALTH_QUIET_DATES: 'soon,29/12' }));
check('melbourneDate is the Melbourne calendar day', health.melbourneClock(at('2026-12-24T23:00:00Z')).date === '2026-12-25');

// ---- assessHealth ----
console.log('\nassessHealth');
const NOW = at('2026-12-21T22:00:00Z'); // Tue 09:00 Melbourne, office hours
const good = { last_seen_at: minsBefore(NOW, 3), failed_recent: 0, stuck: 0 };
const cfg = { mock: false, signingKeySet: true };
let h = health.assessHealth({ now: NOW, row: good, cfg });
check('all well → ok, no alert, no problems', h.ok === true && h.alert === false && h.problems.length === 0 && h.officeHours === true);
h = health.assessHealth({ now: NOW, row: { ...good, last_seen_at: minsBefore(NOW, 10) }, cfg });
check('exactly 10 min → still fine', h.ok);
h = health.assessHealth({ now: NOW, row: { ...good, last_seen_at: minsBefore(NOW, 11) }, cfg });
check('11 min silent → phone_silent alert', !h.ok && h.alert && h.problems[0].code === 'phone_silent');
check('… message says how long + Melbourne time', /11 min/.test(h.problems[0].message) && /8:49\s?am/i.test(h.problems[0].message), h.problems[0].message);
h = health.assessHealth({ now: NOW, row: { ...good, last_seen_at: minsBefore(NOW, 200) }, cfg });
check('hours silent → shown in hours', /3 h 20 min/.test(h.problems[0].message), h.problems[0].message);
h = health.assessHealth({ now: NOW, row: { ...good, last_seen_at: null }, cfg });
check('never heard from → never_seen', h.problems[0].code === 'never_seen');
h = health.assessHealth({ now: NOW, row: null, cfg });
check('no status row at all → never_seen, no crash', h.problems[0].code === 'never_seen');
h = health.assessHealth({ now: NOW, row: { ...good, failed_recent: 1 }, cfg });
check('one failed text → not an alert (a wrong number happens)', h.ok);
h = health.assessHealth({ now: NOW, row: { ...good, failed_recent: 2 }, cfg });
check('2 failed in 30 min → sends_failing', h.problems.map((p) => p.code).join() === 'sends_failing' && /2 texts failed/.test(h.problems[0].message));
h = health.assessHealth({ now: NOW, row: { ...good, stuck: 1 }, cfg });
check('a text waiting > 10 min → queue_backed_up (singular wording)', h.problems[0].code === 'queue_backed_up' && /1 text has been waiting/.test(h.problems[0].message));
h = health.assessHealth({ now: NOW, row: { ...good, stuck: 3 }, cfg });
check('plural wording', /3 texts have been waiting/.test(h.problems[0].message));
h = health.assessHealth({ now: NOW, row: good, cfg: { mock: false, signingKeySet: false } });
check('no signing key → not_receiving', h.problems[0].code === 'not_receiving');
h = health.assessHealth({ now: NOW, row: good, cfg: { mock: true, signingKeySet: true } });
check('mock mode is a note, not a problem', h.ok && h.notes.some((n) => /mock/i.test(n)));
// Review I2: in mock mode no webhooks arrive and sends stay "pending" — never alarm for that.
h = health.assessHealth({ now: NOW, row: { last_seen_at: null, failed_recent: 0, stuck: 5 }, cfg: { mock: true, signingKeySet: true } });
check('mock mode: never_seen + stuck texts are not problems (monitor stays 200)', h.ok && !h.alert);
h = health.assessHealth({ now: NOW, row: { last_seen_at: null, failed_recent: 0, stuck: 0 }, cfg: { mock: true, signingKeySet: false } });
check('mock mode still reports a missing signing key', h.problems.map((p) => p.code).join() === 'not_receiving');
// Review I1: say when the phone's regular check-in (Ping) is not reaching the portal.
h = health.assessHealth({ now: NOW, row: { ...good, last_event: 'sms:received' }, cfg });
check('last event is not a ping → note to turn Ping on', h.ok && h.notes.some((n) => /Ping/.test(n)) && h.pingSeen === false);
h = health.assessHealth({ now: NOW, row: { ...good, last_event: 'system:ping' }, cfg });
check('pings arriving → no Ping note', !h.notes.some((n) => /Ping/.test(n)) && h.pingSeen === true);
h = health.assessHealth({ now: NOW, row: { last_seen_at: minsBefore(NOW, 30), failed_recent: 4, stuck: 2 }, cfg });
check('several at once, phone first', h.problems.map((p) => p.code).join() === 'phone_silent,sends_failing,queue_backed_up');
const NIGHT = at('2026-12-21T11:00:00Z'); // Mon 22:00 Melbourne
h = health.assessHealth({ now: NIGHT, row: { ...good, last_seen_at: minsBefore(NIGHT, 60) }, cfg });
check('outside office hours: problem listed, but no alert', !h.ok && h.alert === false && h.officeHours === false);
check('result carries lastSeenAt + thresholds', h.lastSeenAt && h.thresholds.silentMinutes === 10 && h.thresholds.stuckMinutes === 10);

// ---- fake db ----
function fakeDb(row, { throwCode } = {}) {
  const c = { sql: [], released: false, release() { c.released = true; },
    async query(s) { c.sql.push(s.replace(/\s+/g, ' ').trim()); if (throwCode) { const e = new Error('x'); e.code = throwCode; throw e; } return { rows: row ? [row] : [] }; } };
  return c;
}
function fakeRes() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (x) => { res.statusCode = x; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  return res;
}

// ---- readHealth SQL ----
console.log('\nreadHealth');
const db = fakeDb(good);
await health.readHealth(db);
const q = db.sql[0];
check('one read-only query', db.sql.length === 1 && /^SELECT/.test(q) && !/INSERT|UPDATE|DELETE/.test(q));
check('failed = outbound failed in the last 30 min', /status = 'failed'/.test(q) && /30 minutes/.test(q) && /direction = 'out'/.test(q));
check('stuck = queued/pending older than 10 min, younger than a day', /status IN \('queued', 'pending'\)/.test(q) && /10 minutes/.test(q) && /1 day/.test(q));
const before = await health.readHealth(fakeDb(null, { throwCode: '42P01' }));
check('no pilot tables (42P01) → null row, no crash', before === null);

// ---- superadmin view ----
console.log('\n/api/sms?resource=health (superadmin)');
async function api(client, auth = SUPER, env = ENV) {
  const res = fakeRes();
  await pilot.handleSmsApi({ method: 'GET', query: { resource: 'health' }, headers: { authorization: auth } }, res, { getClient: async () => client, env });
  return res;
}
let c = fakeDb({ ...good, last_seen_at: new Date(Date.now() - 30 * 60000).toISOString() });
let r = await api(c);
check('superadmin gets the assessment', r.statusCode === 200 && r.body.problems[0].code === 'phone_silent' && typeof r.body.alert === 'boolean');
check('connection released', c.released);
r = await api(fakeDb(good), STAFF);
check('staff → 403', r.statusCode === 403);
r = await api(fakeDb(good), SUPER, { FEATURE_SMS_PILOT: 'false' });
check('pilot off → 404 SMS_PILOT_DISABLED', r.statusCode === 404 && r.body.code === 'SMS_PILOT_DISABLED');

// ---- monitor address ----
console.log('\n/api/sms-health (uptime monitor)');
async function monitor({ key, header, always, env = ENV, row = good, now = NOW, method = 'GET' } = {}) {
  const res = fakeRes();
  const query = {};
  if (key !== undefined) query.key = key;
  if (always) query.always = '1';
  const headers = header ? { 'x-health-key': header } : {};
  await health.handleHealthCheck({ method, query, headers }, res, { getClient: async () => fakeDb(row), env, now });
  return res;
}
r = await monitor({ key: 'monitor-key-123' });
check('right key, all well → 200 ok', r.statusCode === 200 && r.body.ok === true);
check('never cached', /no-store/.test(r.headers['cache-control'] || ''));
r = await monitor({ header: 'monitor-key-123', row: { ...good, last_seen_at: minsBefore(NOW, 30) } });
check('header key works; phone silent in office hours → 503 naming the code', r.statusCode === 503 && r.body.problems.join() === 'phone_silent');
check('codes only: no phone numbers, no message text, no times', !JSON.stringify(r.body).match(/\+61|last seen|am|pm/i));
r = await monitor({ key: 'monitor-key-123', row: { ...good, last_seen_at: minsBefore(NIGHT, 60) }, now: NIGHT });
check('outside office hours → 200 (no night-time alarms), problems still listed', r.statusCode === 200 && r.body.quiet === true && r.body.problems.join() === 'phone_silent');
r = await monitor({ key: 'monitor-key-123', always: true, row: { ...good, last_seen_at: minsBefore(NIGHT, 60) }, now: NIGHT });
check('&always=1 alarms out of hours too', r.statusCode === 503);
r = await monitor({ key: 'wrong' });
check('wrong key → 401', r.statusCode === 401 && !r.body.problems);
r = await monitor({});
check('no key → 401', r.statusCode === 401);
r = await monitor({ key: 'monitor-key-123', env: { ...ENV, SMS_HEALTH_KEY: '' } });
check('SMS_HEALTH_KEY not set → 404 (switched off, never open)', r.statusCode === 404);
r = await monitor({ key: 'monitor-key-123', env: { ...ENV, FEATURE_SMS_PILOT: 'false' } });
check('pilot off → 404', r.statusCode === 404);
r = await monitor({ key: 'monitor-key-123', method: 'POST' });
check('GET only', r.statusCode === 405);
const dbDown = { async query() { throw new Error('db down'); }, release() {} };
const res = fakeRes();
const err0 = console.error; console.error = () => {};
await health.handleHealthCheck({ method: 'GET', query: { key: 'monitor-key-123' }, headers: {} }, res, { getClient: async () => dbDown, env: ENV, now: NOW });
console.error = err0;
check('database down → 503 database_error (the monitor still alarms)', res.statusCode === 503 && res.body.problems.join() === 'database_error');

// ---- wiring ----
console.log('\nwiring');
const router = readFileSync(new URL('../api/[...path].js', import.meta.url), 'utf8');
check("one-segment route: case 'sms-health'", /case 'sms-health':\s*\n\s*return handleHealthCheck\(/.test(router));
const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
check('no sub-daily cron added (Hobby plan: once a day max)', vercel.crons.every((c2) => !/sms/.test(c2.path)));
const page = readFileSync(new URL('../src/pages/texting.js', import.meta.url), 'utf8');
const dash = readFileSync(new URL('../src/pages/dashboard.js', import.meta.url), 'utf8');
check('banner on the Texting page and the Dashboard', /<SmsHealthBanner/.test(page) && /<SmsHealthBanner/.test(dash));

console.log(`\n✅ sms-health smoke: ${passed} checks passed`);
