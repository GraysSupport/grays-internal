// scripts/ops-delete-website-stock-smoke.mjs — offline smoke for P23 (owner approved 8 Dec 2026):
// deleting a workorder must never leave the website short.
//
// Found while building it (9 Dec 2026, Neon dev): workorder_logs → workorder is ON DELETE RESTRICT
// and every workorder has a log line, so a hard DELETE has always failed with a database error
// (500) and never removed anything. Queueing the add-back inside the delete (the row's first
// idea) could not work either: the add-back writes log lines, the after-commit sync skips a
// workorder that no longer exists, and the daily job closes its waiting rows.
//
// So the DELETE now (1) refuses with 409 "cancel it first" when the workorder's sale reached the
// website (a decrease sent / dry run / sending / needing a person) or its E-Commerce flag is
// ticked — Cancel gives the stock back through the tested G25e1 add-back; and (2) turns the
// history foreign-key error into a clear 409 instead of a 500. Nothing is written in either case.
//
//   node scripts/ops-delete-website-stock-smoke.mjs

import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p23-smoke-secret';
const { default: handler } = await import('../lib/handlers/workorder.js');
const { websiteStockOwedOnDelete } = await import('../lib/wooRestock.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const token = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

function makeDb({ status = 'Work Ordered', ecommerce = false, salesperson = 'BR', items, outbox = [], hasOutbox = true, hasKind = true, logs = 0, itemLinks = false, missing = false } = {}) {
  const st = {
    wo: missing ? null : { workorder_id: 41, status, ecommerce, salesperson },
    items: items || [
      { workorder_items_id: 1, product_id: 'TREAD', quantity: 1, is_custom: false, status: 'In Workshop' },
      { workorder_items_id: 2, product_id: 'CUSTOM', quantity: 1, is_custom: true, status: 'Not in Workshop' },
    ],
    outbox, logs, stock: { TREAD: 5 }, deleted: false, tx: [], sql: [],
  };
  const res = (rows) => ({ rows, rowCount: rows.length });
  return {
    st,
    released: false,
    release() { this.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(t)) { st.tx.push(t.toUpperCase()); return res([]); }
      if (/FROM users/i.test(t)) return res([{ id: 'GS', access: 'superadmin' }]);
      if (/p23:wo/.test(t)) return res(st.wo ? [{ ...st.wo }] : []);
      if (/p23:items/.test(t)) { if (!/quantity > 0/.test(t)) throw new Error('items must have a quantity'); return res([{ n: st.items.filter((i) => !i.is_custom && i.status !== 'Canceled' && i.product_id && Number(i.quantity) > 0).length }]); }
      if (/to_regclass\('public\.woo_stock_outbox'\)/i.test(t)) return res([{ t: hasOutbox ? 'woo_stock_outbox' : null }]);
      if (/attname = 'kind'/i.test(t)) return res([{ has: hasKind }]);
      if (/p23:reached/.test(t)) {
        if (!hasOutbox) { const e = new Error('relation "woo_stock_outbox" does not exist'); e.code = '42P01'; throw e; }
        if (!hasKind && /kind/.test(t)) { const e = new Error('column "kind" does not exist'); e.code = '42703'; throw e; }
        if (!/'sent'/.test(t) || !/'dry_run'/.test(t) || !/'sending'/.test(t) || !/'needs_human'/.test(t)) throw new Error('reached = sent, dry_run, sending, needs_human');
        const webSale = (o) => o.status !== 'cancelled' && ['none', 'soldout_only'].includes(o.result?.action);
        const reversed = (o) => st.outbox.some((i) => i.reverses_id === o.id && i.status !== 'cancelled');
        if (hasKind && (!/reverses_id = o\.id/.test(t) || !/soldout_only/.test(t))) throw new Error('reached must skip given-back sales and count website-order sales');
        const rows = st.outbox.filter((o) => o.workorder_id === params[0] && (!hasKind || (o.kind || 'decrease') === 'decrease')
          && (['sent', 'dry_run', 'sending', 'needs_human'].includes(o.status) || (hasKind && webSale(o))) && (!hasKind || !reversed(o)));
        return res([{ n: rows.length }]);
      }
      if (/^SELECT product_id, quantity FROM workorder_items/i.test(t)) return res(st.items.filter((i) => i.status !== 'Canceled').map((i) => ({ product_id: i.product_id, quantity: i.quantity })));
      if (/^UPDATE product SET stock = \$1 WHERE sku = \$2/i.test(t)) { st.stock[params[1]] = Number(params[0]); return res([]); }
      if (/SELECT .*FROM product/i.test(t)) return res([{ stock: st.stock[params[0]] ?? 0, sku: params[0] }]);
      if (/^DELETE FROM workorder_items/i.test(t)) {
        if (itemLinks) { const e = new Error('violates foreign key constraint on table "lots"'); e.code = '23503'; throw e; }
        return res([]);
      }
      if (/^DELETE FROM workorder WHERE/i.test(t)) {
        if (st.logs > 0) { const e = new Error('update or delete on table "workorder" violates foreign key constraint "workorderlogs_workorder" on table "workorder_logs"'); e.code = '23503'; throw e; }
        st.deleted = true;
        return res([]);
      }
      if (/^(INSERT|UPDATE)/i.test(t)) throw new Error(`the delete guard must not write: ${t.slice(0, 80)}`);
      return res([]);
    },
  };
}

