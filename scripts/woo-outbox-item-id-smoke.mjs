// scripts/woo-outbox-item-id-smoke.mjs — offline smoke for P20 (owner approved 8 Dec 2026):
// woo_stock_outbox.workorder_items_id (migration 0019, Neon dev only).
//
// Outbox rows were matched to workorder lines by SKU only, so two lines of the same SKU on one
// workorder could be mis-paired in rare cancel / reopen orders and leave the website one out.
// Now every row carries its line when known (sale, add-back, retake), matching prefers the line,
// and rows written before 0019 (no line) still match by SKU. Without the column (prod before
// 0019) nothing changes (42703-safe).
//
//   node scripts/woo-outbox-item-id-smoke.mjs

import { readFileSync } from 'node:fs';
import { queueWooStock, outboxHasItemId, syncWorkorderWebsiteStock } from '../lib/wooStock.js';
import { createMockWoo } from '../lib/woocommerce.mock.js';
import { queueWebsiteAddBack, retakeWebsiteStock } from '../lib/wooRestock.js';

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const ON = { FEATURE_WOO_STOCK_SYNC: 'true', WOO_STOCK_SYNC_DRY_RUN: 'false' };

// A fake that applies the candidate SQL's rules, including the line preference when asked.
function fakeDb({ hasItemId = true } = {}) {
  const st = { outbox: [], logs: [], nextId: 1, sql: [] };
  const add = (r) => { const row = { id: st.nextId++, workorder_id: 7, kind: 'decrease', reverses_id: null, status: 'pending', result: null, last_error: null, workorder_items_id: null, ...r }; st.outbox.push(row); return row; };
  const res = (rows) => ({ rows, rowCount: rows.length });
  const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
  const reversed = (id) => st.outbox.some((x) => x.reverses_id === id && x.status !== 'cancelled');
  const byItem = (t, x, item) => (/workorder_items_id/.test(t) && item != null ? (x.workorder_items_id == null || x.workorder_items_id === item) : true);
  const prefItem = (t, item) => (x) => (/workorder_items_id/.test(t) && item != null && x.workorder_items_id === item ? 1 : 0);
  return {
    st, add,
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/to_regclass\('public\.woo_stock_outbox'\)/i.test(t)) return res([{ t: 'woo_stock_outbox' }]);
      if (/attname = 'kind'/i.test(t)) return res([{ has: true }]);
      if (/attname = 'workorder_items_id'/i.test(t)) return res([{ has: hasItemId }]);
      if (/^INSERT INTO woo_stock_outbox \(workorder_id, sku, qty, workorder_items_id\)/i.test(t)) {
        if (!hasItemId) { const e = new Error('column "workorder_items_id" does not exist'); e.code = '42703'; throw e; }
        add({ workorder_id: params[0], sku: params[1], qty: params[2], workorder_items_id: params[3] });
        return res([]);
      }
      if (/^INSERT INTO woo_stock_outbox \(workorder_id, sku, qty\) VALUES/i.test(t)) { add({ workorder_id: params[0], sku: params[1], qty: params[2] }); return res([]); }
      if (/g25e:decrease-candidate/.test(t)) {
        const [wo, sku, qty, item] = params;
        const pref = prefItem(t, item);
        const rows = st.outbox.filter((x) => x.workorder_id === wo && x.sku === sku && x.kind === 'decrease' && !reversed(x.id) && byItem(t, x, item))
          .sort((a, b) => pref(b) - pref(a) || (a.status === 'cancelled') - (b.status === 'cancelled') || (Number(b.qty) === Number(qty)) - (Number(a.qty) === Number(qty)) || b.id - a.id);
        return res(rows.slice(0, 1).map((x) => ({ ...x })));
      }
      if (/g25e:increase-candidate/.test(t)) {
        const [wo, sku, qty, item] = params;
        const pref = prefItem(t, item);
        const rows = st.outbox.filter((x) => x.workorder_id === wo && x.sku === sku && x.kind === 'increase' && x.status !== 'cancelled' && !reversed(x.id) && byItem(t, x, item))
          .sort((a, b) => pref(b) - pref(a) || (Number(b.qty) === Number(qty)) - (Number(a.qty) === Number(qty)) || b.id - a.id);
        return res(rows.slice(0, 1).map((x) => ({ ...x })));
      }
      if (/g25e:any-row/.test(t)) {
        const [wo, sku, item] = params;
        const rows = st.outbox.filter((x) => x.workorder_id === wo && x.sku === sku && x.kind === 'decrease' && byItem(t, x, item));
        return res(rows.slice(0, 1).map((x) => ({ id: x.id })));
      }
      if (/g25e:reopen-sale/.test(t)) {
        const [wo, sku, item] = params;
        const pref = prefItem(t, item);
        const r = st.outbox.filter((x) => x.workorder_id === wo && x.sku === sku && x.kind === 'decrease' && x.status === 'cancelled' && byItem(t, x, item))
          .sort((a, b) => pref(b) - pref(a) || b.id - a.id)[0];
        if (!r) return res([]);
        r.status = 'pending'; r.last_error = null;
        return res([{ id: r.id }]);
      }
      if (/g25e:close-row/.test(t)) {
        const r = st.outbox.find((x) => x.id === params[0] && ['pending', 'failed', ...(/needs_human/.test(t) ? ['needs_human'] : [])].includes(x.status));
        if (!r) return res([]);
        r.status = 'cancelled'; r.last_error = params[1];
        return { rows: [], rowCount: 1 };
      }
      if (/g25e:insert/.test(t)) {
        const [wo, sku, qty, kind, reverses, status, result, err, item] = params;
        if (/workorder_items_id/.test(t) && !hasItemId) { const e = new Error('column "workorder_items_id" does not exist'); e.code = '42703'; throw e; }
        add({ workorder_id: wo, sku, qty, kind, reverses_id: reverses, status, result: json(result), last_error: err, workorder_items_id: /workorder_items_id/.test(t) ? (item ?? null) : null });
        return { rows: [], rowCount: 1 };
      }
      if (/^INSERT INTO workorder_logs/i.test(t)) { st.logs.push(params[3]); return res([]); }
      return res([]);
    },
  };
}
const line = (id, qty = 1) => ({ workorder_items_id: id, product_id: 'TEC-TR600', quantity: qty, is_custom: false });
const incs = (db) => db.st.outbox.filter((x) => x.kind === 'increase');

