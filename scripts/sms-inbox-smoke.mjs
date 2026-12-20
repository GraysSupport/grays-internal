// scripts/sms-inbox-smoke.mjs — offline smoke for S3, working a texting conversation as a team
// (owner, interactive 21 Dec 2026): assign, close / reopen, link to a customer, activity lines,
// and the 42703/42P01 fallback before migration 0028. Fake pg client — no network, no database.
//
//   node scripts/sms-inbox-smoke.mjs

process.env.JWT_SECRET = process.env.JWT_SECRET || 'smoke_secret';

const jwt = (await import('jsonwebtoken')).default;
const inbox = await import('../lib/smsInbox.js');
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
const MY = '+61412345678';
const ENV_ON = { FEATURE_SMS_PILOT: 'true', SMS_PILOT_ALLOWED_NUMBERS: '0412 345 678', SMS_GATEWAY_MOCK: 'true', SMS_GATEWAY_SIGNING_KEY: 'k' };

const norm = (sql) => sql.replace(/\s+/g, ' ').trim();
const missing = (code) => Object.assign(new Error(code === '42703' ? 'column "status" does not exist' : 'relation "sms_conversation_events" does not exist'), { code });

/** In-memory stand-in for the S3 tables. `schema: false` behaves like a database before 0028. */
function fakeDb({ schema = true } = {}) {
  const db = {
    users: [{ id: 'GS', name: 'Nick', access: 'superadmin' }, { id: 'VK', name: 'Vincent', access: 'staff', roles: ['superadmin'] }, { id: 'AB', name: 'Abby', access: 'staff' }, { id: 'WB', name: 'Website', access: 'superadmin' }, { id: 'XX', name: 'Old Admin', access: 'superadmin', roles: ['staff'] }],
    customers: [{ id: 7, name: 'Jo Bloggs', phone: '0412 345 678', email: 'jo@x' }, { id: 8, name: 'Sam Lee', phone: '03 9000 0000', email: 'sam@x' }],
    convos: [{ id: 1, phone: MY, display_name: null, opted_out_at: null, unread_count: 0, last_message_at: '2026-12-21T00:00:00Z', status: 'open', assigned_to: null, closed_at: null, closed_by: null, customer_id: null }],
    events: [],
    sql: [],
    savepoints: [],
  };
  const row = (c) => ({
    ...c,
    assigned_name: db.users.find((u) => u.id === c.assigned_to)?.name || null,
    customer_name: db.customers.find((x) => x.id === c.customer_id)?.name || null,
    last_body: 'Hello', last_direction: 'in', last_status: 'received',
  });
  const client = {
    db,
    released: false,
    release() { client.released = true; },
    async query(sql, params = []) {
      const s = norm(sql);
      db.sql.push(s);
      if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(s)) return { rows: [] };
      if (s.startsWith('SAVEPOINT') || s.startsWith('RELEASE SAVEPOINT') || s.startsWith('ROLLBACK TO SAVEPOINT')) { db.savepoints.push(s); return { rows: [] }; }
      const touchesS3 = /\bstatus = 'closed'|\bc\.status\b|assigned_to|customer_id|sms_conversation_events|closed_at/.test(s);
      if (!schema && touchesS3) throw missing(s.includes('sms_conversation_events') && !s.includes('assigned_to') ? '42P01' : '42703');

      if (s.startsWith('SELECT COUNT(*) FILTER')) {
        const open = db.convos.filter((c) => c.status === 'open');
        return { rows: [{ open: open.length, mine: open.filter((c) => c.assigned_to === params[0]).length, closed: db.convos.filter((c) => c.status === 'closed').length }] };
      }
      if (s.startsWith('SELECT c.id, c.phone') && s.includes('assigned_name')) {
        const [view, me] = params;
        const keep = (c) => view === 'all' || (view === 'closed' && c.status === 'closed') || (view === 'open' && c.status === 'open') || (view === 'mine' && c.status === 'open' && c.assigned_to === me);
        return { rows: db.convos.filter(keep).map(row) };
      }
      if (s.startsWith('SELECT c.id, c.phone')) return { rows: db.convos.map((c) => ({ id: c.id, phone: c.phone, unread_count: c.unread_count })) }; // legacy pilot list
      if (s.startsWith('SELECT c.id, c.phone, c.display_name, c.opted_out_at, c.status') || s.startsWith('SELECT c.*')) {
        const c = db.convos.find((x) => x.id === params[0]); return { rows: c ? [row(c)] : [] };
      }
      if (s.startsWith('SELECT id, status, assigned_to, customer_id FROM sms_conversations WHERE id = $1 FOR UPDATE')) {
        const c = db.convos.find((x) => x.id === params[0]); return { rows: c ? [c] : [] };
      }
      if (s.startsWith('SELECT u.id, u.name FROM users u')) {
        const sys = (x) => s.includes("u.id <> 'WB'") && x.id === 'WB';
        // Mirrors the SQL: user_roles first; access only for someone with no user_roles rows (as login does).
        const rolesFirst = s.includes('NOT EXISTS (SELECT 1 FROM user_roles');
        const canText = (x) => (rolesFirst && x.roles?.length ? x.roles.includes('superadmin') : (x.access === 'superadmin' || x.roles?.includes('superadmin')));
        if (params.length) { const u = db.users.find((x) => x.id === params[0] && !sys(x) && canText(x)); return { rows: u ? [u] : [] }; }
        return { rows: db.users.filter((x) => !sys(x) && canText(x)) };
      }
      if (s.startsWith('SELECT phone FROM sms_conversations WHERE id = $1')) { const x = db.convos.find((y) => y.id === params[0]); return { rows: x ? [x] : [] }; }
      if (s.startsWith('SELECT id, name FROM customers WHERE id = $1')) { const x = db.customers.find((y) => y.id === params[0]); return { rows: x ? [x] : [] }; }
      if (s.startsWith('UPDATE sms_conversations SET assigned_to = $2')) { const c = db.convos.find((x) => x.id === params[0]); c.assigned_to = params[1]; return { rows: [] }; }
      if (s.startsWith("UPDATE sms_conversations SET status = 'closed'")) { const c = db.convos.find((x) => x.id === params[0]); Object.assign(c, { status: 'closed', closed_at: new Date().toISOString(), closed_by: params[1] }); return { rows: [] }; }
      if (s.startsWith("UPDATE sms_conversations SET status = 'open'")) {
        const c = db.convos.find((x) => x.id === params[0]);
        if (!c || c.status !== 'closed') return { rows: [] };
        Object.assign(c, { status: 'open', closed_at: null, closed_by: null }); return { rows: [{ id: c.id }] };
      }
      if (s.startsWith('UPDATE sms_conversations SET customer_id = $2')) { const c = db.convos.find((x) => x.id === params[0]); c.customer_id = params[1]; return { rows: [] }; }
      if (s.startsWith('INSERT INTO sms_conversation_events')) { db.events.push({ id: db.events.length + 1, conversation_id: params[0], kind: params[1], detail: params[2], by_user: params[3] }); return { rows: [] }; }
      if (s.startsWith('SELECT e.id, e.kind')) {
        const rows = db.events.filter((e) => e.conversation_id === params[0]).map((e) => ({ ...e, by_name: db.users.find((u) => u.id === e.by_user)?.name || null }));
        return { rows: s.includes('created_at DESC') ? rows.reverse() : rows };
      }
      if (s.startsWith('SELECT id, name, phone, email FROM customers')) {
        if (s.includes('regexp_replace') && s.includes('LIKE $1')) { const d = String(params[0]).replace(/%/g, ''); return { rows: db.customers.filter((x) => x.phone.replace(/\D/g, '').includes(d)) }; }
        if (s.includes('regexp_replace')) return { rows: db.customers.filter((x) => x.phone.replace(/\D/g, '').slice(-9) === params[0]) };
        const q = String(params[0]).replace(/%/g, '').toLowerCase();
        return { rows: db.customers.filter((x) => `${x.name} ${x.phone} ${x.email}`.toLowerCase().includes(q)) };
      }
      throw new Error(`unexpected SQL: ${s.slice(0, 100)}`);
    },
  };
  return client;
}

