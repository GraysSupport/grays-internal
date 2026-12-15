// scripts/ops-delivery-category-edit-smoke.mjs — offline smoke for P42 (owner approved 14 Dec 2026):
// staff can see, filter and set a product's delivery size category on Products, and new products
// get one.
//
// Server side:
//   (a) lib/products.js — GET returns `delivery_category` once migration 0021 is applied (never names
//       the column before it: 42703-safe). PUT / POST accept `delivery_category` (validated against
//       the 14 delivery_size_category codes; '' or null clears it). Leaving it out of the body never
//       touches it. A category sent before 0021 → 409, nothing written. Same roles that edit
//       products (any login except workshop — G17).
//   (b) POST with no category → set from the product name (categoriseName); no match → left blank.
//       lib/handlers/deliveryQuote.js — a product whose delivery_category is still blank is priced
//       from its name (categoriseName) before falling back to the "treadmill + warning" rule.
// No bulk data load, nothing sent to the website.
//
//   node scripts/ops-delivery-category-edit-smoke.mjs

import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p42-smoke-secret';
const { handleProducts } = await import('../lib/products.js');
const { CATEGORY_KEYS, normaliseDeliveryCategory, categoryForQuote } = await import('../lib/deliveryCategory.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;
const stripComments = (t) => t.replace(/\/\*.*?\*\//g, '');

function makeDb({ hasCat = true, hasCond = true, rows, failWith, constraint = 'fk_product_delivery_category' } = {}) {
  const st = { sql: [], params: [], writes: [] };
  const data = rows || [
    { sku: 'TREAD', brand: 'LF', name: '95T Treadmill', stock: 2, price: '4995', condition: 'CS', delivery_category: 'treadmills' },
    { sku: 'PKG1', brand: 'GF', name: 'Studio package', stock: 1, price: '9995', condition: null, delivery_category: null },
  ];
  return {
    st,
    release() { st.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t); st.params.push(params);
      if (/p34:has-condition/.test(t)) return { rows: [{ has: hasCond }] };
      if (/p42:has-delivery-category/.test(t)) return { rows: [{ has: hasCat }] };
      if (!hasCat && /\bdelivery_category\b/i.test(stripComments(t))) {
        const e = new Error('column "delivery_category" does not exist'); e.code = '42703'; throw e;
      }
      if (/^(INSERT|UPDATE|DELETE)/i.test(t)) {
        if (failWith && /delivery_category/.test(t)) { const e = new Error('fk'); e.code = failWith; e.constraint = constraint; throw e; }
        st.writes.push({ t, params }); return { rows: [], rowCount: 1 };
      }
      if (/^SELECT .* FROM product WHERE sku = \$1/i.test(t)) return { rows: data.filter((r) => r.sku === params[0]).map((r) => pick(r, t)) };
      if (/^SELECT .* FROM product/i.test(t)) return { rows: data.map((r) => pick(r, t)) };
      return { rows: [] };
    },
  };
}
function pick(r, sql) {
  const out = { sku: r.sku, brand: r.brand, name: r.name, stock: r.stock, price: r.price };
  if (/\bcondition\b/.test(sql)) out.condition = r.condition;
  if (/delivery_category/.test(sql)) out.delivery_category = r.delivery_category;
  return out;
}
async function call(method, who, { query = {}, body = {}, db = makeDb() } = {}) {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  await handleProducts({ method, query, body, headers: who ? { authorization: bearer(...who) } : {} }, res, undefined, { getClient: async () => db });
  return { res, db };
}
const catWrite = (db) => db.st.writes.find((w) => /delivery_category/.test(w.t));
const BASE = { name: '95T Treadmill', brand: 'LF', stock: 2, price: 4995 };

console.log('category codes');
check('the 14 delivery_size_category codes', CATEGORY_KEYS.length === 14 && new Set(CATEGORY_KEYS).size === 14);
check("normalise: '' / null / undefined → null (clear)", normaliseDeliveryCategory('') === null && normaliseDeliveryCategory(null) === null && normaliseDeliveryCategory(undefined) === null);
check("normalise: ' Treadmills ' → treadmills (case/space tolerant)", normaliseDeliveryCategory(' Treadmills ') === 'treadmills');
check("normalise: 'Big stuff' → throws BAD_DELIVERY_CATEGORY", (() => { try { normaliseDeliveryCategory('Big stuff'); return false; } catch (e) { return e.code === 'BAD_DELIVERY_CATEGORY'; } })());

console.log('\nGET /api/products');
{
  const { res, db } = await call('GET', ['SF', ['staff']]);
  check('after 0021: list includes delivery_category', res.statusCode === 200 && res.body[0].delivery_category === 'treadmills' && res.body[1].delivery_category === null, JSON.stringify(res.body));
  check('…client released', db.st.released === true);
  const one = await call('GET', ['SF', ['staff']], { query: { sku: 'TREAD' } });
  check('single product includes delivery_category', one.res.body.delivery_category === 'treadmills');
  check('…and still includes condition (P34 unchanged)', one.res.body.condition === 'CS');
}
{
  const db = makeDb({ hasCat: false });
  const { res } = await call('GET', ['GS', ['superadmin']], { db });
  check('before 0021: list still loads (no 42703), no delivery_category key', res.statusCode === 200 && res.body.length === 2 && !('delivery_category' in res.body[0]), JSON.stringify(res.body));
}

console.log('\nPUT /api/products?sku= (a: edit)');
{
  const { res, db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'PKG1' }, body: { ...BASE, delivery_category: 'racks-rigs' } });
  const w = catWrite(db);
  check('staff can set the delivery category', res.statusCode === 200 && w && w.params.includes('racks-rigs') && w.params.includes('PKG1'), JSON.stringify(db.st.writes));
  check('…inside one transaction with the usual fields (BEGIN … COMMIT), client released', db.st.sql.includes('BEGIN') && db.st.sql.at(-1) === 'COMMIT' && db.st.released === true);
  check('…the usual fields are still saved', db.st.writes.some((x) => /^UPDATE product SET name=\$1, brand=\$2, stock=\$3, price=\$4 WHERE sku=\$5/.test(x.t)));
}
{
  const { res, db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { ...BASE, condition: 'AT', delivery_category: 'ellipticals' } });
  check('condition and delivery category together → both written, one transaction', res.statusCode === 200 && db.st.writes.some((x) => /condition_enum/.test(x.t)) && catWrite(db) && db.st.sql.filter((s) => s === 'BEGIN').length === 1);
}
{
  const { db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { ...BASE, delivery_category: '' } });
  const w = catWrite(db);
  check("'' clears the delivery category (NULL)", w && w.params[0] === null);
}
{
  const { db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { ...BASE } });
  check('no delivery_category in the body → untouched', !catWrite(db) && db.st.writes.length === 1);
}
{
  const { res, db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { ...BASE, delivery_category: 'Big stuff' } });
  check('an unknown category → 400 naming the field, nothing written', res.statusCode === 400 && /delivery category/i.test(res.body.error) && db.st.writes.length === 0, JSON.stringify(res.body));
}
{
  const db = makeDb({ failWith: '23503' });
  const { res } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { ...BASE, delivery_category: 'treadmills' }, db });
  check('a category missing from the database (FK 23503) → 400 and rolled back', res.statusCode === 400 && db.st.sql.includes('ROLLBACK') && db.st.released === true, JSON.stringify(res.body));
  const other = makeDb({ failWith: '23503', constraint: 'fk_product_brand' });
  let threw = null;
  try { await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { ...BASE, delivery_category: 'treadmills' }, db: other }); } catch (e) { threw = e; }
  check('review M2: a different foreign key failing is not reported as an unknown category', threw && threw.constraint === 'fk_product_brand' && other.st.sql.includes('ROLLBACK') && other.st.released === true);
}
{
  const db = makeDb({ hasCat: false });
  const { res } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { ...BASE, delivery_category: 'treadmills' }, db });
  check('a category before 0021 → 409 naming the update, nothing written, client released', res.statusCode === 409 && /0021/.test(res.body.error) && db.st.writes.length === 0 && db.st.released === true, JSON.stringify(res.body));
  const db2 = makeDb({ hasCat: false });
  const r2 = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { ...BASE, delivery_category: '' }, db: db2 });
  check('…but a blank category before 0021 is ignored (edits still save, no 42703)', r2.res.statusCode === 200 && db2.st.writes.length === 1 && !/delivery_category/.test(db2.st.writes[0].t));
}
{
  const { res, db } = await call('PUT', ['ED', ['technician']], { query: { sku: 'TREAD' }, body: { delivery_category: 'treadmills' } });
  check('workshop login cannot change a delivery category (G17)', res.statusCode === 403 && db.st.writes.length === 0);
  const wk = await call('PUT', ['WK', ['workshop']], { query: { sku: 'TREAD' }, body: { delivery_category: 'treadmills' } });
  check('…nor the workshop kiosk', wk.res.statusCode === 403 && wk.db.st.writes.length === 0);
}