console.log('sales record their line');
{
  const db = fakeDb();
  await queueWooStock(db, { workorderId: 7, items: [line(11), line(12)] }, { env: ON });
  check('each sale row carries its workorder line', db.st.outbox.map((x) => x.workorder_items_id).join() === '11,12');
  const pre = fakeDb({ hasItemId: false });
  await queueWooStock(pre, { workorderId: 7, items: [line(11)] }, { env: ON });
  check('before migration 0019 → the old insert, no 42703', pre.st.outbox.length === 1 && pre.st.outbox[0].workorder_items_id === null);
  const noId = fakeDb();
  await queueWooStock(noId, { workorderId: 7, items: [{ product_id: 'TEC-TR600', quantity: 1, is_custom: false }] }, { env: ON });
  check('a line without an id yet → NULL (SKU matching later)', noId.st.outbox[0].workorder_items_id === null);
  check('outboxHasItemId reads the column', (await outboxHasItemId(db)) === true && (await outboxHasItemId(pre)) === false);
}

console.log('the mis-pairing P20 fixes: two lines of the same SKU');
{
  // Line 11's sale reached the website; line 12's sale is still waiting.
  const db = fakeDb();
  db.add({ sku: 'TEC-TR600', qty: 1, status: 'sent', result: { action: 'decrease', before: 3, after: 2 }, workorder_items_id: 11 });
  db.add({ sku: 'TEC-TR600', qty: 1, status: 'pending', workorder_items_id: 12 });
  await queueWebsiteAddBack(db, { workorderId: 7, items: [line(11)], salesperson: 'JS', ecommerce: true }, { env: ON });
  check('cancelling line 11 gives back ITS sale (sent) — not line 12\'s waiting one', incs(db).length === 1 && incs(db)[0].reverses_id === 1 && db.st.outbox[1].status === 'pending', JSON.stringify(db.st.outbox));
  check('…and the add-back carries line 11', incs(db)[0].workorder_items_id === 11);
  // The add-back reached the website; then line 11 is reopened → taken again once, with its line.
  incs(db)[0].status = 'sent';
  await retakeWebsiteStock(db, { workorderId: 7, items: [line(11)] }, { env: ON });
  const retake = db.st.outbox.find((x) => x.kind === 'decrease' && x.reverses_id === incs(db)[0].id);
  check('reopen takes line 11\'s add-back again, carrying line 11', retake && retake.workorder_items_id === 11);
}
{
  // Same set-up WITHOUT line ids (rows from before 0019): the old SKU rule picks the newest.
  const db = fakeDb({ hasItemId: false });
  db.add({ sku: 'TEC-TR600', qty: 1, status: 'sent', result: { action: 'decrease', before: 3, after: 2 } });
  db.add({ sku: 'TEC-TR600', qty: 1, status: 'pending' });
  await queueWebsiteAddBack(db, { workorderId: 7, items: [line(11)], salesperson: 'JS', ecommerce: true }, { env: ON });
  check('before 0019 behaviour is unchanged (SKU only — the known mis-pair)', incs(db).length === 0 && db.st.outbox[1].status === 'cancelled');
}
{
  // Old rows (no line) mixed with a new line: still matched by SKU as a fallback.
  const db = fakeDb();
  db.add({ sku: 'TEC-TR600', qty: 1, status: 'sent', result: { action: 'decrease', before: 3, after: 2 } }); // pre-0019 row
  await queueWebsiteAddBack(db, { workorderId: 7, items: [line(11)], salesperson: 'JS', ecommerce: true }, { env: ON });
  check('a pre-0019 sale (no line) still matches by SKU', incs(db).length === 1 && incs(db)[0].reverses_id === 1);
}
{
  // A row belonging to ANOTHER line is never taken for this line.
  const db = fakeDb();
  db.add({ sku: 'TEC-TR600', qty: 1, status: 'sent', result: { action: 'decrease', before: 3, after: 2 }, workorder_items_id: 12 });
  await queueWebsiteAddBack(db, { workorderId: 7, items: [line(11)], salesperson: 'JS', ecommerce: true }, { env: ON });
  check('another line\'s sale is never taken (line 11 has no sale row → the no-row rule applies)', !incs(db).some((x) => x.reverses_id === 1));
  check('review #3: …and the no-row rule really runs (E-Commerce ticked → an add-back for line 11, not a silent skip)', incs(db).length === 1 && incs(db)[0].reverses_id == null && incs(db)[0].workorder_items_id === 11, JSON.stringify(db.st.outbox));
}
{
  // review #1: line A (qty 1) and line B (qty 2), both sales closed by the cancel; restore A only.
  const db = fakeDb();
  db.add({ sku: 'TEC-TR600', qty: 1, status: 'cancelled', workorder_items_id: 11 });
  db.add({ sku: 'TEC-TR600', qty: 2, status: 'cancelled', workorder_items_id: 12 });
  const n = await retakeWebsiteStock(db, { workorderId: 7, items: [line(11)] }, { env: ON, reopenClosedSale: true });
  check('review #1: restoring line A reopens A\'s closed sale, not B\'s newer one', n === 1 && db.st.outbox[0].status === 'pending' && db.st.outbox[1].status === 'cancelled', JSON.stringify(db.st.outbox));
  const pre = fakeDb();
  pre.add({ sku: 'TEC-TR600', qty: 1, status: 'cancelled' }); // written before 0019
  check('review #1: a closed sale without a line still reopens by SKU', (await retakeWebsiteStock(pre, { workorderId: 7, items: [line(11)] }, { env: ON, reopenClosedSale: true })) === 1);
}

