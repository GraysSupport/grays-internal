// scripts/ops-product-condition-smoke.mjs — offline smoke for P34 (owner approved 10 Dec 2026):
// every portal product can carry a condition (New / Reco / CS / AT / CCG / NA — the same enum as
// workorder lines), shown and edited on Products and used to pre-fill new workorder lines.
//
// Server side (lib/products.js):
//   - GET returns `condition` when migration 0020 is applied, and never names the column before it
//     (42703-safe on Production until the owner migrates).
//   - PUT / POST accept `condition` (validated; '' or null clears it). Leaving `condition` out of
//     the body never touches it. A condition sent before 0020 → 409, nothing written.
//   - Workshop logins still cannot change products (G17).
// The condition is never written to the website (no website module is imported here).
//
//   node scripts/ops-product-condition-smoke.mjs

import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p34-smoke-secret';
const { handleProducts } = await import('../lib/products.js');
const { PRODUCT_CONDITIONS, normaliseCondition } = await import('../lib/productCondition.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

function makeDb({ hasCol = true, rows } = {}) {
  const st = { sql: [], params: [], writes: [] };
  const data = rows || [
    { sku: 'TREAD', brand: 'LF', name: '95T', stock: 2, price: '4995', avg_cost: '1200', condition: 'CS' },
    { sku: 'BIKE', brand: 'LF', name: '95C', stock: 1, price: '1795', avg_cost: '400', condition: null },
  ];
  return {
    st,
    release() { st.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t); st.params.push(params);
      if (/p34:has-condition/.test(t)) return { rows: [{ has: hasCol }] };
      if (!hasCol && /\bcondition\b/i.test(t.replace(/\/\*.*?\*\//g, ''))) {
        const e = new Error('column "condition" does not exist'); e.code = '42703'; throw e;
      }
      if (/^(INSERT|UPDATE|DELETE)/i.test(t)) { st.writes.push({ t, params }); return { rows: [], rowCount: 1 }; }
      if (/^SELECT .* FROM product WHERE sku = \$1/i.test(t)) return { rows: data.filter((r) => r.sku === params[0]).map((r) => pick(r, t)) };
      if (/^SELECT .* FROM product/i.test(t)) return { rows: data.map((r) => pick(r, t)) };
      return { rows: [] };
    },
  };
}
function pick(r, sql) {
  const out = { sku: r.sku, brand: r.brand, name: r.name, stock: r.stock, price: r.price };
  if (/avg_cost/.test(sql)) out.avg_cost = r.avg_cost;
  if (/condition/.test(sql)) out.condition = r.condition;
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

console.log('condition values');
check('the six workorder-line codes, same order as condition_enum', JSON.stringify(PRODUCT_CONDITIONS) === JSON.stringify(['New', 'Reco', 'CS', 'AT', 'CCG', 'NA']));
check("normalise: '' / null / undefined → null (clear)", normaliseCondition('') === null && normaliseCondition(null) === null && normaliseCondition(undefined) === null);
check("normalise: ' cs ' → CS, 'reco' → Reco (case/space tolerant)", normaliseCondition(' cs ') === 'CS' && normaliseCondition('reco') === 'Reco');
check("normalise: 'Excellent' → throws (not a code)", (() => { try { normaliseCondition('Excellent'); return false; } catch (e) { return e.code === 'BAD_CONDITION'; } })());

console.log('\nGET /api/products');
{
  const { res, db } = await call('GET', ['SF', ['staff']]);
  check('after 0020: list includes condition', res.statusCode === 200 && res.body[0].condition === 'CS' && res.body[1].condition === null, JSON.stringify(res.body));
  check('…and never avg_cost for staff', !('avg_cost' in res.body[0]));
  check('…client released', db.st.released === true);
  const one = await call('GET', ['SF', ['staff']], { query: { sku: 'TREAD' } });
  check('single product includes condition', one.res.body.condition === 'CS');
}
{
  const db = makeDb({ hasCol: false });
  const { res } = await call('GET', ['GS', ['superadmin']], { db });
  check('before 0020: list still loads (no 42703), no condition key', res.statusCode === 200 && res.body.length === 2 && !('condition' in res.body[0]), JSON.stringify(res.body));
}

console.log('\nPUT /api/products?sku=');
{
  const body = { name: '95T', brand: 'LF', stock: 2, price: 4995, condition: 'AT' };
  const { res, db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body });
  const cw = db.st.writes.find((w) => /condition/.test(w.t));
  check('staff can set the condition', res.statusCode === 200 && cw && cw.params.includes('AT') && cw.params.includes('TREAD'), JSON.stringify(db.st.writes));
  check('…both updates in one transaction (BEGIN … COMMIT), client released', db.st.sql.includes('BEGIN') && db.st.sql.at(-1) === 'COMMIT' && db.st.released === true);
  check('…the usual fields are still saved', db.st.writes.some((w) => /^UPDATE product SET name=\$1, brand=\$2, stock=\$3, price=\$4 WHERE sku=\$5/.test(w.t)));
}
{
  const { db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { name: '95T', brand: 'LF', stock: 2, price: 4995, condition: '' } });
  const cw = db.st.writes.find((w) => /condition/.test(w.t));
  check("'' clears the condition (NULL)", cw && cw.params[0] === null);
}
{
  const { db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { name: '95T', brand: 'LF', stock: 2, price: 4995 } });
  check('no condition in the body → condition untouched', !db.st.writes.some((w) => /condition/.test(w.t)) && db.st.writes.length === 1);
}
{
  const { res, db } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { name: '95T', brand: 'LF', stock: 2, price: 4995, condition: 'Excellent' } });
  check('an unknown condition → 400, nothing written', res.statusCode === 400 && /condition/i.test(res.body.error) && db.st.writes.length === 0, JSON.stringify(res.body));
}
{
  const db = makeDb({ hasCol: false });
  const { res } = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { name: '95T', brand: 'LF', stock: 2, price: 4995, condition: 'CS' }, db });
  check('a condition before 0020 → 409 naming the update, nothing written, client released', res.statusCode === 409 && /0020/.test(res.body.error) && db.st.writes.length === 0 && db.st.released === true, JSON.stringify(res.body));
  const dbp = makeDb({ hasCol: false });
  const rp = await call('POST', ['SF', ['staff']], { body: { sku: 'N3', brand: 'LF', name: 'x', stock: 0, price: 1, condition: 'New' }, db: dbp });
  check('POST with a condition before 0020 → 409 too, nothing written', rp.res.statusCode === 409 && dbp.st.writes.length === 0);
  const db2 = makeDb({ hasCol: false });
  const r2 = await call('PUT', ['SF', ['staff']], { query: { sku: 'TREAD' }, body: { name: '95T', brand: 'LF', stock: 2, price: 4995, condition: '' }, db: db2 });
  check('…but a blank condition before 0020 is ignored (edits still save, no 42703)', r2.res.statusCode === 200 && db2.st.writes.length === 1 && !/condition/.test(db2.st.writes[0].t));
}
{
  const { res, db } = await call('PUT', ['ED', ['technician']], { query: { sku: 'TREAD' }, body: { condition: 'CS' } });
  check('workshop login cannot change a condition (G17)', res.statusCode === 403 && db.st.writes.length === 0);
}