function fakeRes() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}
async function call(client, { method = 'GET', resource, query = {}, body, auth = SUPER, env = ENV_ON }) {
  const res = fakeRes();
  await pilot.handleSmsApi({ method, query: { resource, ...query }, body, headers: { authorization: auth } }, res, { getClient: async () => client, env });
  return res;
}

// ---- pure helpers ----
console.log('helpers');
check('missing-schema codes', inbox.isMissingSchema(missing('42703')) && inbox.isMissingSchema(missing('42P01')) && !inbox.isMissingSchema(new Error('x')));
check('views', inbox.normaliseView('mine') === 'mine' && inbox.normaliseView('closed') === 'closed' && inbox.normaliseView('bogus') === 'open' && inbox.normaliseView(undefined) === 'open');
check('phoneTail: last 9 digits', inbox.phoneTail('+61412345678') === '412345678' && inbox.phoneTail('03 9000 0000') === '390000000' && inbox.phoneTail('12') === null);
check('likePattern escapes % and _', inbox.likePattern('50%_off') === '%50\\%\\_off%');
check('eventLine wording', inbox.eventLine({ kind: 'assigned', detail: 'Vincent', by_name: 'Nick' }) === 'Nick assigned this to Vincent'
  && inbox.eventLine({ kind: 'unassigned', by_name: 'Nick' }) === 'Nick unassigned this'
  && inbox.eventLine({ kind: 'closed', by_name: 'Nick' }) === 'Nick closed this'
  && inbox.eventLine({ kind: 'reopened', by_name: null, detail: 'customer replied' }) === 'Reopened: customer replied'
  && inbox.eventLine({ kind: 'customer_linked', detail: 'Jo Bloggs', by_name: 'Nick' }) === 'Nick linked this to customer Jo Bloggs');