console.log('\nPOST /api/products (b: new products get a category)');
{
  const { res, db } = await call('POST', ['SF', ['staff']], { body: { sku: 'N1', brand: 'LF', name: 'Integrity Treadmill', stock: 0, price: 1, delivery_category: 'benches' } });
  const w = catWrite(db);
  check('a chosen category is saved as chosen', res.statusCode === 201 && w && w.params.includes('benches'), JSON.stringify(db.st.writes));
}
{
  const { res, db } = await call('POST', ['SF', ['staff']], { body: { sku: 'N2', brand: 'LF', name: 'Integrity Treadmill', stock: 0, price: 1 } });
  const w = catWrite(db);
  check('no category given → set from the name (Treadmill → treadmills)', res.statusCode === 201 && w && w.params.includes('treadmills'), JSON.stringify(db.st.writes));
  check('…in the same INSERT (one write)', db.st.writes.length === 1 && /^INSERT INTO product/.test(w.t));
}
{
  const { db } = await call('POST', ['SF', ['staff']], { body: { sku: 'N3', brand: 'LF', name: 'Integrity Treadmill', stock: 0, price: 1, delivery_category: '' } });
  const w = catWrite(db);
  check("'' (Not set) on create → still worked out from the name", w && w.params.includes('treadmills'));
}
{
  const { res, db } = await call('POST', ['SF', ['staff']], { body: { sku: 'N4', brand: 'GF', name: 'Studio package', stock: 0, price: 1 } });
  const w = catWrite(db);
  check('a name no rule matches → category left blank (NULL), product still created', res.statusCode === 201 && (!w || w.params.includes(null)));
}
{
  const { res, db } = await call('POST', ['SF', ['staff']], { body: { sku: 'N5', brand: 'LF', name: 'Treadmill', stock: 0, price: 1, condition: 'New' } });
  check('condition + worked-out category in one INSERT', res.statusCode === 201 && db.st.writes.length === 1 && db.st.writes[0].params.includes('New') && db.st.writes[0].params.includes('treadmills'), JSON.stringify(db.st.writes));
}
{
  const { res, db } = await call('POST', ['SF', ['staff']], { body: { sku: 'N6', brand: 'LF', name: 'Treadmill', stock: 0, price: 1, delivery_category: 'Big stuff' } });
  check('POST with an unknown category → 400, nothing written', res.statusCode === 400 && db.st.writes.length === 0);
}
{
  const db = makeDb({ hasCat: false });
  const { res } = await call('POST', ['SF', ['staff']], { body: { sku: 'N7', brand: 'LF', name: 'Treadmill', stock: 0, price: 1 }, db });
  check('before 0021: POST without a category creates exactly as before (no 42703)', res.statusCode === 201 && db.st.writes.length === 1 && !/delivery_category/.test(db.st.writes[0].t));
  const dbp = makeDb({ hasCat: false });
  const rp = await call('POST', ['SF', ['staff']], { body: { sku: 'N8', brand: 'LF', name: 'x', stock: 0, price: 1, delivery_category: 'benches' }, db: dbp });
  check('…POST with a category before 0021 → 409, nothing written', rp.res.statusCode === 409 && dbp.st.writes.length === 0);
}

