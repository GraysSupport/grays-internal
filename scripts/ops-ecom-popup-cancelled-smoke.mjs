// scripts/ops-ecom-popup-cancelled-smoke.mjs — offline smoke for P19 (owner approved 8 Dec 2026):
// GS's "Ecommerce checks pending" popup also lists CANCELLED workorders that have a website
// add-back waiting for a person (woo_stock_outbox kind 'increase', status 'needs_human').
//
// Before this, the popup only read Work Ordered workorders, so a flagged add-back on a whole-
// cancelled workorder showed only on its Website panel and log. The flagged add-back unticks
// E-Commerce (lib/wooRestock.js), and GS ticks "Check Ecommerce" once it's done by hand — which
// takes it off the list again.
//
// GET /api/workorder?resource=ecommerce-cancelled — the same people as the website-stock lines
// (superadmin incl. GS, GM); workshop logins never (G17). Read-only. 42P01/42703-safe.
//
//   node scripts/ops-ecom-popup-cancelled-smoke.mjs

import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p19-smoke-secret';
const { default: handler } = await import('../lib/handlers/workorder.js');
const { listCancelledNeedingYou } = await import('../lib/ecomCancelledNeedsYou.js');
const { ecomPopupRows } = await import('../src/utils/ecomPopup.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const token = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

const WOS = [
  { workorder_id: 754, invoice_id: '22222', status: 'Cancelled', ecommerce: false, customer_name: 'A Buyer', delivery_state: 'VIC', estimated_completion: null, date_created: '2026-11-25' },
  { workorder_id: 750, invoice_id: '19623', status: 'Cancelled', ecommerce: true, customer_name: 'Ticked', delivery_state: 'NSW', estimated_completion: null, date_created: '2026-11-20' },
  { workorder_id: 749, invoice_id: '19600', status: 'Cancelled', ecommerce: false, customer_name: 'No flag', delivery_state: 'QLD', estimated_completion: null, date_created: '2026-11-19' },
  { workorder_id: 748, invoice_id: '19590', status: 'Work Ordered', ecommerce: false, customer_name: 'Live', delivery_state: 'VIC', estimated_completion: null, date_created: '2026-11-18' },
];
const OUTBOX = [
  { workorder_id: 754, kind: 'increase', status: 'needs_human' },
  { workorder_id: 750, kind: 'increase', status: 'needs_human' }, // E-Commerce already ticked by GS → done
  { workorder_id: 749, kind: 'increase', status: 'sent' },       // nothing needs a person
  { workorder_id: 748, kind: 'increase', status: 'needs_human' }, // not cancelled → already in the popup
  { workorder_id: 749, kind: 'decrease', status: 'needs_human' }, // a sale, not an add-back
];

function makeDb({ hasOutbox = true, hasKind = true } = {}) {
  const st = { sql: [] };
  const res = (rows) => ({ rows, rowCount: rows.length });
  return {
    st,
    release() {},
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/^(INSERT|UPDATE|DELETE)/i.test(t)) throw new Error(`read-only: ${t.slice(0, 60)}`);
      if (/to_regclass\('public\.woo_stock_outbox'\)/i.test(t)) return res([{ t: hasOutbox ? 'woo_stock_outbox' : null }]);
      if (/attname = 'kind'/i.test(t)) return res([{ has: hasKind }]);
      if (/p19:list/.test(t)) {
        if (!/status::text = 'Cancelled'/.test(t) || !/ecommerce IS NOT TRUE/.test(t) || !/kind = 'increase'/.test(t) || !/status = 'needs_human'/.test(t)) throw new Error('p19 list must be: Cancelled, E-Commerce unticked, an increase needing a person');
        const hit = WOS.filter((w) => w.status === 'Cancelled' && w.ecommerce !== true
          && OUTBOX.some((o) => o.workorder_id === w.workorder_id && o.kind === 'increase' && o.status === 'needs_human'));
        return res(hit.map((w) => ({ ...w })));
      }
      if (/FROM users/i.test(t)) return res([{ access: 'staff' }]);
      return res([]);
    },
  };
}

console.log('the list (read-only)');
{
  const rows = await listCancelledNeedingYou(makeDb());
  check('only a Cancelled workorder, E-Commerce unticked, with an add-back that needs a person', rows.length === 1 && rows[0].workorder_id === 754, JSON.stringify(rows));
  check('carries what the popup shows (invoice, customer, state, target)', rows[0].invoice_id === '22222' && rows[0].customer_name === 'A Buyer' && 'estimated_completion' in rows[0]);
  check('before migration 0014 (no outbox) → empty, no error', (await listCancelledNeedingYou(makeDb({ hasOutbox: false }))).length === 0);
  check('before migration 0016 (no kind) → empty (no add-backs exist yet), no 42703', (await listCancelledNeedingYou(makeDb({ hasKind: false }))).length === 0);
}

