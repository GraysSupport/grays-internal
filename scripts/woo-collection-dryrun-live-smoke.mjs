// scripts/woo-collection-dryrun-live-smoke.mjs — offline smoke for P22 (owner approved 8 Dec 2026):
// after go-live, a superadmin-only, per-collection, one-off "Send dry-run lines live" for
// collection website sends made while the website sync was in dry run.
//
// Default until pressed (G25e2 decision): a dry-run send counts as sent and GS finishes it by hand.
// The button turns that collection's dry_run rows into real sends ONCE — each row leaves dry_run
// for good, so pressing again (or twice at once) never sends a line twice. Refused while the
// website is still in dry run or the sync is off. Everything is proven against the mock website.
//
//   node scripts/woo-collection-dryrun-live-smoke.mjs

import {
  getCollectionWebsite,
  applyCollectionToWebsite,
  sendDryRunLinesLive,
} from '../lib/wooCollection.js';
import { createMockWoo } from '../lib/woocommerce.mock.js';
import { dryRunLiveConfirmText } from '../src/utils/collectionWebsite.js';

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const ON = { FEATURE_WOO_STOCK_SYNC: 'true', WOO_STOCK_SYNC_DRY_RUN: 'false', WOO_BASE_URL: 'https://staging.example.com' };
const DRY = { FEATURE_WOO_STOCK_SYNC: 'true', WOO_BASE_URL: 'https://staging.example.com' };
const now = new Date('2026-12-09T03:00:00Z');

const ITEMS = [
  { collection_items_id: 1, product_sku: 'TEC-TR600', quantity: 2, name: 'Technogym Run 600' },
  { collection_items_id: 2, product_sku: 'LFT-BN1', quantity: 1, name: 'Life Fitness Bench' },
  { collection_items_id: 6, product_sku: 'NEW-SKU1', quantity: 3, name: 'Brand-new rower' },
];

// --- stateful fake database (same shape as woo-collection-smoke) --------------------------
function fakeDb({ hasCollection = true, failPromote = false } = {}) {
  const st = { outbox: [], items: ITEMS.map((x) => ({ ...x })), coll: { id: 30, name: 'Fernwood Box Hill', status: 'Completed', inventory_applied_at: null }, syncLog: [], nextId: 1, tx: [], locked: [] };
  const res = (rows) => ({ rows, rowCount: rows.length });
  const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
  const client = {
    st,
    async query(sql, params = []) {
      const t = String(sql).replace(/\s+/g, ' ').trim();
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(t)) { st.tx.push(t); return res([]); }
      if (/attname = 'collection_id'/i.test(t)) return res([{ has: hasCollection }]);
      if (/attname = 'kind'/i.test(t)) return res([{ has: true }]);
      if (/attname = 'claimed_at'/i.test(t)) return res([{ has: false }]);
      if (/g25e2:collection/.test(t)) { if (/FOR UPDATE/i.test(t)) st.locked.push(params[0]); return res(params[0] === 30 ? [{ ...st.coll }] : []); }
      if (/g25e2:items/.test(t)) return res(st.items.map((x) => ({ ...x })));
      if (/g25e2:sent-by-sku/.test(t)) {
        const m = new Map();
        for (const o of st.outbox) if (o.collection_id === params[0] && o.status !== 'cancelled') m.set(o.sku, (m.get(o.sku) || 0) + Number(o.qty));
        return res([...m].map(([sku, qty]) => ({ sku, qty })));
      }
      if (/g25e2:rows/.test(t)) return res(st.outbox.filter((o) => o.collection_id === params[0]).map((o) => ({ ...o })));
      if (/g25e2:insert/.test(t)) {
        st.outbox.push({ id: st.nextId++, workorder_id: null, collection_id: params[0], sku: params[1], qty: params[2], kind: 'increase', status: 'pending', attempts: 0, result: json(params[3]), last_error: null, created_at: new Date(0) });
        return res([]);
      }
      if (/p22:promote/.test(t)) {
        if (!/status = 'dry_run'/.test(t)) throw new Error('promote must only take dry_run rows');
        if (!/\? 'live_from_dry_run'/.test(t)) throw new Error('promote must skip rows already sent live once');
        if (failPromote) throw new Error('db blip');
        const hit = st.outbox.filter((o) => o.collection_id === params[0] && o.status === 'dry_run' && !json(o.result)?.live_from_dry_run);
        for (const o of hit) { o.status = 'pending'; o.result = { ...(json(o.result) || {}), live_from_dry_run: { by: params[1], at: 'now' } }; }
        return res(hit.map((o) => ({ id: o.id, sku: o.sku, qty: o.qty })));
      }
      if (/g25e2:open/.test(t)) return res(st.outbox.filter((o) => o.collection_id === params[0] && ['pending', 'failed'].includes(o.status)).map((o) => ({ ...o, name: st.items.find((i) => i.product_sku === o.sku)?.name ?? null })));
      if (/g25e2:claim/.test(t)) {
        const o = st.outbox.find((x) => x.id === params[0] && ['pending', 'failed'].includes(x.status));
        if (!o) return res([]);
        o.status = 'sending';
        return res([{ id: o.id }]);
      }
      if (/g25e2:mark/.test(t)) {
        const o = st.outbox.find((x) => x.id === params[0]);
        o.status = params[1]; o.result = json(params[2]); o.last_error = params[3]; o.attempts += 1;
        return res([]);
      }
      if (/^INSERT INTO integration_sync_log/i.test(t)) { st.syncLog.push(params); return res([]); }
      if (/^INSERT INTO workorder_logs/i.test(t)) throw new Error('collections never write workorder logs');
      return res([]);
    },
  };
  return client;
}
const site = () => createMockWoo([
  { id: 101, sku: 'TEC-TR600', stock_quantity: 0, manage_stock: true, meta: { sold: '1' }, price: '1795', name: 'Run 600' },
  { id: 102, sku: 'LFT-BN1', stock_quantity: 2, manage_stock: true, meta: { sold: '0' } },
]);