// ---- list ----
console.log('\nconversation list');
let c = fakeDb();
c.db.convos.push({ id: 2, phone: '+61400000001', unread_count: 0, status: 'closed', assigned_to: null, customer_id: null });
c.db.convos.push({ id: 3, phone: '+61400000002', unread_count: 0, status: 'open', assigned_to: 'GS', customer_id: null });
let r = await call(c, { resource: 'conversations' });
check('default view = open', r.statusCode === 200 && r.body.view === 'open' && r.body.conversations.map((x) => x.id).join() === '1,3' && r.body.inboxReady === true);
check('counts for the tabs', r.body.counts.open === 2 && r.body.counts.mine === 1 && r.body.counts.closed === 1);
r = await call(c, { resource: 'conversations', query: { view: 'mine' } });
check('mine = open + assigned to me', r.body.conversations.map((x) => x.id).join() === '3');
r = await call(c, { resource: 'conversations', query: { view: 'closed' } });
check('closed view', r.body.conversations.map((x) => x.id).join() === '2');
check('list carries assignee + customer names', 'assigned_name' in r.body.conversations[0] && 'customer_name' in r.body.conversations[0]);
check('connection released', c.released);

const pre = fakeDb({ schema: false });
r = await call(pre, { resource: 'conversations', query: { view: 'closed' } });
check('before 0028: falls back to the pilot list, inboxReady false', r.statusCode === 200 && r.body.inboxReady === false && r.body.conversations.length === 1);

