// scripts/warranty-tickets-smoke.mjs — W1 (owner, 23 Dec 2026): warranty tickets, the rules offline.
// The SQL is proven against Neon dev (see the PR).   node scripts/warranty-tickets-smoke.mjs
import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'w1-smoke-secret';
const R = await import('../lib/warranty/rules.js');
const { handleWarranty } = await import('../lib/warranty/index.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const eq = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), { got: a, want: b });
const refused = (fn) => { try { fn(); return null; } catch (e) { if (!(e instanceof R.TicketRefused)) throw e; return [e.status, e.message, e.missing]; } };

console.log('tickets:');
eq('ticket numbers', [R.ticketNumber(1), R.ticketNumber(12345)], ['WT-0001', 'WT-12345']);

const base = { ticket_id: 1, status: 'New', priority: 'Normal', coverage: 'Not decided', coverage_reason: null, resolution: null, assigned_to: null, title: 'Belt slips', description: 'x', contact_name: 'Iron Gym', contact_phone: null, contact_email: null, site_address: null, invoice_ref: '1041' };
const plan = (changes, over = {}) => R.planUpdate({ ...base, ...over }, changes);

console.log('\nworking a ticket:');
{
  const a = plan({ assigned_to: 'GM' });
  eq('assigning a New ticket starts it', [a.set.assigned_to, a.set.status, a.events.map((e) => e.kind)], ['GM', 'In progress', ['assigned', 'status']]);
  eq('assigning a waiting ticket keeps its status', plan({ assigned_to: 'GM' }, { status: 'Waiting on parts' }).set, { assigned_to: 'GM' });
  eq('unassigning is allowed', plan({ assigned_to: null }, { assigned_to: 'GM', status: 'In progress' }).set, { assigned_to: null });
  eq('nothing changed → nothing saved', plan({ title: 'Belt slips' }), { set: {}, events: [] });
  eq('importance is a category', [plan({ priority: 'Urgent' }).set, plan({ priority: 'Urgent' }).events[0].kind], [{ priority: 'Urgent' }, 'priority']);
  check('back to New is refused', refused(() => plan({ status: 'New' }, { status: 'In progress' }))?.[0] === 409);
  check('an unknown status, importance or field is refused', [{ status: 'Closed' }, { priority: 'Low' }, { created_by: 'GM' }, { due_date: '2026-12-31' }, { title: '' }, { contact_name: ' ' }].every((c) => refused(() => plan(c))?.[0] === 400));
}

console.log('\nwarranty decision:');
eq('a decision needs a reason', refused(() => plan({ coverage: 'Covered' })).slice(0, 2), [400, 'Give a reason for the warranty decision']);
eq('decision and reason saved together', plan({ coverage: 'Goodwill', coverage_reason: ' Good customer ' }).set, { coverage: 'Goodwill', coverage_reason: 'Good customer' });
eq('changing your mind is recorded', plan({ coverage: 'Not covered', coverage_reason: 'Misuse' }, { coverage: 'Covered', coverage_reason: 'Motor' }).events.map((e) => [e.old_value, e.new_value, e.body]), [['Covered', 'Not covered', 'Misuse']]);

console.log('\nresolving and reopening:');
eq('says what is missing', refused(() => plan({ status: 'Resolved' })), [422, 'Before resolving: make the warranty decision and write what the outcome was', ['coverage', 'resolution']]);
{
  const ok = plan({ status: 'Resolved', resolution: 'Belt replaced' }, { status: 'In progress', coverage: 'Covered', coverage_reason: 'Belt' });
  eq('resolved with a decision and an outcome', [ok.set.status, ok.set.resolution, ok.resolved], ['Resolved', 'Belt replaced', true]);
  const done = { status: 'Resolved', coverage: 'Covered', coverage_reason: 'Belt', resolution: 'Belt replaced' };
  check('a resolved ticket is locked', refused(() => plan({ title: 'New title' }, done))?.[0] === 409);
  check('reopening needs a reason', refused(() => plan({ status: 'In progress' }, done))?.[0] === 400);
  const re = plan({ status: 'In progress', reopen_reason: 'Slipping again' }, done);
  eq('reopened, with the reason in the history', [re.set, re.reopened, re.events[0].body], [{ status: 'In progress' }, true, 'Slipping again']);
}

console.log('\ntwo people on one ticket:');
{
  const t = { ...base, description: 'Kim wrote this' };
  const e = (changes, expected) => refused(() => R.checkExpected(t, changes, expected));
  check('the same field changed since → refused, naming it', /Description/.test(e({ description: 'Mine' }, { description: 'x' })?.[1]) && e({ description: 'Mine' }, { description: 'x' })[0] === 409);
  eq('a different field, an up-to-date one, or the same new value → fine', [e({ title: 'New' }, { title: 'Belt slips' }), e({ description: 'Mine' }, { description: 'Kim wrote this' }), e({ description: 'Kim wrote this' }, { description: 'x' })], [null, null, null]);
  check('names exactly the fields that clash, serial numbers included', (() => { try { R.checkExpected(t, { description: 'Mine', title: 'New' }, { description: 'x', title: 'Belt slips' }, [{ field: 'serial:3', label: 'Serial number for X' }]); } catch (x) { return JSON.stringify(x.clash) === '["description","serial:3"]'; } return false; })());
  check('a save that does not say what it saw is refused', e({ title: 'New' }, undefined)?.[0] === 409);
}

console.log('\ncreating:');
{
  const good = { title: ' Belt slips ', description: 'Slips at speed', contact_name: 'Iron Gym', typed_items: [{ name: 'Treadmill', quantity: 1 }], priority: 'High' };
  const t = R.cleanNew(good);
  eq('trimmed; Normal unless told otherwise', [t.title, t.priority, R.cleanNew({ ...good, priority: undefined }).priority], ['Belt slips', 'High', 'Normal']);
  check('needs a title, a description, a contact and an item', [{ title: '' }, { description: ' ' }, { typed_items: [] }, { typed_items: [{ name: '', quantity: 1 }] }, { typed_items: [{ name: 'x', quantity: 0 }] }, { contact_name: '' }].every((c) => refused(() => R.cleanNew({ ...good, ...c }))?.[0] === 400));
  check('a title over 120 characters is refused', refused(() => R.cleanNew({ ...good, title: 'x'.repeat(121) }))?.[0] === 400);
}

console.log('\nemail alerts to staff:');
{
  const E = await import('../lib/warranty/emails.js');
  const { createGraph } = await import('../lib/msgraph.js');
  const on = { WARRANTY_EMAILS: 'true', MS_ALERT_MAILBOX: 'portal@example.com', MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's', VERCEL_ENV: 'production' };
  eq('on only when everything is set, never on a Preview', [E.emailsOffBecause(on), ...['WARRANTY_EMAILS', 'MS_ALERT_MAILBOX', 'MS_CLIENT_SECRET'].map((k) => Boolean(E.emailsOffBecause({ ...on, [k]: '' }))), Boolean(E.emailsOffBecause({ ...on, VERCEL_ENV: 'preview' }))], ['', true, true, true, true]);
  const queued = async (o, env = on) => { const sql = []; await E.queueAssigned({ query: async (t) => { sql.push(t); return { rows: [] }; } }, { ticketId: 1, assignedTo: 'GM', userId: 'GS', env, ...o }); return sql.filter((t) => /w4:queue/.test(t)).length; };
  eq('queued for someone else; not for yourself, nobody, or while off', [await queued({}), await queued({ userId: 'gm' }), await queued({ assignedTo: null }), await queued({}, {})], [1, 0, 0, 0]);
  const mail = E.assignedEmail({ ticket_id: 7, title: 'Belt\nslips', priority: 'Urgent', to_name: 'Gray', by_name: 'Nick', contact_phone: '0400 000 000' }, { PORTAL_URL: 'https://portal.example/' });
  eq('subject', mail.subject, 'Urgent: WT-0007 assigned to you: Belt slips');
  check('has the link and no customer details', mail.text.includes('https://portal.example/warranty/7') && !/0400/.test(mail.text), mail.text);
  const run = async (row, sendMail) => {
    const log = [];
    const client = { query: async (t, p) => { if (/w4:waiting/.test(t)) return { rows: [{ id: 5, ticket_id: 7, to_user: 'GM', title: 'x', priority: 'Normal', email: 'gm@example.com', to_name: 'G', still_true: true, ...row }] }; if (/w4:claim/.test(t)) return { rowCount: 1, rows: [{ attempts: row.attempts || 1 }] }; if (/w4:done/.test(t)) log.push(p[1]); return { rows: [] }; } };
    const out = await E.sendQueued(client, { env: on, graph: { sendMail } });
    return [log[0], out.sent];
  };
  const no = async () => { throw new Error('ErrorAccessDenied'); };
  eq('sent, retried, given up after 5, dropped when reassigned, never repeated after a slow reply', [await run({}, async () => {}), await run({}, no), await run({ attempts: 5 }, no), await run({ still_true: false }, async () => {}), await run({}, async () => { throw Object.assign(new Error('timeout'), { maybeSent: true }); })], [['sent', 1], ['waiting', 0], ['failed', 0], ['dropped', 0], ['sent', 1]]);
  const calls = [];
  await createGraph({ env: on, fetch: async (u, o) => { calls.push([String(u), o]); return { ok: true, status: 202, json: async () => ({ access_token: 'tok' }), text: async () => '' }; } }).sendMail('portal@example.com', { to: 'gm@example.com', subject: 'S', text: 'T' });
  const sent = JSON.parse(calls[1][1].body).message;
  eq('one plain-text email from the one mailbox', [calls[1][0].endsWith('/users/portal%40example.com/sendMail'), sent.body.contentType, sent.toRecipients.length], [true, 'Text', 1]);
  const cron = { code: 200, status(c) { cron.code = c; return cron; }, json() { return cron; } };
  await E.handleWarrantyCron({ method: 'GET', headers: {} }, cron, { getClient: async () => { throw new Error('should not connect'); }, env: { CRON_SECRET: 'x' } });
  eq('the daily job refuses callers without the secret', cron.code, 401);
}

console.log('\nwho:');
{
  const res = () => { const r = { code: 200, setHeader() {}, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
  const as = (id, roles, over = {}) => ({ method: 'GET', query: { resource: 'counts' }, headers: { authorization: `Bearer ${jwt.sign({ id, roles }, process.env.JWT_SECRET)}` }, ...over });
  const client = { got: 0, freed: 0, release() { this.freed += 1; }, query: async () => ({ rows: [], rowCount: 0 }) };
  const call = async (req) => { const r = res(); await handleWarranty(req, r, { getClient: async () => { client.got += 1; return client; } }); return r; };
  eq('no login → 401', (await call({ method: 'GET', query: {}, headers: {} })).code, 401);
  const all = ['counts', 'list', 'ticket', 'find-order', 'order', 'for-workorder', 'people', 'note'];
  const blocked = [];
  for (const [id, roles] of [['TE', ['technician']], ['WS', ['workshop']], ['WK', ['admin']]]) for (const resource of all) for (const method of ['GET', 'POST', 'PATCH']) blocked.push((await call(as(id, roles, { method, query: { resource, id: '1' } }))).code);
  check('technician, workshop and the WK kiosk → 403 on everything, no database used', blocked.every((c) => c === 403) && client.got === 0, blocked);
  check('every office role is let in', (await Promise.all(['superadmin', 'admin', 'logistics', 'sales', 'staff'].map((r) => call(as('AA', [r]))))).every((r) => r.code === 200 && r.body.ready === false));
  eq('before migration 0030 a save says why it cannot', (await call(as('AA', ['staff'], { method: 'POST', query: { resource: 'ticket' }, body: {} }))).code, 409);
  check('every connection is released', client.got === client.freed && client.got > 0);
}

console.log('\nsafety:');
{
  const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const sql = src('lib/warranty/tickets.js');
  check('tickets and history are never deleted; history is never edited', !/DELETE FROM/i.test(sql) && !/UPDATE warranty_ticket_events/i.test(sql));
  check('no price or cost is ever read', !/selling_price|avg_cost|outstanding_balance|unit_cost|custom_unit_price/i.test(sql));
  check('never touches stock, workorders, deliveries or the website', !/(UPDATE|INSERT INTO)\s+(product|workorder|delivery|customers|woo_)/i.test(sql));
  check('email check and test are superadmin only', /resource === 'email'\) \{\s*if \(!isSuperadmin\(auth\.roles\)\)/.test(src('lib/warranty/index.js')));
  check('one-segment route', /case 'warranty'/.test(src('api/[...path].js')));
  check('rollback refuses while tickets exist', /RAISE EXCEPTION/.test(src('db/migrations/0030_warranty_tickets_down.sql')));
}
console.log(`\n${passed} checks passed`);