// A collection sent during the dry-run week: every row is dry_run, nothing reached the website.
async function sentDuringDryRun() {
  const db = fakeDb();
  const woo = site();
  await applyCollectionToWebsite(db, 30, { all: true, actorId: 'GS', env: DRY, woo, now });
  return { db, woo };
}

console.log('the default stays: dry-run sends count as sent');
{
  const { db, woo } = await sentDuringDryRun();
  check('setup: three dry_run rows, nothing written', db.st.outbox.length === 3 && db.st.outbox.every((o) => o.status === 'dry_run') && woo.writes === 0);
  const again = await applyCollectionToWebsite(db, 30, { all: true, actorId: 'GS', env: ON, woo, now });
  check('after go-live, Apply Stock to Website still treats them as sent (nothing queued)', again.queued === 0 && woo.writes === 0);
  const view = await getCollectionWebsite(db, 30, { env: ON });
  check('GET counts the dry-run lines (rows + units) for the button', view.dryRunLines?.rows === 3 && view.dryRunLines?.units === 6, JSON.stringify(view.dryRunLines));
  const dryView = await getCollectionWebsite(db, 30, { env: DRY });
  check('…also while still in dry run (button shown disabled)', dryView.dryRunLines?.rows === 3);
  const none = await getCollectionWebsite(fakeDb(), 30, { env: ON });
  check('no dry-run lines → 0', none.dryRunLines?.rows === 0 && none.dryRunLines?.units === 0);
}

