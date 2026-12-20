// scripts/sms-pilot-smoke.mjs — offline smoke for the S1/S2 texting pilot (owner, 11 Dec 2026).
// Exercises lib/smsGateway.js + lib/smsPilot.js with a fake pg client and a fake fetch — no
// network, no database, no secrets.
//
//   node scripts/sms-pilot-smoke.mjs

process.env.JWT_SECRET = process.env.JWT_SECRET || 'smoke_secret';

const jwt = (await import('jsonwebtoken')).default;
const gw = await import('../lib/smsGateway.js');
const pilot = await import('../lib/smsPilot.js');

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
const ENV_ON = {
  FEATURE_SMS_PILOT: 'true',
  SMS_PILOT_ALLOWED_NUMBERS: '0412 345 678',
  SMS_GATEWAY_USERNAME: 'u', SMS_GATEWAY_PASSWORD: 'p', SMS_GATEWAY_SIGNING_KEY: 'k',
};

// ---- phone numbers ----
console.log('normalisePhone');
check('0412 345 678 → +61', gw.normalisePhone('0412 345 678') === MY);
check('+61 412 345 678', gw.normalisePhone('+61 412 345 678') === MY);
check('61412345678', gw.normalisePhone('61412345678') === MY);
check('412345678', gw.normalisePhone('412345678') === MY);
check('junk → null', gw.normalisePhone('hello') === null && gw.normalisePhone('123') === null && gw.normalisePhone(null) === null);
check('allow-list normalises', pilot.isAllowed('+61412345678', ENV_ON) && !pilot.isAllowed('0400 000 000', ENV_ON));
check('empty allow-list allows nobody', !pilot.isAllowed(MY, { SMS_PILOT_ALLOWED_NUMBERS: '' }));
check('maskPhone keeps last 3 only', pilot.maskPhone(MY) === '•••• •678');

// ---- signatures ----
console.log('verifySignature');
const NOW = 1_800_000_000_000;
const ts = String(Math.floor(NOW / 1000));
const body = '{"event":"sms:received"}';
const sig = gw.signBody(body, ts, 'k');
check('valid', gw.verifySignature({ rawBody: Buffer.from(body), signature: sig, timestamp: ts, key: 'k', now: NOW }).ok);
check('uppercase hex accepted', gw.verifySignature({ rawBody: body, signature: sig.toUpperCase(), timestamp: ts, key: 'k', now: NOW }).ok);
check('wrong key', gw.verifySignature({ rawBody: body, signature: sig, timestamp: ts, key: 'x', now: NOW }).reason === 'mismatch');
check('tampered body', gw.verifySignature({ rawBody: body + ' ', signature: sig, timestamp: ts, key: 'k', now: NOW }).reason === 'mismatch');
check('a 2-day-old retry still verifies (gateway backoff)', gw.verifySignature({ rawBody: body, signature: sig, timestamp: ts, key: 'k', now: NOW + 2 * 86_400_000 }).ok);
check('stale (> 3 days)', gw.verifySignature({ rawBody: body, signature: sig, timestamp: ts, key: 'k', now: NOW + 3 * 86_400_000 + 1000 }).reason === 'stale');
check('missing headers', gw.verifySignature({ rawBody: body, key: 'k', now: NOW }).reason === 'missing');
check('no key configured fails closed', gw.verifySignature({ rawBody: body, signature: sig, timestamp: ts, key: '', now: NOW }).reason === 'no-key');

// ---- keywords ----
console.log('optKeyword');
check('STOP variants', ['STOP', 'stop', ' Stop. ', 'unsubscribe', 'STOPALL'].every((b) => pilot.optKeyword(b) === 'stop'));
check('START', pilot.optKeyword('start') === 'start');
check('sentence with stop is not a keyword', pilot.optKeyword('please stop by tomorrow') === null);

