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
  eq('queued for someone else and for yourself (owner, 23 Dec 2026); not for nobody, or while off', [await queued({}), await queued({ userId: 'gm' }), await queued({ assignedTo: null }), await queued({}, {})], [1, 1, 0, 0]);
  const mail = E.assignedEmail({ ticket_id: 7, title: 'Belt\nslips', priority: 'Urgent', to_name: 'Gray', by_name: 'Nick', contact_phone: '0400 000 000' }, { PORTAL_URL: 'https://portal.example/' });
  check('worded for a ticket you gave yourself', E.assignedEmail({ ticket_id: 7, title: 'x', priority: 'Normal', to_name: 'Gray', by_name: 'Gray', to_user: 'GM', assigned_by: 'GM' }, {}).text.includes('You assigned warranty ticket WT-0007 to yourself.'));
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

console.log('\nfiles on tickets:');
{
  const F = await import('../lib/warranty/files.js');
  const W = await import('../src/utils/warranty.js');
  const { GraphError } = await import('../lib/msgraph.js');
  const MB = 1024 * 1024;
  eq('the screen and the server allow the same types', W.FILE_EXTENSIONS, F.FILE_EXTENSIONS);
  check('every agreed type is allowed, in any case', 'jpg jpeg png heic heif webp mp4 mov m4v pdf doc docx xls xlsx csv TXT'.split(' ').every((e) => F.isAllowedTicketFile(`a.${e}`) && !W.fileProblem({ name: `a.${e}`, size: 1 })));
  check('everything else is refused, on both', ['a.html', 'a.htm', 'a.svg', 'a.js', 'a.exe', 'a.zip', 'a.xlsm', 'a.pdf.html', 'a.jpg ;.svg', 'pdf', 'a.', '', 'a.xhtml', 'a.gif'].every((n) => !F.isAllowedTicketFile(n) && W.fileProblem({ name: n, size: 1 })));
  check('empty and over 300 MB are refused on the screen; exactly 300 MB is fine', W.fileProblem({ name: 'a.pdf', size: 0 }) && W.fileProblem({ name: 'a.pdf', size: 300 * MB + 1 }) && !W.fileProblem({ name: 'a.pdf', size: 300 * MB }));
  eq('folder names', [F.ticketFolderName({ ticket_id: 1, invoice: '18030/18093' }), F.ticketFolderName({ ticket_id: 2, invoice: null })], ['WT-0001 - 18030-18093', 'WT-0002 - No invoice']);
  const stored = F.storedFileName('belt?.jpg', new Date('2026-12-23T03:32:10Z'), 'a1b2c3');
  eq('stored with the time and a mark; staff see the plain name', [stored, F.shownFileName(stored)], ['2026-12-23 14-32-10 belt- (a1b2c3).jpg', 'belt-.jpg']);
  check('two files with one name in the same second never share a name', F.storedFileName('image.jpg', new Date(0)) !== F.storedFileName('image.jpg', new Date(0)));
  check('a long name cut through an emoji can still be sent', encodeURIComponent(F.storedFileName(`${'x'.repeat(79)}\u{1F600}.pdf`)).endsWith('.pdf'));

  // A tiny database and SharePoint, behind the real route.
  const setup = ({ ready = true, configured = true, invoice = '1041', status = 'In progress' } = {}) => {
    const s = { folders: {}, files: [], events: [], sql: [], tx: null, items: new Map(), made: [], sessions: [], deleted: [], invoice, status };
    s.client = { release() {}, query: async (t, p = []) => {
      s.sql.push(t);
      const rows = (r) => ({ rows: r, rowCount: r.length });
      if (t === 'BEGIN') { s.tx = JSON.stringify([s.files, s.events]); return rows([]); }
      if (t === 'COMMIT') { s.tx = null; return rows([]); }
      if (t === 'ROLLBACK') { [s.files, s.events] = JSON.parse(s.tx); s.tx = null; return rows([]); }
      if (/w1:ready/.test(t)) return rows([{ ready: true }]);
      if (/w2:ready/.test(t)) return rows([{ ready }]);
      if (/w2:ticket /.test(t)) return rows(p[0] === 1 || p[0] === 2 ? [{ ticket_id: p[0], invoice: s.invoice }] : []);
      if (!ready && /w2:/.test(t)) throw Object.assign(new Error('no table'), { code: '42P01' });
      if (/w2:folder /.test(t)) return rows(s.folders[p[0]] ? [s.folders[p[0]]] : []);
      if (/w2:folder-add/.test(t)) { s.folders[p[0]] = s.folders[p[0]] || { drive_item_id: p[1], name: p[2], web_url: p[3] }; return rows([]); }
      if (/w2:folder-gone/.test(t)) { if (s.folders[p[0]]?.drive_item_id === p[1]) delete s.folders[p[0]]; return rows([]); }
      if (/w2:files /.test(t)) return rows(s.files.filter((f) => f.ticket_id === p[0] && !f.deleted_at));
      if (/w2:file-add/.test(t)) {
        if (s.files.some((f) => f.drive_item_id === p[1])) return rows([]);
        s.files.push({ id: s.files.length + 1, ticket_id: p[0], drive_item_id: p[1], file_name: p[2], mime_type: p[3], size_bytes: String(p[4]), uploaded_by: p[5], deleted_at: null });
        return rows([{ id: s.files.length }]);
      }
      if (/w2:file-known/.test(t)) return rows(s.files.filter((f) => f.drive_item_id === p[0]));
      if (/w2:file /.test(t)) return rows(s.files.filter((f) => f.id === p[0] && f.ticket_id === p[1] && !f.deleted_at));
      if (/w2:file-delete/.test(t)) { const f = s.files.find((x) => x.id === p[0] && !x.deleted_at); if (f) { f.deleted_at = 'now'; f.deleted_by = p[1]; } return rows(f ? [f] : []); }
      if (/w1:event /.test(t)) { if (s.failEvent) throw new Error('db down'); s.events.push({ ticket_id: p[0], kind: p[1], old_value: p[3], new_value: p[4], user_id: p[5] }); return rows([]); }
      if (/w1:touch/.test(t)) return { rows: [], rowCount: 1 };
      throw new Error(`unexpected SQL: ${t}`);
    } };
    const gone = () => new GraphError('itemNotFound', { status: 404 });
    s.graph = {
      rootFolder: async () => ({ id: 'root' }),
      ensureFolder: async (parent, name) => { s.made.push(`${parent}/${name}`); return { id: `${parent}/${name}`, name, webUrl: 'https://sp/f' }; },
      createUploadSession: async (folder, name) => { if (s.lostFolder === folder) { s.lostFolder = null; throw gone(); } s.sessions.push([folder, name]); return { uploadUrl: 'https://upload/1', expiresAt: '2999-01-01T00:00:00Z' }; },
      getItem: async (id) => { if (!s.items.has(id)) throw gone(); return s.items.get(id); },
      getChild: async (folder, name) => { const f = [...s.items.values()].find((i) => i.name === name && i.parentReference.id === folder); if (!f) throw gone(); return f; },
      childrenWithThumbnails: async () => { if (s.down) throw new GraphError('down', { status: 503 }); return [...s.items.values()].map((i) => ({ id: i.id, thumbnail: `https://thumb/${i.id}` })); },
      viewLinks: async (id) => { if (!s.items.has(id)) throw gone(); return { name: 'x', mimeType: null, downloadUrl: `https://dl/${id}`, large: `https://large/${id}` }; },
      deleteItem: async (id) => { if (s.down) throw new GraphError('down', { status: 503 }); s.deleted.push(id); },
    };
    s.put = (id, name, over = {}) => s.items.set(id, { id, name, size: 1000, file: { mimeType: 'x/y' }, parentReference: { id: s.folders[1]?.drive_item_id }, ...over });
    s.call = async (method, resource, { user = 'GM', roles = ['staff'], body, id = 1, ...query } = {}) => {
      const r = { code: 200, headers: {}, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } };
      await handleWarranty({ method, query: { resource, id, ...query }, headers: { authorization: `Bearer ${jwt.sign({ id: user, roles }, process.env.JWT_SECRET)}` }, body }, r, { getClient: async () => s.client, env: {}, files: { graph: s.graph, configured } });
      return r;
    };
    s.start = (name = 'belt.jpg', size = 1000, o = {}) => s.call('POST', 'upload-session', { body: { file_name: name, size }, ...o });
    s.complete = (body, o = {}) => s.call('POST', 'complete', { body, ...o });
    return s;
  };
  const quiet = async (fn) => { const { error } = console; console.error = () => {}; try { return await fn(); } finally { console.error = error; } };

  {
    const s = setup();
    const up = await s.start();
    eq('an upload goes to the ticket’s own folder', s.made, ['root/Warranty tickets', 'root/Warranty tickets/WT-0001 - 1041']);
    check('… with a one-off link and a name the server chose', up.code === 200 && up.body.upload_url === 'https://upload/1' && up.body.chunk_bytes % (320 * 1024) === 0 && s.sessions[0][1] === up.body.file_name);
    s.invoice = '9999';
    await s.start('two.pdf');
    check('a later invoice change keeps the same folder', s.sessions[1][0] === s.sessions[0][0] && s.made.length === 2);
    s.lostFolder = s.folders[1].drive_item_id;
    check('a folder deleted in SharePoint is made again, once', (await s.start()).code === 200 && s.folders[1].drive_item_id.endsWith('9999'));
    const refusedNames = [];
    for (const [n, z] of [['x.svg', 1], ['x.html', 1], ['x.pdf', 0], ['x.pdf', 300 * MB + 1], ['x.pdf', 1.5], ['', 1], [`${'x'.repeat(201)}.pdf`, 1]]) refusedNames.push((await s.start(n, z)).code);
    check('the server refuses bad types, empty and oversized files', refusedNames.every((c) => c === 400), refusedNames);
    eq('no such ticket', (await s.start('a.pdf', 1, { id: 99 })).code, 404);
  }
  {
    const s = setup({ status: 'Resolved' });
    check('nothing uploaded yet → nothing to record', (await s.complete({ drive_item_id: 'A' })).code === 400);
    const { file_name: name } = (await s.start()).body;
    s.put('A', name);
    const first = await s.complete({ drive_item_id: 'A' });
    await s.complete({ drive_item_id: 'A' });
    await s.complete({ file_name: name, size: 1000 });
    eq('recorded once however often it is finished, on a resolved ticket too', [first.code, s.files.length, s.events], [200, 1, [{ ticket_id: 1, kind: 'file', old_value: null, new_value: 'belt.jpg', user_id: 'GM' }]]);
    s.put('OTHER', 'secret.pdf', { parentReference: { id: 'another-folder' } });
    s.put('DIR', 'sub.pdf', { file: undefined });
    s.put('SVG', 'x.svg'); s.put('HTML', 'x.html'); s.put('BIG', 'x.pdf', { size: 300 * MB + 1 }); s.put('ZERO', 'x.pdf', { size: 0 });
    const codes = [];
    for (const id of ['OTHER', 'DIR', 'SVG', 'HTML', 'BIG', 'ZERO', 'NOPE']) codes.push((await s.complete({ drive_item_id: id })).code);
    check('refused: another folder’s file, a folder, SVG, HTML, too big, empty, missing', codes.every((c) => c === 400) && s.files.length === 1 && !s.deleted.length, codes);
    await s.start('b.pdf', 1, { id: 2 });
    eq('a file in ticket 1 can’t be recorded on ticket 2', (await s.complete({ drive_item_id: 'A' }, { id: 2 })).code, 400);
    check('by name, the size must match and paths are refused', (await s.complete({ file_name: name, size: 5 })).code === 400 && (await s.complete({ file_name: '../x.pdf', size: 5 })).code === 400);
    s.put('B', 'b.pdf'); s.failEvent = true;
    check('no history entry → no file recorded', (await quiet(() => s.complete({ drive_item_id: 'B' }))).code === 500 && s.files.length === 1);
    s.failEvent = false;

    eq('a photo opens in the viewer, by a link that is never cached', [(await s.call('GET', 'file-link', { file: 1 })).body, (await s.call('GET', 'file-link', { file: 1 })).headers['Cache-Control']], [{ kind: 'image', url: 'https://dl/A', file_name: 'belt.jpg' }, 'no-store']);
    await s.complete({ drive_item_id: 'B' });
    eq('a document gets a plain link, not a preview', (await s.call('GET', 'file-link', { file: 2 })).body, { kind: 'document', url: 'https://dl/B', file_name: 'b.pdf' });
    eq('a file can’t be opened or deleted through another ticket', [(await s.call('GET', 'file-link', { file: 1, id: 2 })).code, (await s.call('DELETE', 'file', { file: 1, id: 2, roles: ['superadmin'] })).code], [404, 404]);

    const list = (await s.call('GET', 'files')).body;
    check('the list says who, what and which are documents, and gives no SharePoint ids', list.files.length === 2 && list.files[0].uploaded_by === 'GM' && list.files[1].document && !list.files[0].document && list.files[0].size_bytes === 1000 && list.files[0].drive_item_id === undefined && list.can_delete === false);
    const notAllowed = [];
    for (const r of ['admin', 'logistics', 'sales', 'staff']) notAllowed.push((await s.call('DELETE', 'file', { file: 1, roles: [r] })).code);
    check('only a superadmin can delete', notAllowed.every((c) => c === 403) && !s.deleted.length && !s.files[0].deleted_at);
    s.down = true;
    check('SharePoint down: deleting changes nothing, and the list still works and says so', (await quiet(() => s.call('DELETE', 'file', { file: 1, roles: ['superadmin'] }))).code === 502 && !s.files[0].deleted_at && /isn’t answering/.test((await quiet(() => s.call('GET', 'files'))).body.problem));
    s.down = false;
    await s.call('DELETE', 'file', { file: 1, user: 'GS', roles: ['superadmin'] });
    eq('deleted in SharePoint, kept on record, in the history', [s.deleted, s.files[0].deleted_by, s.events.at(-1)], [['A'], 'GS', { ticket_id: 1, kind: 'file', old_value: 'belt.jpg', new_value: null, user_id: 'GS' }]);
    eq('deleting again → 404; finishing a deleted upload again does not bring it back', [(await s.call('DELETE', 'file', { file: 1, roles: ['superadmin'] })).code, (await s.complete({ drive_item_id: 'A' })).code, (await s.call('GET', 'files')).body.files.length], [404, 400, 1]);
  }
  {
    const early = setup({ ready: false });
    check('before migration 0031 the area says it is not ready and saves are refused', /0031/.test((await early.call('GET', 'files')).body.off_because) && (await early.start()).code === 409 && (await early.complete({ drive_item_id: 'A' })).code === 409);
    const off = setup({ configured: false });
    check('without SharePoint it says so', /isn’t connected/.test((await off.call('GET', 'files', { id: undefined })).body.off_because) && (await off.start()).code === 503);
    const s = setup();
    const codes = [];
    for (const [user, roles] of [['TE', ['technician']], ['WS', ['workshop']], ['WK', ['admin']]]) for (const [m, r] of [['GET', 'files'], ['GET', 'file-link'], ['POST', 'upload-session'], ['POST', 'complete'], ['DELETE', 'file']]) codes.push((await s.call(m, r, { user, roles, file: 1, body: {} })).code);
    check('workshop logins → 403 on every file action, no database used', codes.every((c) => c === 403) && !s.sql.length, codes);
  }
}

