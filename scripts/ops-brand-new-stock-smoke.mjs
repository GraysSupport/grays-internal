// scripts/ops-brand-new-stock-smoke.mjs — offline smoke for P35 (owner approved 14 Dec 2026): a
// "Brand New" tab on Products listing condition = 'New' products, with supplier stock kept SEPARATE
// from our warehouse stock (new table supplier_products, migration 0025).
//
//   GET /api/brand-new          → Brand New products + their supplier row (supplier, code, stock,
//                                 last update, lead time). Before 0025: list still loads, ready:false.
//   PUT /api/brand-new?sku=     → set supplier / supplier_code / supplier_stock / lead_time_text
//                                 (upsert). Same roles as Products edit (any login but workshop, G17).
//                                 Only Brand New products. Before 0025 → 409. Never touches
//                                 product.stock (our warehouse) and never the website.
// Lead time is always shown "from first payment" (CLAUDE.md ordering facts).
//
//   node scripts/ops-brand-new-stock-smoke.mjs

import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p35-smoke-secret';
const { handleBrandNew, normaliseSupplierRow, leadTimeLabel } = await import('../lib/brandNew.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

const PRODUCTS = [
  { sku: 'MSLBPL06', brand: 'MKT', name: 'MasterKraft Reverse Hyper', stock: 0, price: '3350.00', condition: 'New' },
  { sku: 'MSK-BN8291', brand: 'MKT', name: 'Masterkraft Olympic Squat Power Rack', stock: 2, price: '2150.00', condition: 'New' },
  { sku: 'LIF-95T', brand: 'LF', name: '95T Treadmill', stock: 3, price: '4995.00', condition: 'CS' },
];
function makeDb({ ready = true, rows = { MSLBPL06: { supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 4, last_supplier_update: '2026-12-14T00:00:00Z', lead_time_text: '1–2 weeks' } }, failWith, logReady = true } = {}) {
  const st = { sql: [], writes: [] };
  return {
    st,
    release() { st.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/p35:ready/.test(t)) return { rows: [{ ready }] };
      if (!ready && /supplier_products/.test(t.replace(/\/\*.*?\*\//g, ''))) { const e = new Error('relation "supplier_products" does not exist'); e.code = '42P01'; throw e; }
      if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(t)) return { rows: [] };
      if (/p35:list/.test(t)) {
        return { rows: PRODUCTS.filter((p) => p.condition === 'New').map((p) => ({ ...p, ...(ready ? (rows[p.sku] || { supplier: null, supplier_code: null, supplier_stock: null, last_supplier_update: null, lead_time_text: null }) : {}) })) };
      }
      if (/p46:log-ready/.test(t)) return { rows: [{ ready: logReady }] };
      if (/p46:before/.test(t)) return { rows: rows[params[0]] ? [{ supplier_stock: rows[params[0]].supplier_stock }] : [] };
      if (/p35:product/.test(t)) return { rows: PRODUCTS.filter((p) => p.sku === params[0]).map((p) => ({ sku: p.sku, condition: p.condition })) };
      if (/^(INSERT|UPDATE|DELETE)/i.test(t)) {
        if (failWith) { const e = new Error('dup'); e.code = failWith; e.constraint = 'supplier_products_code_uq'; throw e; }
        st.writes.push({ t, params }); return { rows: [{ sku: params[0] }], rowCount: 1 };
      }
      return { rows: [] };
    },
  };
}
async function call(method, who, { query = {}, body = {}, db = makeDb() } = {}) {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  await handleBrandNew({ method, query, body, headers: who ? { authorization: bearer(...who) } : {} }, res, { getClient: async () => db });
  return { res, db };
}
const STAFF = ['SF', ['staff']];

console.log('values');
check('lead time is always worded "from first payment"', leadTimeLabel('1–2 weeks') === '1–2 weeks from first payment' && leadTimeLabel('8–10 weeks from first payment') === '8–10 weeks from first payment' && leadTimeLabel('') === '' && leadTimeLabel(null) === '');
{
  const ok = normaliseSupplierRow({ supplier: ' MasterKraft ', supplier_code: ' RH-01 ', supplier_stock: '4', lead_time_text: '1–2 weeks from first payment' });
  check('normalise: trims, stock → integer, "from first payment" not stored twice', ok.supplier === 'MasterKraft' && ok.supplier_code === 'RH-01' && ok.supplier_stock === 4 && ok.lead_time_text === '1–2 weeks', JSON.stringify(ok));
  const blank = normaliseSupplierRow({ supplier: 'MasterKraft', supplier_code: '', supplier_stock: '', lead_time_text: '' });
  check("normalise: '' → null for code, stock and lead time", blank.supplier_code === null && blank.supplier_stock === null && blank.lead_time_text === null);
  const bad = (row) => { try { normaliseSupplierRow(row); return null; } catch (e) { return e.code; } };
  check('normalise: supplier required; stock a whole number ≥ 0; lengths capped', bad({ supplier: '' }) === 'BAD_SUPPLIER' && bad({ supplier: 'MK', supplier_stock: -1 }) === 'BAD_SUPPLIER' && bad({ supplier: 'MK', supplier_stock: 1.5 }) === 'BAD_SUPPLIER' && bad({ supplier: 'x'.repeat(81) }) === 'BAD_SUPPLIER' && bad({ supplier: 'MK', supplier_code: 'c'.repeat(81) }) === 'BAD_SUPPLIER');
  check('normalise: lead time may not promise shipping/dispatch timing', bad({ supplier: 'MK', lead_time_text: 'ships in 2 days' }) === 'BAD_SUPPLIER' && bad({ supplier: 'MK', lead_time_text: 'dispatch next day' }) === 'BAD_SUPPLIER');
  check('review m: lead time must be a time span ("In stock" / "delivery 2 weeks" refused; "8-10 weeks", "3 days" fine)', bad({ supplier: 'MK', lead_time_text: 'In stock' }) === 'BAD_SUPPLIER' && bad({ supplier: 'MK', lead_time_text: 'delivery 2 weeks' }) === 'BAD_SUPPLIER' && bad({ supplier: 'MK', lead_time_text: '8-10 weeks' }) === null && bad({ supplier: 'MK', lead_time_text: '3 days' }) === null);
  check('review m: stock must be plain digits (0x10 / 1e3 / true refused)', bad({ supplier: 'MK', supplier_stock: '0x10' }) === 'BAD_SUPPLIER' && bad({ supplier: 'MK', supplier_stock: '1e3' }) === 'BAD_SUPPLIER' && bad({ supplier: 'MK', supplier_stock: true }) === 'BAD_SUPPLIER');
}

console.log('\nGET /api/brand-new');
{
  const { res, db } = await call('GET', STAFF);
  check('lists only condition = New products', res.statusCode === 200 && res.body.products.length === 2 && res.body.products.every((p) => p.condition === 'New'), JSON.stringify(res.body));
  const rh = res.body.products.find((p) => p.sku === 'MSLBPL06');
  check('…with warehouse stock and supplier stock as separate fields', rh.stock === 0 && rh.supplier_stock === 4 && rh.supplier === 'MasterKraft');
  check('…lead time shown "from first payment"', rh.lead_time === '1–2 weeks from first payment');
  check('…ready: true, can_change for staff, client released', res.body.ready === true && res.body.can_change === true && db.st.released === true);
  check('…read-only (no writes)', db.st.writes.length === 0);
}
{
  const { res } = await call('GET', STAFF, { db: makeDb({ ready: false }) });
  check('before 0025: list still loads (no 42P01), ready:false, no supplier fields', res.statusCode === 200 && res.body.ready === false && res.body.products.length === 2 && res.body.products[0].supplier === null, JSON.stringify(res.body));
}
{
  const { res } = await call('GET', null);
  check('no login → 401', res.statusCode === 401);
  const wk = await call('GET', ['WK', ['workshop']]);
  const tc = await call('GET', ['TC', ['technician']]);
  check('workshop logins → 403 (Products is not open to them, G17)', wk.res.statusCode === 403 && tc.res.statusCode === 403);
}

console.log('\nP46: hand edits of supplier stock are logged (source = edit)');
{
  const editLog = (db) => db.st.writes.filter((x) => /p46:edit-log/.test(x.t));
  const a = await call('PUT', STAFF, { query: { sku: 'MSLBPL06' }, body: { supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 9, lead_time_text: '1–2 weeks' } });
  const l = editLog(a.db)[0];
  check('4 → 9 by hand → one supplier_stock_log row: old 4, new 9, source edit, who', a.res.statusCode === 200 && editLog(a.db).length === 1 && /'edit'/.test(l.t) && l.params[3] === 4 && l.params[4] === 9 && l.params.includes('SF') && l.params.includes('RH-01'), JSON.stringify(a.db.st.writes));
  const b = await call('PUT', STAFF, { query: { sku: 'MSLBPL06' }, body: { supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 4, lead_time_text: '2–3 weeks' } });
  check('review m1: saves of the same SKU are serialised (advisory lock) before the old figure is read', (() => { const i = a.db.st.sql.findIndex((x) => /p46:sku-lock/.test(x) && /pg_advisory_xact_lock/.test(x)); return i > a.db.st.sql.indexOf('BEGIN') && i < a.db.st.sql.findIndex((x) => /p46:before/.test(x)); })());
  check('same stock (only the lead time changed) → nothing logged', b.res.statusCode === 200 && editLog(b.db).length === 0);
  const c = await call('PUT', STAFF, { query: { sku: 'MSK-BN8291' }, body: { supplier: 'MasterKraft', supplier_code: 'BN8291', supplier_stock: 6 } });
  check('first figure for a product (none → 6) is logged with old = blank', editLog(c.db).length === 1 && editLog(c.db)[0].params[3] === null && editLog(c.db)[0].params[4] === 6);
  const d = await call('PUT', STAFF, { query: { sku: 'MSLBPL06' }, body: { supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 9 }, db: makeDb({ logReady: false }) });
  check('before migration 0026 (no log table) the edit still saves, nothing logged (42P01-safe)', d.res.statusCode === 200 && editLog(d.db).length === 0 && d.db.st.writes.length === 1);
  const e = await call('PUT', STAFF, { query: { sku: 'MSLBPL06' }, body: { supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 9 }, db: makeDb({ failWith: '23505' }) });
  check('a refused save (duplicate code) rolls back — no log row, 409', e.res.statusCode === 409 && e.db.st.sql.includes('ROLLBACK') && editLog(e.db).length === 0);
}

console.log('\nPUT /api/brand-new?sku=');
{
  const { res, db } = await call('PUT', STAFF, { query: { sku: 'MSK-BN8291' }, body: { supplier: 'MasterKraft', supplier_code: 'BN8291', supplier_stock: 6, lead_time_text: '1–2 weeks' } });
  const w = db.st.writes[0];
  check('staff can set the supplier row (upsert)', res.statusCode === 200 && w && /INSERT INTO supplier_products/.test(w.t) && /ON CONFLICT \(sku\) DO UPDATE/.test(w.t) && w.params.includes('BN8291') && w.params.includes(6), JSON.stringify(db.st.writes));
  // P46: the old figure is read FOR UPDATE inside the same transaction (for the edit log) — still race-safe;
  // the date stamp is still decided by the upsert itself.
  check('…stamping is decided in the upsert (new, non-blank stock only); the only read is FOR UPDATE inside the transaction', /IS DISTINCT FROM supplier_products\.supplier_stock/.test(w.t) && /EXCLUDED\.supplier_stock IS NOT NULL/.test(w.t)
    && db.st.sql.filter((s) => /SELECT supplier_stock FROM supplier_products/.test(s)).every((s) => /FOR UPDATE/.test(s)) && db.st.sql.indexOf('BEGIN') < db.st.sql.findIndex((s) => /p46:before/.test(s)) && db.st.sql.at(-1) === 'COMMIT');
  check('…never touches product (our warehouse stock) or the website', !db.st.sql.some((s) => /UPDATE product\b|INSERT INTO product\b/i.test(s)));
  check('…stamps who changed it', w.params.includes('SF'));
}
{
  const { db } = await call('PUT', STAFF, { query: { sku: 'MSLBPL06' }, body: { supplier: 'masterkraft', supplier_code: 'RH-02', supplier_stock: 4, lead_time_text: '1–2 weeks' } });
  const w = db.st.writes[0];
  check('review m: supplier spelling is canonical (masterkraft → MasterKraft)', w && w.params[1] === 'MasterKraft');
}
{
  const { res, db } = await call('PUT', STAFF, { query: { sku: 'LIF-95T' }, body: { supplier: 'MasterKraft' } });
  check('a product that is not Brand New → 409, nothing written', res.statusCode === 409 && db.st.writes.length === 0);
  const nf = await call('PUT', STAFF, { query: { sku: 'NOPE' }, body: { supplier: 'MasterKraft' } });
  check('unknown SKU → 404', nf.res.statusCode === 404);
  const bad = await call('PUT', STAFF, { query: { sku: 'MSLBPL06' }, body: { supplier: '', supplier_stock: 2 } });
  check('invalid body → 400 before any database work', bad.res.statusCode === 400 && bad.db.st.sql.length === 0);
  const dup = await call('PUT', STAFF, { query: { sku: 'MSK-BN8291' }, body: { supplier: 'MasterKraft', supplier_code: 'RH-01' }, db: makeDb({ failWith: '23505' }) });
  check('a supplier code already used for that supplier → 409', dup.res.statusCode === 409 && /code/i.test(dup.res.body.error));
  const pre = await call('PUT', STAFF, { query: { sku: 'MSLBPL06' }, body: { supplier: 'MasterKraft' }, db: makeDb({ ready: false }) });
  check('before 0025 → 409 naming the update, nothing written', pre.res.statusCode === 409 && /0025/.test(pre.res.body.error) && pre.db.st.writes.length === 0);
  const wk = await call('PUT', ['WK', ['workshop']], { query: { sku: 'MSLBPL06' }, body: { supplier: 'MasterKraft' } });
  check('workshop login cannot change it (G17)', wk.res.statusCode === 403);
  const post = await call('POST', STAFF, { body: {} });
  check('other methods → 405', post.res.statusCode === 405);
}

console.log('\nmigration 0025 + safety');
{
  const up = readFileSync(new URL('../db/migrations/0025_supplier_products.sql', import.meta.url), 'utf8');
  const down = readFileSync(new URL('../db/migrations/0025_supplier_products_down.sql', import.meta.url), 'utf8');
  const code = (s) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  check('up: supplier_products, IF NOT EXISTS, keyed on product.sku (cascade on rename/delete)', /CREATE TABLE IF NOT EXISTS supplier_products/i.test(code(up)) && /REFERENCES product\s*\(sku\)\s*ON UPDATE CASCADE ON DELETE CASCADE/i.test(code(up)));
  check('up: supplier stock can never be negative; one code per supplier', /CHECK \(supplier_stock IS NULL OR supplier_stock >= 0\)/i.test(code(up)) && /CREATE UNIQUE INDEX IF NOT EXISTS supplier_products_code_uq ON supplier_products \(supplier, supplier_code\) WHERE supplier_code IS NOT NULL/i.test(code(up)));
  check('up: no data load, no change to product', !/\bINSERT INTO\b|\bUPDATE\s+\w+\s+SET\b/i.test(code(up)) && !/ALTER TABLE product/i.test(code(up)));
  check('down: drops only supplier_products', /DROP TABLE IF EXISTS supplier_products\b/i.test(code(down)) && !/DROP TABLE IF EXISTS product\b/i.test(code(down)));
  const src = readFileSync(new URL('../lib/brandNew.js', import.meta.url), 'utf8');
  check('handler never imports a website module', !/woo/i.test(src));
  const router = readFileSync(new URL('../api/[...path].js', import.meta.url), 'utf8');
  check("routed at the one-segment path /api/brand-new", /case 'brand-new':/.test(router));
}

console.log('\nreview C1: the website stock sync never touches the MasterKraft range');
{
  const { isSkippedSku } = await import('../lib/wooStock.js');
  const sheet = ['MSLBPL06','MSLBPL05','MSLBPL04','MSLBSE03','MSLBSE01','MSCSSE08','MSCSSE07','MSCSSE04','MSBTSE05','MSBTSE04','MSBMSE04','MSAMSE02','MSWBB03','MSLBPL18','MSCMSE01','MSLBSE04','MSBMSE06','MSLBSE11','MSLBSE10','MSLBPL17','MSCSSE06','MSLBPL23','MSCMATT01','MSLBPL19','MSLBSE07','MRSPSE01','MSLBPL30','MSLBPL02','MSWBB04','MSLBPL03','MSLBPL07','MSAMPL04','MSLBPL24','MSBMB02','MBBSCU01','MSWBFW01','MSLBPL01','MMSLSD01'];
  const notSkipped = sheet.filter((s) => !isSkippedSku(s, {}));
  check('all 38 SKUs the MasterKraft load would ADD are on the never-push list', notSkipped.length === 0, notSkipped.join(','));
  check('…and refurbished stock is still synced (e.g. LIF-95T is not skipped)', !isSkippedSku('LIF-95T', {}));
}

console.log(`\nops-brand-new-stock smoke: ${passed} checks passed`);