// ---- gateway calls (fake fetch) ----
console.log('gateway adapter');
const calls = [];
const fakeFetch = (handlers) => async (url, init) => {
  calls.push({ url, ...init, body: init.body ? JSON.parse(init.body) : undefined });
  const h = handlers(url, init);
  return { ok: h.status < 300, status: h.status, json: async () => h.body };
};
calls.length = 0;
const sent = await gw.sendText({ id: 'gf-1', to: MY, text: 'Hi' }, {
  env: ENV_ON, fetchImpl: fakeFetch(() => ({ status: 202, body: { id: 'gf-1', state: 'Pending' } })),
});
check('send posts to /messages', calls[0].url === 'https://api.sms-gate.app/3rdparty/v1/messages' && calls[0].method === 'POST');
check('send body shape', calls[0].body.id === 'gf-1' && calls[0].body.textMessage.text === 'Hi' && calls[0].body.phoneNumbers[0] === MY && calls[0].body.withDeliveryReport === true);
check('basic auth header', calls[0].headers.Authorization === `Basic ${Buffer.from('u:p').toString('base64')}`);
check('send result', sent.id === 'gf-1' && sent.mock === false);
const mockSend = await gw.sendText({ id: 'gf-2', to: MY, text: 'Hi' }, { env: { SMS_GATEWAY_MOCK: 'true' }, fetchImpl: () => { throw new Error('network!'); } });
check('mock never touches the network', mockSend.mock === true);
let threw = null;
try {
  await gw.sendText({ id: 'gf-3', to: MY, text: 'Hi' }, { env: ENV_ON, fetchImpl: fakeFetch(() => ({ status: 503, body: { error: 'QueueLimitExceeded' } })) });
} catch (e) { threw = e; }
check('gateway error throws with status', threw && threw.status === 503 && /QueueLimitExceeded/.test(threw.message));