async function del(db, who = ['GS', ['superadmin']]) {
  const res = { statusCode: 200, body: null, ended: false };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => { res.ended = true; return res; };
  res.setHeader = () => {};
  await handler({ method: 'DELETE', query: { id: '41' }, headers: { authorization: token(...who) }, body: {} }, res, [], { getClient: async () => db, env: { FEATURE_WOO_STOCK_SYNC: 'true', WOO_STOCK_SYNC_DRY_RUN: 'false' } });
  return res;
}
const sale = (status, extra = {}) => ({ id: 7, workorder_id: 41, sku: 'TREAD', qty: 1, kind: 'decrease', status, ...extra });

console.log('the guard (pure-ish, read-only)');
{
  for (const s of ['sent', 'dry_run', 'sending', 'needs_human']) {
    const r = await websiteStockOwedOnDelete(makeDb({ outbox: [sale(s)] }), 41);
    check(`a sale row "${s}" → owed (cancel first)`, r && r.reason === 'website', JSON.stringify(r));
  }
  for (const s of ['pending', 'failed', 'cancelled']) {
    check(`a sale row "${s}" (never reached the website) → not owed`, (await websiteStockOwedOnDelete(makeDb({ outbox: [sale(s)] }), 41)) === null);
  }
  check('an add-back row (kind increase) alone → not owed', (await websiteStockOwedOnDelete(makeDb({ outbox: [sale('sent', { kind: 'increase' })] }), 41)) === null);
  const ecom = await websiteStockOwedOnDelete(makeDb({ ecommerce: true }), 41);
  check('no row, but E-Commerce ticked (GS reduced the website by hand) → owed', ecom && ecom.reason === 'ecommerce');
  check('already Cancelled → not owed (the cancel gave it back)', (await websiteStockOwedOnDelete(makeDb({ status: 'Cancelled', ecommerce: true, outbox: [sale('sent')] }), 41)) === null);
  const onlyCustom = makeDb({ ecommerce: true, outbox: [sale('sent')], items: [{ workorder_items_id: 2, product_id: 'CUSTOM', quantity: 1, is_custom: true, status: 'Not in Workshop' }] });
  check('only custom / cancelled items left → not owed', (await websiteStockOwedOnDelete(onlyCustom, 41)) === null);
  check('unknown workorder → not owed', (await websiteStockOwedOnDelete(makeDb({ missing: true }), 41)) === null);
  check('before migration 0014 (no outbox) → only the E-Commerce flag decides', (await websiteStockOwedOnDelete(makeDb({ hasOutbox: false }), 41)) === null && (await websiteStockOwedOnDelete(makeDb({ hasOutbox: false, ecommerce: true }), 41))?.reason === 'ecommerce');
  check('review I1: a website order (WB) with a pending sale row → owed', (await websiteStockOwedOnDelete(makeDb({ salesperson: 'WB', outbox: [sale('pending')] }), 41))?.reason === 'website_order');
  check('review I1: a website order (WB) with no row at all → owed', (await websiteStockOwedOnDelete(makeDb({ salesperson: 'wb' }), 41))?.reason === 'website_order');
  check('review I1: a sale recorded as a website order (soldout_only) in a pending state → owed', (await websiteStockOwedOnDelete(makeDb({ outbox: [sale('failed', { result: { action: 'soldout_only' } })] }), 41))?.reason === 'website');
  check('review m3: a sale already given back (add-back row) → not owed',
    (await websiteStockOwedOnDelete(makeDb({ outbox: [sale('sent'), { id: 8, workorder_id: 41, sku: 'TREAD', qty: 1, kind: 'increase', reverses_id: 7, status: 'sent' }] }), 41)) === null);
  check('review m3: …but a cancelled add-back does not count as given back',
    (await websiteStockOwedOnDelete(makeDb({ outbox: [sale('sent'), { id: 8, workorder_id: 41, sku: 'TREAD', qty: 1, kind: 'increase', reverses_id: 7, status: 'cancelled' }] }), 41))?.reason === 'website');
  check('review m3: an item with no quantity does not hold the delete', (await websiteStockOwedOnDelete(makeDb({ ecommerce: true, items: [{ workorder_items_id: 1, product_id: 'TREAD', quantity: 0, is_custom: false, status: 'In Workshop' }] }), 41)) === null);
  check('before migration 0016 (no kind) → every row is a sale, no 42703', (await websiteStockOwedOnDelete(makeDb({ hasKind: false, outbox: [sale('sent', { kind: undefined })] }), 41))?.reason === 'website');
}