{
  const db = makeDb({ failWith: '23503' });
  const { res } = await call('POST', ['SF', ['staff']], { body: { sku: 'N9', brand: 'LF', name: 'Integrity Treadmill', stock: 0, price: 1 }, db });
  check('review M1: a name-guessed category the database lacks never blocks creating the product (retried without it)', res.statusCode === 201 && db.st.writes.length === 1 && !/delivery_category/.test(db.st.writes[0].t), JSON.stringify(res.body));
  const db2 = makeDb({ failWith: '23503' });
  const r2 = await call('POST', ['SF', ['staff']], { body: { sku: 'N10', brand: 'LF', name: 'x', stock: 0, price: 1, delivery_category: 'benches' }, db: db2 });
  check('…but a category the user chose that the database lacks → 400, nothing written', r2.res.statusCode === 400 && /Unknown delivery category/.test(r2.res.body.error) && db2.st.writes.length === 0);
}

console.log('\nquote fallback (b)');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check('a set category is used as-is (not guessed)', same(categoryForQuote({ name: 'Flat Bench', delivery_category: 'treadmills' }), { key: 'treadmills', guessed: false }));
check('a blank category falls back to the name, marked guessed (Flat Bench → benches)', same(categoryForQuote({ name: 'Flat Bench', delivery_category: null }), { key: 'benches', guessed: true }));
check('no category and no rule match → null (quote keeps its treadmill-with-warning rule)', same(categoryForQuote({ name: 'Studio package', delivery_category: null }), { key: null, guessed: false }));
{
  const src = readFileSync(new URL('../lib/handlers/deliveryQuote.js', import.meta.url), 'utf8');
  check('the quote handler prices SKU lines through categoryForQuote', /categoryForQuote\(p\)/.test(src));
}

console.log('\nsafety');
{
  const src = readFileSync(new URL('../lib/products.js', import.meta.url), 'utf8');
  check('products handler never imports a website module', !/woo/i.test(src));
  const migs = readFileSync(new URL('../db/migrations/0021_delivery_rates.sql', import.meta.url), 'utf8');
  check('no new migration needed: product.delivery_category comes from 0021', /ALTER TABLE product ADD COLUMN IF NOT EXISTS delivery_category/.test(migs));
}

console.log(`\nops-delivery-category-edit smoke: ${passed} checks passed`);