calls.length = 0;
const URL_NEW = 'https://new.example/api/sms-webhook';
const reg = await gw.registerWebhooks(URL_NEW, {
  env: ENV_ON,
  fetchImpl: fakeFetch((url, init) => {
    if (init.method === 'GET') return { status: 200, body: [
      { id: 'w1', event: 'sms:received', url: 'https://old.example/api/sms-webhook' },
      { id: 'w2', event: 'sms:sent', url: URL_NEW },
    ] };
    return { status: init.method === 'POST' ? 201 : 204, body: {} };
  }),
});
check('old URL removed', calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/webhooks/w1')) && reg.removed.includes('sms:received'));
check('existing registration kept', reg.kept.includes('sms:sent') && !calls.some((c) => c.method === 'POST' && c.body.event === 'sms:sent'));
check('missing events registered', ['sms:received', 'sms:delivered', 'sms:failed', 'system:ping'].every((e) => reg.registered.includes(e)));

// ---- fake pg client ----
function fakeDb() {
  const db = { convos: [], msgs: [], events: new Set(), status: null, seq: 0, tx: [], snapshot: null, failOn: null };
  const RANK = { queued: 0, pending: 1, sent: 2, delivered: 3, failed: 3 };
  const client = {
    db,
    release() {},
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') { db.tx.push(s); if (s === 'ROLLBACK' && db.snapshot) { db.events = new Set(db.snapshot); } if (s === 'BEGIN') db.snapshot = [...db.events]; return { rows: [] }; }
      if (db.failOn && s.startsWith(db.failOn)) throw new Error('db hiccup');
      if (s.startsWith('INSERT INTO sms_webhook_events')) {
        if (db.events.has(params[0])) return { rows: [] };
        db.events.add(params[0]); return { rows: [{ envelope_id: params[0] }] };
      }
      if (s.startsWith('INSERT INTO sms_gateway_status')) { db.status = { device_id: params[0], last_event: params[1], last_seen_at: new Date() }; return { rows: [] }; }
      if (s.startsWith('SELECT device_id, last_seen_at')) return { rows: db.status ? [db.status] : [] };
      if (s.startsWith('INSERT INTO sms_conversations')) {
        let c = db.convos.find((x) => x.phone === params[0]);
        if (!c) { c = { id: db.convos.length + 1, phone: params[0], opted_out_at: null, unread_count: 0, last_message_at: null }; db.convos.push(c); }
        return { rows: [c] };
      }
      if (s.startsWith("INSERT INTO sms_messages (conversation_id, direction, body, status, gateway_message_id, created_at")) {
        if (db.msgs.some((m) => m.gateway_message_id === params[2])) return { rows: [] };
        const m = { id: ++db.seq, conversation_id: params[0], direction: 'in', body: params[1], status: 'received', gateway_message_id: params[2], created_at: params[3] };
        db.msgs.push(m); return { rows: [{ id: m.id }] };
      }
      if (s.startsWith('UPDATE sms_conversations SET unread_count = unread_count + 1')) {
        const c = db.convos.find((x) => x.id === params[0]);
        c.unread_count += 1; c.last_message_at = params[1];
        if (params[2] === 'stop') c.opted_out_at = c.opted_out_at || new Date();
        if (params[2] === 'start') c.opted_out_at = null;
        return { rows: [] };
      }
      if (s.startsWith('UPDATE sms_messages SET status = $2')) {
        const m = db.msgs.find((x) => x.gateway_message_id === params[0] && x.direction === 'out');
        if (!m || !(RANK[m.status] < RANK[params[1]])) return { rows: [] };
        m.status = params[1]; if (params[1] === 'failed') m.error = params[2]; if (params[1] === 'delivered') m.error = null;
        return { rows: [{ id: m.id }] };
      }
      if (s.startsWith('SELECT COUNT(*)::int AS n FROM sms_messages')) return { rows: [{ n: db.msgs.filter((m) => m.direction === 'out').length }] };
      if (s.startsWith("INSERT INTO sms_messages (conversation_id, direction, body, status, gateway_message_id, sent_by")) {
        const m = { id: ++db.seq, conversation_id: params[0], direction: 'out', body: params[1], status: 'queued', gateway_message_id: params[2], sent_by: params[3] };
        db.msgs.push(m); return { rows: [m] };
      }
      if (s.startsWith('UPDATE sms_conversations SET last_message_at = NOW()')) return { rows: [] };
      if (s.startsWith("UPDATE sms_messages SET status = CASE WHEN status = 'queued' THEN 'pending'")) {
        const m = db.msgs.find((x) => x.id === params[0]); if (m.status === 'queued') m.status = 'pending'; return { rows: [m] };
      }
      if (s.startsWith("UPDATE sms_messages SET status = CASE WHEN status = 'queued' THEN 'failed'")) {
        const m = db.msgs.find((x) => x.id === params[0]); if (m.status === 'queued') { m.status = 'failed'; m.error = params[1]; } return { rows: [m] };
      }
      if (s.startsWith('SELECT phone FROM sms_conversations')) { const c = db.convos.find((x) => x.id === params[0]); return { rows: c ? [c] : [] }; }
      if (s.startsWith('SELECT id, phone, display_name, opted_out_at FROM sms_conversations')) { const c = db.convos.find((x) => x.id === params[0]); return { rows: c ? [c] : [] }; }
      if (s.startsWith('SELECT id, direction, body, status')) return { rows: db.msgs.filter((m) => m.conversation_id === params[0]) };
      if (s.startsWith('UPDATE sms_conversations SET unread_count = 0')) { const c = db.convos.find((x) => x.id === params[0]); if (c) c.unread_count = 0; return { rows: [] }; }
      if (s.startsWith('SELECT c.id, c.phone')) return { rows: db.convos };
      // S3 (0028) is not applied in this fake: savepoints are fine, S3 queries fail like Postgres would.
      if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)/.test(s)) { (db.savepoints ||= []).push(s); return { rows: [] }; }
      if (/status = 'closed'|sms_conversation_events|assigned_to|^SELECT c\.\*/.test(s)) { const e = new Error('column does not exist'); e.code = '42703'; throw e; }
      throw new Error(`unexpected SQL: ${s.slice(0, 90)}`);
    },
  };
  return client;
}

// ---- webhook processing ----
console.log('processWebhookEvent');
const client = fakeDb();
const env = ENV_ON;
const recv = (id, sender, message, messageId = id) => ({ deviceId: 'dev1', event: 'sms:received', id, payload: { messageId, message, sender, receivedAt: '2026-12-11T10:00:00.000+11:00' } });
let r = await pilot.processWebhookEvent(client, recv('e1', '0412345678', 'Hello Grays'), { env });
check('allowed sender stored', r.status === 'ok' && client.db.msgs.length === 1 && client.db.msgs[0].body === 'Hello Grays');
check('conversation created + unread', client.db.convos[0].phone === MY && client.db.convos[0].unread_count === 1);
check('heartbeat recorded', client.db.status?.device_id === 'dev1');
r = await pilot.processWebhookEvent(client, recv('e1', '0412345678', 'Hello Grays'), { env });
check('retry of same envelope is a duplicate', r.status === 'duplicate' && client.db.msgs.length === 1);
r = await pilot.processWebhookEvent(client, recv('e2', '+61499999999', 'stranger'), { env });
check('non-pilot sender dropped, not stored', r.status === 'ignored' && client.db.msgs.length === 1 && client.db.convos.length === 1);
r = await pilot.processWebhookEvent(client, recv('e3', MY, 'STOP'), { env });
check('STOP opts out', r.detail === 'received-stop' && client.db.convos[0].opted_out_at);
r = await pilot.processWebhookEvent(client, { deviceId: 'dev1', event: 'system:ping', id: 'p1', payload: { health: {} } }, { env });
check('ping ok', r.status === 'ok' && client.db.status.last_event === 'system:ping');
r = await pilot.processWebhookEvent(client, { event: 'sms:received', payload: {} }, { env });
check('malformed envelope ignored', r.status === 'ignored');