console.log('review #2: the sync checks the sale\'s own line before sending');
{
  // Line 11 was removed (Canceled); line 12 of the same SKU is still live. A pending sale for
  // line 11 must be closed, not sent — the SKU check alone would have let it through.
  const st = { outbox: [{ id: 1, workorder_id: 7, sku: 'TEC-TR600', qty: 1, attempts: 0, kind: 'decrease', reverses_id: null, result: null, status: 'pending', workorder_items_id: 11 }], logs: [] };
  const lines = [{ workorder_items_id: 11, product_id: 'TEC-TR600', status: 'Canceled' }, { workorder_items_id: 12, product_id: 'TEC-TR600', status: 'Completed' }];
  const res = (rows) => ({ rows, rowCount: rows.length });
  const db = {
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      if (/to_regclass\('public\.woo_stock_outbox'\)/i.test(t)) return res([{ t: 'woo_stock_outbox' }]);
      if (/attname = 'kind'/i.test(t)) return res([{ has: true }]);
      if (/attname = 'workorder_items_id'/i.test(t)) return res([{ has: true }]);
      if (/attname = 'claimed_at'/i.test(t)) return res([{ has: false }]);
      if (/^SELECT salesperson, status::text AS status FROM workorder/i.test(t)) return res([{ salesperson: 'JS', status: 'Work Ordered' }]);
      if (/^SELECT id, sku, qty, attempts, kind, reverses_id, result, workorder_items_id/i.test(t)) return res(st.outbox.filter((x) => ['pending', 'failed'].includes(x.status)).map((x) => ({ ...x })));
      if (/^SELECT 1 FROM workorder_items WHERE workorder_items_id = \$1 AND workorder_id = \$2/i.test(t)) return res(lines.filter((l) => l.workorder_items_id === params[0] && l.status !== 'Canceled').map(() => ({ x: 1 })));
      if (/^SELECT 1 FROM workorder_items WHERE workorder_id = \$1 AND product_id = \$2/i.test(t)) return res(lines.filter((l) => l.product_id === params[1] && l.status !== 'Canceled').map(() => ({ x: 1 })));
      if (/^UPDATE woo_stock_outbox SET status = 'cancelled'/i.test(t)) { const r = st.outbox.find((x) => x.id === params[0]); r.status = 'cancelled'; r.last_error = params[1]; return res([{}]); }
      if (/^UPDATE woo_stock_outbox SET status = 'sending'/i.test(t)) { const r = st.outbox.find((x) => x.id === params[0]); r.status = 'sending'; return res([{ id: r.id }]); }
      if (/^UPDATE woo_stock_outbox SET status = \$2::text/i.test(t)) { const r = st.outbox.find((x) => x.id === params[0]); r.status = params[1]; return res([]); }
      if (/^INSERT INTO workorder_logs/i.test(t)) { st.logs.push(params[3]); return res([]); }
      return res([]);
    },
  };
  const woo = createMockWoo([{ id: 101, sku: 'TEC-TR600', stock_quantity: 3, manage_stock: true, meta: { sold: '0' } }]);
  await syncWorkorderWebsiteStock(db, 7, { woo, env: ON, now: new Date('2026-12-09T03:00:00Z') });
  check('review #2: the removed line\'s sale is closed, not sent (website untouched)', st.outbox[0].status === 'cancelled' && woo.writes === 0 && woo.products.get(101).stock_quantity === 3, JSON.stringify(st.outbox));
}