// ---- assign ----
console.log('\nassign');
c = fakeDb();
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 1, user_id: 'VK' } });
check('assign to a superadmin (via user_roles)', r.statusCode === 200 && c.db.convos[0].assigned_to === 'VK' && r.body.conversation.assigned_name === 'Vincent');
check('assign writes an activity line', c.db.events.at(-1).kind === 'assigned' && c.db.events.at(-1).detail === 'Vincent' && c.db.events.at(-1).by_user === 'GS');
check('runs in a transaction with a row lock', c.db.sql.includes('BEGIN') && c.db.sql.some((s) => s.endsWith('FOR UPDATE')) && c.db.sql.includes('COMMIT'));
check('the returned row is read before COMMIT (no error after a committed change)', c.db.sql.lastIndexOf('COMMIT') > c.db.sql.map((s) => s.startsWith('SELECT c.*')).lastIndexOf(true));
c.db.convos[0].assigned_to = null;
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 1, user_id: ' vk ' } });
check('user_id is trimmed + upper-cased', r.statusCode === 200 && c.db.convos[0].assigned_to === 'VK');
const before = c.db.events.length;
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 1, user_id: 'VK' } });
check('same assignee again → no-op, no extra line', r.statusCode === 200 && c.db.events.length === before);
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 1, user_id: 'AB' } });
check('assign to someone without Texting → 400', r.statusCode === 400 && c.db.convos[0].assigned_to === 'VK');
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 1, user_id: 'XX' } });
check('access=superadmin but user_roles say staff (cannot open Texting) → 400', r.statusCode === 400 && c.db.convos[0].assigned_to === 'VK');
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 1, user_id: 'WB' } });
check('the Website system user (WB) can never be assigned', r.statusCode === 400 && c.db.convos[0].assigned_to === 'VK');
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 1, user_id: null } });
check('unassign', r.statusCode === 200 && c.db.convos[0].assigned_to === null && c.db.events.at(-1).kind === 'unassigned');
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 99, user_id: 'GS' } });
check('unknown conversation → 404, rolled back', r.statusCode === 404 && c.db.sql.includes('ROLLBACK'));
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 'x' } });
check('bad id → 400', r.statusCode === 400);
r = await call(c, { method: 'POST', resource: 'assign', body: { conversation_id: 1, user_id: 'GS' }, auth: STAFF });
check('staff refused (server-side superadmin gate)', r.statusCode === 403);

// ---- close / reopen ----
console.log('\nclose / reopen');
c = fakeDb();
r = await call(c, { method: 'POST', resource: 'close', body: { conversation_id: 1 } });
check('close', r.statusCode === 200 && c.db.convos[0].status === 'closed' && c.db.convos[0].closed_by === 'GS' && c.db.events.at(-1).kind === 'closed');
const n = c.db.events.length;
r = await call(c, { method: 'POST', resource: 'close', body: { conversation_id: 1 } });
check('closing a closed one is a no-op', r.statusCode === 200 && c.db.events.length === n);
r = await call(c, { method: 'POST', resource: 'reopen', body: { conversation_id: 1 } });
check('reopen', r.statusCode === 200 && c.db.convos[0].status === 'open' && c.db.convos[0].closed_at === null && c.db.events.at(-1).kind === 'reopened');
const half = fakeDb();
half.db.convos[0].status = 'closed';
const q0 = half.query.bind(half);
half.query = async (sql, params) => { if (/INSERT INTO sms_conversation_events/.test(sql)) throw missing('42P01'); return q0(sql, params); };
r = await call(half, { method: 'POST', resource: 'reopen', body: { conversation_id: 1 } });
check('half-applied 0028 (no events table): Reopen answers 409, not a silent 200', r.statusCode === 409 && half.db.sql.includes('ROLLBACK'));

console.log('\nreopen on activity');
c = fakeDb();
c.db.convos[0].status = 'closed';
check('a customer reply reopens a closed conversation', await inbox.reopenOnActivity(c, 1, { byUser: null, reason: 'customer replied', savepoint: true }) === true
  && c.db.convos[0].status === 'open' && c.db.events.at(-1).by_user === null && c.db.events.at(-1).detail === 'customer replied');