console.log('Send dry-run lines live');
{
  const { db, woo } = await sentDuringDryRun();
  const r = await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: ON, woo, now });
  check('ok, three lines taken, inside a transaction with the collection locked', r.ok === true && r.lines === 3 && r.units === 6 && db.st.tx[db.st.tx.length - 2] === 'BEGIN' && db.st.tx.at(-1) === 'COMMIT' && db.st.locked.includes(30), JSON.stringify({ r, tx: db.st.tx }));
  const w101 = woo.products.get(101);
  check('Sold product back on sale with the back-in-stock treatment (0 → 2)', w101.stock_quantity === 2 && w101.meta.sold === '0' && w101.meta.add_to_cart_button === '1');
  check('price and title untouched', w101.price === '1795' && w101.name === 'Run 600');
  check('in-stock product: quantity only (2 → 3)', woo.products.get(102).stock_quantity === 3);
  const draft = [...woo.products.values()].find((p) => p.sku === 'NEW-SKU1');
  check('SKU not on the website → draft created with stock 3', draft && draft.status === 'draft' && draft.stock_quantity === 3);
  check('rows are now sent, and remember who sent them live', db.st.outbox.every((o) => o.status === 'sent' && o.result?.live_from_dry_run?.by === 'GS' && o.result?.by === 'GS'), JSON.stringify(db.st.outbox.map((o) => [o.status, o.result])));
  check('no new outbox rows (the dry-run rows themselves are sent)', db.st.outbox.length === 3);
  check('summary counts', r.summary.sent === 2 && r.summary.drafts === 1, JSON.stringify(r.summary));
  const writes = woo.writes;
  const again = await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: ON, woo, now });
  check('pressing it again sends nothing (never twice)', again.ok === true && again.lines === 0 && woo.writes === writes && woo.products.get(102).stock_quantity === 3);
  const apply = await applyCollectionToWebsite(db, 30, { all: true, actorId: 'GS', env: ON, woo, now });
  check('…and Apply Stock to Website queues nothing for those lines', apply.queued === 0 && woo.products.get(102).stock_quantity === 3);
  const view = await getCollectionWebsite(db, 30, { env: ON });
  check('GET shows no dry-run lines left', view.dryRunLines.rows === 0);
}
{
  // Only this collection's dry_run rows: other statuses and other collections are never touched.
  const { db, woo } = await sentDuringDryRun();
  db.st.outbox.push({ id: 90, workorder_id: null, collection_id: 31, sku: 'LFT-BN1', qty: 5, kind: 'increase', status: 'dry_run', attempts: 1, result: { by: 'GS' }, last_error: null });
  db.st.outbox.push({ id: 91, workorder_id: null, collection_id: 30, sku: 'TEC-TR600', qty: 1, kind: 'increase', status: 'needs_human', attempts: 1, result: { by: 'GS' }, last_error: 'check' });
  await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: ON, woo, now });
  check('another collection\'s dry-run row untouched', db.st.outbox.find((o) => o.id === 90).status === 'dry_run');
  check('a needs-you row untouched', db.st.outbox.find((o) => o.id === 91).status === 'needs_human');
}
{
  const { db, woo } = await sentDuringDryRun();
  const r = await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: ON, woo: createMockWoo([], { failLookups: true }), now });
  check('website down → rows failed (normal retry path), nothing back in dry run', r.ok === true && db.st.outbox.every((o) => o.status === 'failed') && r.summary.failed === 3);
  check('…and they keep the "sent live by" record', db.st.outbox.every((o) => o.result?.live_from_dry_run?.by === 'GS'));
  const writes = woo.writes;
  const again = await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: ON, woo, now });
  check('the one-off button does not pick failed rows up again (Apply / daily retry does)', again.lines === 0 && woo.writes === writes);
  const w = site();
  await applyCollectionToWebsite(db, 30, { all: true, actorId: 'GS', env: ON, woo: w, now });
  check('Apply Stock to Website retries them once', db.st.outbox.every((o) => o.status === 'sent') && w.products.get(102).stock_quantity === 3);
}