console.log('\ndatabase connections while SharePoint is slow:');
{
  const { perQueryClient } = await import('../lib/warranty/files.js');
  let out = 0; let most = 0; const seen = [];
  const pool = async () => { out += 1; most = Math.max(most, out); return { query: async (t) => { seen.push(t); if (t === 'bad') throw new Error('x'); return { rows: [] }; }, release: () => { out -= 1; } }; };
  const c = perQueryClient(pool);
  await c.query('a'); const between = out;
  await c.query('bad').catch(() => {}); const afterError = out;
  await c.query('BEGIN'); await c.query('b'); const inside = out; await c.query('COMMIT'); const afterCommit = out;
  await c.query('BEGIN'); c.release(); c.release();
  eq('borrowed per query, kept only inside a transaction, always given back', [between, afterError, inside, afterCommit, out, most], [0, 0, 1, 0, 0, 1]);
}

console.log('\nsafety:');
{
  const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const sql = src('lib/warranty/tickets.js');
  check('tickets and history are never deleted; history is never edited', !/DELETE FROM/i.test(sql) && !/UPDATE warranty_ticket_events/i.test(sql));
  const filesSql = src('lib/warranty/files.js');
  check('file records and history are never erased, and files touch no other table', !/DELETE FROM warranty_ticket_(files|events)/i.test(filesSql) && [...filesSql.matchAll(/(?:UPDATE|INSERT INTO|DELETE FROM)\s+(\w+)/g)].every((m) => /^warranty_/.test(m[1])));
  check('0031 rollback refuses while files are recorded', /RAISE EXCEPTION/.test(src('db/migrations/0031_warranty_files_down.sql')));
  check('no price or cost is ever read', !/selling_price|avg_cost|outstanding_balance|unit_cost|custom_unit_price/i.test(sql));
  check('never touches stock, workorders, deliveries or the website', !/(UPDATE|INSERT INTO)\s+(product|workorder|delivery|customers|woo_)/i.test(sql));
  check('email check and test are superadmin only', /resource === 'email'\) \{\s*if \(!isSuperadmin\(auth\.roles\)\)/.test(src('lib/warranty/index.js')));
  check('one-segment route', /case 'warranty'/.test(src('api/[...path].js')));
  check('rollback refuses while tickets exist', /RAISE EXCEPTION/.test(src('db/migrations/0030_warranty_tickets_down.sql')));
}
console.log(`\n${passed} checks passed`);