check('inside the webhook transaction it uses a savepoint', c.db.savepoints[0].startsWith('SAVEPOINT') && c.db.savepoints.at(-1).startsWith('RELEASE'));
check('already open → false, no line', await inbox.reopenOnActivity(c, 1, { byUser: 'GS', reason: 'text sent' }) === false && c.db.events.length === 1);
const preTx = fakeDb({ schema: false });
check('before 0028 inside a transaction: rolls back to the savepoint, never throws', await inbox.reopenOnActivity(preTx, 1, { savepoint: true }) === false
  && preTx.db.savepoints.some((s) => s.startsWith('ROLLBACK TO SAVEPOINT')));
check('before 0028 outside a transaction: false, never throws', await inbox.reopenOnActivity(fakeDb({ schema: false }), 1, {}) === false);
const flaky = { sql: [], async query(s) { this.sql.push(s); if (/SAVEPOINT/.test(s)) return { rows: [] }; throw new Error('permission denied for table sms_conversation_events'); } };
const origErr = console.error; console.error = () => {};
const soft = await inbox.reopenOnActivity(flaky, 1, { savepoint: true });
console.error = origErr;
check('webhook (savepoint) + ANY error → rolled back to the savepoint, false: the text still lands', soft === false && flaky.sql.some((s) => s.startsWith('ROLLBACK TO SAVEPOINT')));
let boom = null;
try { await inbox.reopenOnActivity({ async query() { throw new Error('db down'); } }, 1, { strict: true }); } catch (e) { boom = e; }
check('strict mode (the Reopen button) lets any error through', boom && boom.message === 'db down');

// ---- customer link ----
console.log('\ncustomer link');
c = fakeDb();
r = await call(c, { resource: 'customer-search', query: { conversation: '1' } });
check('no query → matches by the conversation phone (last 9 digits)', r.statusCode === 200 && r.body.by === 'phone' && r.body.matches.map((x) => x.id).join() === '7');
r = await call(c, { resource: 'customer-search', query: { conversation: '1', q: 'sam' } });
check('typed query → name/phone/email search', r.body.by === 'search' && r.body.matches.map((x) => x.id).join() === '8');
r = await call(c, { resource: 'customer-search', query: { conversation: '1', q: 'x' } });
check('one character → nothing searched', r.body.matches.length === 0 && r.body.by === 'search');
r = await call(c, { resource: 'customer-search', query: { conversation: '1', q: '0412345678' } });
check('a typed number matches however the phone was stored (0412345678 finds 0412 345 678)', r.body.matches.map((x) => x.id).join() === '7');
r = await call(c, { method: 'POST', resource: 'link-customer', body: { conversation_id: 1, customer_id: 7 } });
check('link', r.statusCode === 200 && c.db.convos[0].customer_id === 7 && r.body.conversation.customer_name === 'Jo Bloggs' && c.db.events.at(-1).kind === 'customer_linked');
r = await call(c, { method: 'POST', resource: 'link-customer', body: { conversation_id: 1, customer_id: 404 } });
check('unknown customer → 404', r.statusCode === 404 && c.db.convos[0].customer_id === 7);
r = await call(c, { method: 'POST', resource: 'link-customer', body: { conversation_id: 1, customer_id: null } });
check('unlink keeps the old name in the line', r.statusCode === 200 && c.db.convos[0].customer_id === null && c.db.events.at(-1).kind === 'customer_unlinked' && c.db.events.at(-1).detail === 'Jo Bloggs');