console.log('callers pass the line id');
{
  const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const cancel = src('lib/workorderCancel.js');
  check('whole-workorder cancel hands back the line ids', /cancelledItems = live\.map\(\(r\) => \(\{ workorder_items_id: r\.workorder_items_id/.test(cancel));
  check('reopen hands back the line ids', /restoredItems = back\.map\(\(r\) => \(\{ workorder_items_id: r\.workorder_items_id/.test(cancel));
  const wo = src('lib/handlers/workorder.js');
  check('item cancel / restore / delete_item_ids push the line id', (wo.match(/cancelledItems\.push\(\{ workorder_items_id:/g) || []).length === 2 && (wo.match(/restoredItems\.push\(\{ workorder_items_id:/g) || []).length === 1);
  check('create + add items queue the sale AFTER the line insert, with its id', (wo.match(/queueWooStock\(client, \{ workorderId(: id)?, items: \[\{ \.\.\.item, workorder_items_id:/g) || []).length === 2
    && !/queueWooStock\(client, \{ workorderId(: id)?, items: \[item\] \}/.test(wo));
}

console.log('migration 0019 (Neon dev only, additive + reversible)');
{
  const up = readFileSync(new URL('../db/migrations/0019_woo_outbox_item_id.sql', import.meta.url), 'utf8');
  const down = readFileSync(new URL('../db/migrations/0019_woo_outbox_item_id_down.sql', import.meta.url), 'utf8');
  check('adds a nullable workorder_items_id idempotently', /ADD COLUMN IF NOT EXISTS workorder_items_id INTEGER NULL/i.test(up));
  check('no foreign key (a deleted line must not block anything; rows outlive lines)', !/REFERENCES/i.test(up));
  check('partial index on it', /CREATE INDEX IF NOT EXISTS idx_woo_stock_outbox_item/i.test(up) && /WHERE workorder_items_id IS NOT NULL/i.test(up));
  check('down drops index then column', /DROP INDEX IF EXISTS idx_woo_stock_outbox_item/i.test(down) && /DROP COLUMN IF EXISTS workorder_items_id/i.test(down));
}

console.log(`\nwoo-outbox-item-id smoke: ${passed} checks passed`);