console.log('GET /api/workorder?resource=ecommerce-cancelled (who may)');
async function get(who) {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  res.setHeader = () => {};
  const headers = who ? { authorization: token(...who) } : {};
  await handler({ method: 'GET', query: { resource: 'ecommerce-cancelled' }, headers, body: {} }, res, [], {
    getClient: async () => makeDb(), env: { FEATURE_WOO_STOCK_SYNC: 'true' },
  });
  return res;
}
{
  let r = await get(['GS', ['superadmin']]);
  check('GS → the list, each with its website lines', r.statusCode === 200 && Array.isArray(r.body) && r.body.length === 1 && Array.isArray(r.body[0].website_stock), JSON.stringify(r.body));
  r = await get(['GM', ['staff']]);
  check('GM (marketing lead) → allowed, like the website-stock lines', r.statusCode === 200);
  r = await get(['SF', ['staff']]);
  check('ordinary staff → 403', r.statusCode === 403);
  r = await get(['TE', ['technician']]);
  check('workshop login → 403 (G17)', r.statusCode === 403);
}

console.log('popup rows (screen)');
{
  const live = [{ workorder_id: 748, ecommerce: false, status: 'Work Ordered' }, { workorder_id: 747, ecommerce: true, status: 'Work Ordered' }];
  const cancelled = [{ workorder_id: 754, ecommerce: false, status: 'Cancelled' }];
  const rows = ecomPopupRows(live, cancelled);
  check('popup = unticked Work Ordered + cancelled needing you, cancelled marked', rows.length === 2 && rows[0].workorder_id === 748 && rows[1].workorder_id === 754 && rows[1].cancelled === true && !rows[0].cancelled);
  check('a workorder never listed twice', ecomPopupRows(live, [{ workorder_id: 748, ecommerce: false, status: 'Cancelled' }]).length === 1);
  check('no cancelled list (not loaded / not allowed) → popup as before', ecomPopupRows(live, null).length === 1);
}

console.log('daily job: stuck / given-up add-backs on a cancelled workorder untick E-Commerce');
{
  const { runWebsiteStockRetryJob } = await import('../lib/wooStockRetry.js');
  const unticked = [];
  let kindAsked = 0;
  const db = {
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      if (/to_regclass\('public\.woo_stock_outbox'\)/i.test(t)) return { rows: [{ t: 'woo_stock_outbox' }], rowCount: 1 };
      if (/attname = 'kind'/i.test(t)) return { rows: [{ has: true }], rowCount: 1 };
      if (/attname = 'claimed_at'/i.test(t)) return { rows: [{ has: true }], rowCount: 1 };
      if (/^UPDATE woo_stock_outbox SET status = 'needs_human', result = NULL/i.test(t)) {
        if (/RETURNING id, workorder_id, sku, kind/.test(t)) kindAsked += 1;
        const rows = [{ id: 1, workorder_id: 754, sku: 'A', kind: 'increase' }, { id: 2, workorder_id: 760, sku: 'B', kind: 'decrease' }];
        return { rows, rowCount: rows.length };
      }
      if (/^UPDATE woo_stock_outbox SET status = 'needs_human', result = \$3::jsonb/i.test(t)) {
        if (/RETURNING id, workorder_id, sku, kind/.test(t)) kindAsked += 1;
        const rows = [{ id: 3, workorder_id: 755, sku: 'C', kind: 'increase' }];
        return { rows, rowCount: rows.length };
      }
      if (/p19:untick/.test(t)) { unticked.push(...params[0]); return { rows: [], rowCount: params[0].length }; }
      return { rows: [], rowCount: 0 };
    },
  };
  await runWebsiteStockRetryJob(db, { env: { FEATURE_WOO_STOCK_SYNC: 'true' }, sync: async () => ({}), syncCollection: async () => ({}), budgetMs: 1000 });
  check('both bulk steps return the row kind', kindAsked === 2);
  check('only add-backs (kind increase) untick their workorder — stuck 754 and given-up 755, not the sale on 760', JSON.stringify(unticked.sort()) === JSON.stringify([754, 755]), JSON.stringify(unticked));
}

console.log(`\nops-ecom-popup-cancelled smoke: ${passed} checks passed`);