console.log('review fixes (9 Dec 2026)');
{
  // #4: a row sent live once that went back to dry_run (switch turned on again) is never taken again.
  const { db, woo } = await sentDuringDryRun();
  db.st.outbox[0].result = { by: 'GS', live_from_dry_run: { by: 'GS', at: 'earlier' } };
  const view = await getCollectionWebsite(db, 30, { env: ON });
  check('#4 a line already sent live once is not offered again', view.dryRunLines.rows === 2, JSON.stringify(view.dryRunLines));
  const r = await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: ON, woo, now });
  check('#4 …and not taken again by the button', r.lines === 2 && db.st.outbox[0].status === 'dry_run');
  // #5: the SKUs are listed so the superadmin can check them first.
  const v2 = await getCollectionWebsite((await sentDuringDryRun()).db, 30, { env: ON });
  check('#5 GET lists the dry-run SKUs', JSON.stringify(v2.dryRunLines.skus) === JSON.stringify(['TEC-TR600', 'LFT-BN1', 'NEW-SKU1']), JSON.stringify(v2.dryRunLines));
  check('#5 confirm names the SKUs', /SKUs: TEC-TR600, LFT-BN1/.test(dryRunLiveConfirmText({ lines: 2, units: 3, skus: ['TEC-TR600', 'LFT-BN1'] })));
}
{
  // #2: a database error while taking the lines rolls back and is rethrown (the handler answers 500).
  const db = fakeDb({ failPromote: true });
  const woo = site();
  db.st.outbox.push({ id: 50, workorder_id: null, collection_id: 30, sku: 'LFT-BN1', qty: 1, kind: 'increase', status: 'dry_run', attempts: 1, result: { by: 'GS' }, last_error: null });
  let threw = null;
  try { await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: ON, woo, now }); } catch (e) { threw = e; }
  check('#2 db error → rolled back and rethrown, nothing sent', threw && /db blip/.test(threw.message) && db.st.tx.at(-1) === 'ROLLBACK' && woo.writes === 0 && db.st.outbox[0].status === 'dry_run');
}

console.log('refusals');
{
  const { db, woo } = await sentDuringDryRun();
  let r = await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: DRY, woo, now });
  check('still in dry run → refused (409), rows stay dry_run', r.ok === false && r.status === 409 && /dry run/i.test(r.error) && db.st.outbox.every((o) => o.status === 'dry_run'));
  r = await sendDryRunLinesLive(db, 30, { actorId: 'GS', env: {}, woo, now });
  check('sync switched off → refused (409)', r.ok === false && r.status === 409 && db.st.outbox.every((o) => o.status === 'dry_run'));
  r = await sendDryRunLinesLive(fakeDb({ hasCollection: false }), 30, { actorId: 'GS', env: ON, woo, now });
  check('before migration 0017 → refused (409)', r.ok === false && r.status === 409);
  r = await sendDryRunLinesLive(db, 999, { actorId: 'GS', env: ON, woo, now });
  check('unknown collection → 404', r.ok === false && r.status === 404 && db.st.tx.at(-1) === 'ROLLBACK');
  check('nothing written to the website by any refusal', woo.writes === 0);
}

console.log('confirm wording');
{
  const t = dryRunLiveConfirmText({ lines: 3, units: 6 });
  check('names the line + unit count', /3 lines/.test(t) && /6 units/.test(t), t);
  check('warns that anything already done by hand would be added twice', /by hand/i.test(t) && /twice/i.test(t), t);
  check('says it is one-off', /once|one-off/i.test(t), t);
  check('singular wording', /1 line \(1 unit\)/.test(dryRunLiveConfirmText({ lines: 1, units: 1 })));
}