console.log('\nPOST /api/products');
{
  const { res, db } = await call('POST', ['SF', ['staff']], { body: { sku: 'NEW1', brand: 'LF', name: 'x', stock: 0, price: 1, condition: 'New' } });
  check('a new product can be created with a condition', res.statusCode === 201 && db.st.writes.some((w) => /condition/.test(w.t) && w.params.includes('New')), JSON.stringify(db.st.writes));
  const plain = await call('POST', ['SF', ['staff']], { body: { sku: 'NEW2', brand: 'LF', name: 'x', stock: 0, price: 1 } });
  check('…and without one, exactly as before', plain.res.statusCode === 201 && plain.db.st.writes.length === 1 && !/condition/.test(plain.db.st.writes[0].t));
}

console.log('\nmigration 0020');
{
  const up = readFileSync(new URL('../db/migrations/0020_product_condition.sql', import.meta.url), 'utf8');
  const down = readFileSync(new URL('../db/migrations/0020_product_condition_down.sql', import.meta.url), 'utf8');
  const code = (s) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  check('up: nullable product.condition reusing condition_enum, IF NOT EXISTS', /ALTER TABLE product ADD COLUMN IF NOT EXISTS condition condition_enum\b/i.test(code(up)) && !/NOT NULL/i.test(code(up)));
  check('up: no data load (the owner approves the sheet first)', !/UPDATE|INSERT/i.test(code(up)));
  check('down: drops only that column, IF EXISTS', /ALTER TABLE product DROP COLUMN IF EXISTS condition\b/i.test(code(down)) && !/DROP TYPE/i.test(code(down)));
  const src = readFileSync(new URL('../lib/products.js', import.meta.url), 'utf8');
  check('products handler never imports a website module (condition is never sent to the website)', !/woo/i.test(src));
}

console.log(`\nops-product-condition smoke: ${passed} checks passed`);