// ---- staff + thread detail ----
console.log('\nstaff + thread');
c = fakeDb();
r = await call(c, { resource: 'staff' });
check('staff = users who can open Texting (superadmins), not the Website system user', r.statusCode === 200 && r.body.staff.map((u) => u.id).join() === 'GS,VK');
await call(c, { method: 'POST', resource: 'close', body: { conversation_id: 1 } });
const detail = await inbox.conversationDetail(c, 1);
check('thread detail: conversation + activity lines', detail.inboxReady && detail.conversation.status === 'closed' && detail.events.length === 1 && detail.events[0].by_name === 'Nick');
await call(c, { method: 'POST', resource: 'reopen', body: { conversation_id: 1 } });
const d2 = await inbox.conversationDetail(c, 1);
check('activity lines: newest kept (DESC + LIMIT), shown oldest first', d2.events.map((e) => e.kind).join() === 'closed,reopened' && c.db.sql.some((s) => s.startsWith('SELECT e.id, e.kind') && s.includes('created_at DESC')));
const preDetail = await inbox.conversationDetail(fakeDb({ schema: false }), 1);
check('thread detail before 0028 → inboxReady false, no throw', preDetail.inboxReady === false && preDetail.events.length === 0);

// ---- webhook, after 0028: a customer reply reopens a closed conversation ----
console.log('\nwebhook after 0028');
{
  const w = fakeDb();
  w.db.convos[0].status = 'closed';
  const base = w.query.bind(w);
  w.query = async (sql, params = []) => {
    const s = norm(sql);
    if (s.startsWith('INSERT INTO sms_webhook_events')) return { rows: [{ envelope_id: params[0] }] };
    if (s.startsWith('INSERT INTO sms_gateway_status')) return { rows: [] };
    if (s.startsWith('INSERT INTO sms_conversations')) return { rows: [w.db.convos[0]] };
    if (s.startsWith('INSERT INTO sms_messages')) return { rows: [{ id: 1 }] };
    if (s.startsWith('UPDATE sms_conversations SET unread_count = unread_count + 1')) return { rows: [] };
    return base(sql, params);
  };
  const out = await pilot.processWebhookEvent(w, { deviceId: 'd', event: 'sms:received', id: 'e1', payload: { messageId: 'm1', message: 'Still keen?', sender: '0412 345 678' } }, { env: ENV_ON });
  check('inbound text processed', out.status === 'ok');
  check('the closed conversation is open again, line by the customer', w.db.convos[0].status === 'open' && w.db.events.at(-1).kind === 'reopened' && w.db.events.at(-1).by_user === null);
}

// ---- before 0028, actions answer 409 ----
console.log('\nbefore migration 0028');
for (const resource of ['assign', 'close', 'reopen', 'link-customer']) {
  r = await call(fakeDb({ schema: false }), { method: 'POST', resource, body: { conversation_id: 1, user_id: 'GS', customer_id: 7 } });
  check(`${resource} → 409 INBOX_NOT_READY`, r.statusCode === 409 && r.body.code === 'INBOX_NOT_READY');
}

// ---- wiring ----
console.log('\nwiring');
const pilotSrc = readFileSync(new URL('../lib/smsPilot.js', import.meta.url), 'utf8');
check('webhook reopens via reopenOnActivity with a savepoint', /reopenOnActivity\(client, convo\.id, \{[^}]*savepoint: true/.test(pilotSrc));
check('a staff send reopens too', /reopenOnActivity\(client, convo\.id, \{[^}]*byUser: gate\.auth\.id/.test(pilotSrc));
const mig = readFileSync(new URL('../db/migrations/0028_sms_inbox.sql', import.meta.url), 'utf8');
check('migration is additive + idempotent', /ADD COLUMN IF NOT EXISTS status/.test(mig) && /CREATE TABLE IF NOT EXISTS sms_conversation_events/.test(mig) && !/DROP /.test(mig));
const down = readFileSync(new URL('../db/migrations/0028_sms_inbox_down.sql', import.meta.url), 'utf8');
check('paired down migration', /DROP TABLE IF EXISTS sms_conversation_events/.test(down) && /DROP COLUMN IF EXISTS status/.test(down));
const versions = readFileSync(new URL('../lib/migrationVersions.js', import.meta.url), 'utf8');
check('0028 bundled in lib/migrationVersions.js', versions.includes("'0028_sms_inbox'"));

console.log(`\n✅ sms-inbox smoke: ${passed} checks passed`);