console.log('DELETE /api/workorder?id=');
{
  let db = makeDb({ outbox: [sale('sent')] });
  let r = await del(db);
  check('sale reached the website → 409 "cancel it first", nothing deleted, rolled back', r.statusCode === 409 && /cancel/i.test(r.body?.error) && /website/i.test(r.body?.error) && !db.st.deleted && db.st.tx.at(-1) === 'ROLLBACK', JSON.stringify(r.body));
  check('…and portal stock untouched', db.st.stock.TREAD === 5);
  db = makeDb({ ecommerce: true });
  r = await del(db);
  check('E-Commerce ticked → 409 too', r.statusCode === 409 && !db.st.deleted);
  db = makeDb({ logs: 3 });
  r = await del(db);
  check('workorder with history (log lines) → a clear 409, not a 500', r.statusCode === 409 && /linked records/i.test(r.body?.error) && /cancel/i.test(r.body?.error), JSON.stringify(r));
  check('…rolled back, so its stock is not changed', db.st.tx.at(-1) === 'ROLLBACK' && !db.st.deleted);
  db = makeDb();
  r = await del(db);
  check('nothing owed and no history → deleted as before (204), portal stock given back', r.statusCode === 204 && db.st.deleted && db.st.stock.TREAD === 6 && db.st.tx.at(-1) === 'COMMIT', JSON.stringify({ code: r.statusCode, st: db.st.stock }));
  db = makeDb({ salesperson: 'WB' });
  r = await del(db);
  check('review I1: website order → 409 naming it, nothing deleted', r.statusCode === 409 && /website order/i.test(r.body?.error) && !db.st.deleted);
  check('review I2: the message says "cancel it instead", never "then delete"', /cancel it instead/i.test(r.body?.error) && !/then delete/i.test(r.body?.error));
  db = makeDb({ itemLinks: true });
  r = await del(db);
  check('review m6: a linked-record refusal on the items delete → 409, rolled back', r.statusCode === 409 && /linked records/i.test(r.body?.error) && db.st.tx.at(-1) === 'ROLLBACK');
  {
    const off = makeDb({ outbox: [sale('sent')] });
    const res = { statusCode: 200, body: null };
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    res.end = () => res;
    res.setHeader = () => {};
    await handler({ method: 'DELETE', query: { id: '41' }, headers: { authorization: token('GS', ['superadmin']) }, body: {} }, res, [], { getClient: async () => off, env: {} });
    check('review m6: the guard holds with the website sync switched off', res.statusCode === 409 && !off.st.deleted);
  }
  db = makeDb({ status: 'Cancelled', ecommerce: true, outbox: [sale('sent')] });
  r = await del(db);
  check('a Cancelled workorder is not held by the website guard', r.statusCode === 204 && db.st.deleted);
  db = makeDb({ outbox: [sale('sent')] });
  r = await del(db, ['SF', ['staff']]);
  check('non-superadmin → 403 before the guard runs', r.statusCode === 403 && !db.st.sql.some((s) => /p23:/.test(s)));
}

console.log(`\nops-delete-website-stock smoke: ${passed} checks passed`);