console.log('API — /api/collections?resource=website-dryrun-live (superadmin only)');
{
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'p22-smoke-secret';
  const jwt = (await import('jsonwebtoken')).default;
  const { default: collections } = await import('../lib/handlers/collections.js');
  const tok = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;
  const ACCESS = { GS: 'superadmin', GM: 'staff', SF: 'staff', TE: 'technician' };
  const call = async (method, resource, { auth, body, idHeader, failUsers = false, failLive = false } = {}) => {
    const calls = { live: [], get: [] };
    const res = { statusCode: 200, payload: null, headers: {} };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (p) => { res.payload = p; return res; };
    res.end = () => res;
    res.setHeader = (k, v) => { res.headers[k] = v; };
    const db = {
      async query(sql, params = []) {
        if (/FROM users WHERE id = \$1/i.test(sql) && failUsers) throw new Error('users blip');
        if (/FROM users WHERE id = \$1/i.test(sql)) return { rows: ACCESS[params[0]] ? [{ id: params[0], access: ACCESS[params[0]] }] : [], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
    const headers = { ...(auth ? { authorization: auth } : {}), ...(idHeader ? { 'x-user-id': idHeader } : {}) };
    await collections({ method, query: { resource, id: '30' }, body, headers }, res, [], {
      getClient: async () => db, env: ON,
      getCollectionWebsite: async (c, id, o) => { calls.get.push({ id, o }); return { found: true, available: true, items: [], dryRunLines: { rows: 2, units: 3 } }; },
      sendDryRunLinesLive: async (c, id, o) => { calls.live.push({ id, o }); if (failLive) throw new Error('db blip'); return { ok: true, lines: 2, units: 3, summary: {} }; },
    });
    return { code: res.statusCode, body: res.payload, calls };
  };
  let r = await call('POST', 'website-dryrun-live', { body: { confirm: true } });
  check('no login → 401', r.code === 401 && r.calls.live.length === 0);
  r = await call('POST', 'website-dryrun-live', { auth: tok('GM', ['staff']), body: { confirm: true } });
  check('GM (marketing lead) → 403: superadmin only', r.code === 403 && r.calls.live.length === 0);
  r = await call('POST', 'website-dryrun-live', { auth: tok('TE', ['technician']), body: { confirm: true } });
  check('technician → 403', r.code === 403 && r.calls.live.length === 0);
  r = await call('POST', 'website-dryrun-live', { auth: tok('SF', ['staff']), idHeader: 'GS', body: { confirm: true } });
  check('a claimed GS header without the GS login → 403', r.code === 403 && r.calls.live.length === 0);
  r = await call('POST', 'website-dryrun-live', { auth: tok('SF', ['superadmin']), body: { confirm: true } });
  check('a token claiming superadmin for a staff user → 403 (role read from the database)', r.code === 403 && r.calls.live.length === 0);
  r = await call('POST', 'website-dryrun-live', { auth: tok('GS', ['superadmin']), body: {} });
  check('superadmin without { confirm: true } → 400, nothing sent', r.code === 400 && r.calls.live.length === 0);
  r = await call('GET', 'website-dryrun-live', { auth: tok('GS', ['superadmin']) });
  check('GET → 405', r.code === 405 && r.calls.live.length === 0);
  r = await call('POST', 'website-dryrun-live', { auth: tok('GS', ['superadmin']), body: { confirm: true } });
  check('superadmin with confirm → sent, as the signed login', r.code === 200 && r.calls.live.length === 1 && r.calls.live[0].id === 30 && r.calls.live[0].o.actorId === 'GS');
  r = await call('GET', 'website', { auth: tok('GS', ['superadmin']) });
  check('GET website tells a superadmin they may use the button', r.code === 200 && r.body.canSendDryRunLive === true);
  r = await call('GET', 'website', { auth: tok('GM', ['staff']) });
  check('…and the marketing lead that they may not', r.code === 200 && r.body.canSendDryRunLive === false);
  r = await call('GET', 'website', { auth: tok('GS', ['superadmin']), failUsers: true });
  check('review #1: a failed role lookup still loads the panel (button hidden)', r.code === 200 && r.body.canSendDryRunLive === false && r.calls.get.length === 1);
  r = await call('POST', 'website-dryrun-live', { auth: tok('ZZ', ['superadmin']), body: { confirm: true } });
  check('review #3: signed in but no users row → 403, never a sign-out 401', r.code === 403 && r.calls.live.length === 0);
  r = await call('POST', 'website-dryrun-live', { auth: tok('GS', ['superadmin']), body: { confirm: true }, failLive: true });
  check('review #2: an error while sending → 500', r.code === 500);
}

console.log(`\nwoo-collection-dryrun-live smoke: ${passed} checks passed`);