// ---- API handler ----
console.log('handleSmsApi');
function fakeRes() {
  return { statusCode: 0, body: null, headers: {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader(k, v) { this.headers[k] = v; } };
}
async function api(method, resource, { auth = SUPER, body, query = {}, envOver = env, fetchImpl } = {}) {
  const res = fakeRes();
  await pilot.handleSmsApi(
    { method, query: { resource, ...query }, headers: auth ? { authorization: auth, host: 'preview.example' } : {}, body },
    res,
    { getClient: async () => client, env: envOver, fetchImpl: fetchImpl || fakeFetch(() => ({ status: 202, body: { id: 'x' } })) },
  );
  return res;
}
check('no login → 401', (await api('GET', 'status', { auth: null })).statusCode === 401);
check('staff → 403', (await api('GET', 'status', { auth: STAFF })).statusCode === 403);
const off = await api('GET', 'status', { envOver: { ...env, FEATURE_SMS_PILOT: '' } });
check('pilot off → 404 SMS_PILOT_DISABLED', off.statusCode === 404 && off.body.code === 'SMS_PILOT_DISABLED');
const st = await api('GET', 'status');
check('status masks numbers', st.statusCode === 200 && st.body.allowedNumbers[0] === '•••• •678' && !JSON.stringify(st.body).includes('412345'));

let s = await api('POST', 'send', { body: { to: MY, text: 'Hi back' } });
check('opted-out number blocked (409)', s.statusCode === 409 && s.body.code === 'OPTED_OUT');
await pilot.processWebhookEvent(client, recv('e4', MY, 'start'), { env });
check('START opts back in', client.db.convos[0].opted_out_at === null);

calls.length = 0;
s = await api('POST', 'send', { body: { to: '0412 345 678', text: 'Hi back' }, fetchImpl: fakeFetch(() => ({ status: 202, body: { id: 'x' } })) });
check('send to pilot number → pending', s.statusCode === 200 && s.body.message.status === 'pending' && s.body.message.sent_by === 'GS');
const outId = client.db.msgs.find((m) => m.direction === 'out').gateway_message_id;
check('our id sent to the gateway', calls[0].body.id === outId && /^gf-[0-9a-f]{16}$/.test(outId));
check('not-allowed number → 403', (await api('POST', 'send', { body: { to: '0400 000 000', text: 'x' } })).statusCode === 403);
check('empty text → 400', (await api('POST', 'send', { body: { to: MY, text: '  ' } })).statusCode === 400);
check('too long → 400', (await api('POST', 'send', { body: { to: MY, text: 'x'.repeat(1001) } })).statusCode === 400);
check('bad number → 400', (await api('POST', 'send', { body: { to: 'abc', text: 'x' } })).statusCode === 400);

await pilot.processWebhookEvent(client, { deviceId: 'dev1', event: 'sms:delivered', id: 'd1', payload: { messageId: outId } }, { env });
await pilot.processWebhookEvent(client, { deviceId: 'dev1', event: 'sms:sent', id: 's1', payload: { messageId: outId } }, { env });
check('late "sent" never overwrites "delivered"', client.db.msgs.find((m) => m.gateway_message_id === outId).status === 'delivered');
await pilot.processWebhookEvent(client, { deviceId: 'dev1', event: 'sms:failed', id: 'f1', payload: { messageId: outId, reason: 'x' } }, { env });
check('"delivered" is final (late "failed" ignored)', client.db.msgs.find((m) => m.gateway_message_id === outId).status === 'delivered');
check('the SQL guard ranks statuses', /CASE status::text WHEN 'queued' THEN 0/.test(String(pilot.processWebhookEvent)) || pilot.STATUS_RANK.delivered === 3);
check('bad conversation_id → 400 (not a 500)', (await api('POST', 'send', { body: { conversation_id: 'abc', text: 'x' } })).statusCode === 400);

const fail = await api('POST', 'send', { body: { conversation_id: 1, text: 'again' }, fetchImpl: fakeFetch(() => ({ status: 503, body: { error: 'QueueLimitExceeded' } })) });
check('gateway refusal → 502 + message marked failed', fail.statusCode === 502 && fail.body.message.status === 'failed');

for (let i = 0; i < 25; i += 1) client.db.msgs.push({ id: 900 + i, direction: 'out', conversation_id: 1, status: 'sent' });
check('rate limit → 429', (await api('POST', 'send', { body: { to: MY, text: 'x' } })).statusCode === 429);

const msgs = await api('GET', 'messages', { query: { conversation: '1' } });
check('messages listed + marked read', msgs.statusCode === 200 && msgs.body.messages.length > 0 && client.db.convos[0].unread_count === 0);
check('messages needs a conversation', (await api('GET', 'messages')).statusCode === 400);
check('conversations list', (await api('GET', 'conversations')).body.conversations.length === 1);
check('unknown resource → 404', (await api('GET', 'nope')).statusCode === 404);

// ---- webhook URL ----
console.log('webhookUrlFor');
check('branch URL preferred', pilot.webhookUrlFor({ headers: { host: 'a.example' } }, { VERCEL_BRANCH_URL: 'b.example' }) === 'https://b.example/api/sms-webhook');
check('dedicated bypass token appended', pilot.webhookUrlFor({ headers: { host: 'a.example' } }, { SMS_WEBHOOK_BYPASS_SECRET: 'tok' }) === 'https://a.example/api/sms-webhook?x-vercel-protection-bypass=tok');
check('the project-wide bypass secret is never used', !pilot.webhookUrlFor({ headers: { host: 'a.example' } }, { VERCEL_AUTOMATION_BYPASS_SECRET: 'main' }).includes('main'));

// ---- the HTTP-free webhook handler ----
console.log('handleSmsWebhook');
const wc = fakeDb();
const hook = async (envelope, { key = 'k', sigKey = key, tsOver, envOver = env } = {}) => {
  const raw = Buffer.from(JSON.stringify(envelope));
  const t = tsOver || String(Math.floor(Date.now() / 1000));
  return pilot.handleSmsWebhook({ rawBody: raw, signature: gw.signBody(raw.toString('utf8'), t, sigKey), timestamp: t, getClient: async () => wc, env: { ...envOver, SMS_GATEWAY_SIGNING_KEY: key } });
};
let h = await hook(recv('w1', MY, 'via http'));
check('signed webhook → 200 + stored inside a transaction', h.status === 200 && wc.db.msgs.length === 1 && wc.db.tx.join(',') === 'BEGIN,COMMIT');
h = await hook(recv('w2', MY, 'x'), { sigKey: 'wrong' });
check('bad signature → 401, nothing stored', h.status === 401 && wc.db.msgs.length === 1);
h = await hook(recv('w3', MY, 'x'), { envOver: { ...env, FEATURE_SMS_PILOT: '' } });
check('pilot off → 200 ignored', h.status === 200 && h.body.ignored === 'sms-pilot-disabled');
h = await hook(recv('w4', MY, 'x'), { key: '' });
check('no signing key → 503', h.status === 503);
wc.db.tx = []; wc.db.failOn = 'INSERT INTO sms_messages';
h = await hook(recv('w5', MY, 'lost?'));
check('DB failure → 500 + ROLLBACK', h.status === 500 && wc.db.tx.join(',') === 'BEGIN,ROLLBACK');
wc.db.failOn = null;
h = await hook(recv('w5', MY, 'lost?'));
check('the retry is processed, not called a duplicate', h.status === 200 && h.body.status === 'ok' && wc.db.msgs.some((m) => m.body === 'lost?'));
const bad = Buffer.from('not json'); const t0 = String(Math.floor(Date.now() / 1000));
h = await pilot.handleSmsWebhook({ rawBody: bad, signature: gw.signBody('not json', t0, 'k'), timestamp: t0, getClient: async () => wc, env: { ...env, SMS_GATEWAY_SIGNING_KEY: 'k' } });
check('signed but invalid JSON → 400', h.status === 400);
check('explicit override wins', pilot.webhookUrlFor({}, { SMS_WEBHOOK_URL: 'https://x/y' }) === 'https://x/y');

console.log(`\nsms-pilot smoke: ${passed} checks passed`);
