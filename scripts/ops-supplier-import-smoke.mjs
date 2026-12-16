// scripts/ops-supplier-import-smoke.mjs — offline smoke for P36 (owner approved 14 Dec 2026): supplier
// stock import on the Brand New tab. Excel/CSV upload → choose supplier → rows matched on supplier_code →
// PREVIEW (old → new, unknown codes) → nothing saves until Apply → every change logged.
//
//   POST /api/brand-new?resource=import-preview  { supplier, rows: [{ code, stock, line }] }
//   POST /api/brand-new?resource=import-apply    { supplier, rows, file_name, expected: [{ sku, old }] }
//
// Portal only: supplier_products.supplier_stock changes; product.stock (our warehouse) and the website
// never do. Apply re-plans inside a locked transaction and refuses (409) if anything changed since the
// preview. Needs migration 0025 (supplier_products) for preview and 0026 (supplier_stock_log) for apply.
//
//   node scripts/ops-supplier-import-smoke.mjs

import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p36-smoke-secret';
const { planImport, MAX_IMPORT_ROWS } = await import('../lib/supplierImport.js');
const { handleBrandNew } = await import('../lib/brandNew.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

const DB_ROWS = [
  { sku: 'MSLBPL06', name: 'MasterKraft Reverse Hyper', supplier_code: 'RH-01', supplier_stock: 4 },
  { sku: 'MSLBSE03', name: 'MasterKraft Seated Leg Press', supplier_code: 'LP-03', supplier_stock: null },
  { sku: 'MSWBB04', name: 'MasterKraft Flat Bench', supplier_code: 'fb-04', supplier_stock: 7 },
];
const FILE = [
  { code: 'RH-01', stock: '6', line: 2 },        // change 4 → 6
  { code: 'lp-03', stock: '2', line: 3 },        // change — → 2 (case-insensitive match)
  { code: 'FB-04', stock: '7', line: 4 },        // unchanged
  { code: 'ZZ-99', stock: '3', line: 5 },        // unknown code
  { code: 'BAD', stock: 'ten', line: 6 },        // invalid stock
  { code: '', stock: '5', line: 7 },             // blank code → skipped (not an error)
];

console.log('planImport (pure)');
{
  const p = planImport(FILE, DB_ROWS);
  check('changes: old → new for matched codes whose stock differs', p.changes.length === 2 && p.changes.find((c) => c.sku === 'MSLBPL06').old === 4 && p.changes.find((c) => c.sku === 'MSLBPL06').new === 6 && p.changes.find((c) => c.sku === 'MSLBSE03').old === null, JSON.stringify(p.changes));
  check('codes match case-insensitively and trimmed', p.changes.some((c) => c.sku === 'MSLBSE03'));
  check('unchanged counted, not listed as a change', p.unchanged === 1);
  check('unknown codes listed with their line', p.unknown.length === 1 && p.unknown[0].code === 'ZZ-99' && p.unknown[0].line === 5);
  check('invalid stock listed (never saved)', p.invalid.length === 1 && p.invalid[0].code === 'BAD');
  check('blank codes skipped quietly', p.blank === 1);
  const dup = planImport([{ code: 'RH-01', stock: '6', line: 2 }, { code: 'rh-01', stock: '9', line: 3 }], DB_ROWS);
  check('a code twice in the file → both lines flagged, neither applied', dup.duplicates.length === 1 && dup.duplicates[0].lines.join(',') === '2,3' && dup.changes.length === 0, JSON.stringify(dup));
  check('stock accepts "1,234" and "5.0"? — only plain whole numbers (5) and "1,234" (thousands) are accepted', planImport([{ code: 'RH-01', stock: '1,234', line: 2 }], DB_ROWS).changes[0]?.new === 1234 && planImport([{ code: 'RH-01', stock: '5.5', line: 2 }], DB_ROWS).invalid.length === 1);
  const amb = planImport([{ code: 'rh-01', stock: '9', line: 2 }], [...DB_ROWS, { sku: 'X2', name: 'Other', supplier_code: 'rh-01', supplier_stock: 1 }]);
  check('review I1: two products whose codes differ only by case → ambiguous, never applied', amb.ambiguous.length === 1 && amb.ambiguous[0].skus.join(',') === 'MSLBPL06,X2' && amb.changes.length === 0, JSON.stringify(amb));
  check('review m: "5.0" / "5.00" (Google Sheets / LibreOffice exports) → 5', planImport([{ code: 'RH-01', stock: '5.0', line: 2 }], DB_ROWS).changes[0]?.new === 5 && planImport([{ code: 'RH-01', stock: '5.00', line: 2 }], DB_ROWS).changes[0]?.new === 5);
  const bs = planImport([{ code: 'RH-01', stock: ' ', line: 2 }], DB_ROWS);
  check('review m: a blank stock cell is skipped and counted on its own (never 0, never "invalid")', bs.blankStock.length === 1 && bs.invalid.length === 0 && bs.changes.length === 0);
  check('products on this supplier that the file does not mention are left alone (counted)', p.notInFile === 0 && planImport([{ code: 'RH-01', stock: '6', line: 2 }], DB_ROWS).notInFile === 2);
}

function makeDb({ ready = true, logReady = true, rows = DB_ROWS } = {}) {
  const st = { sql: [], writes: [], logs: [] };
  let current = rows.map((r) => ({ ...r }));
  return {
    st,
    setStock(sku, v) { current = current.map((r) => (r.sku === sku ? { ...r, supplier_stock: v } : r)); },
    release() { st.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/p35:ready/.test(t)) return { rows: [{ ready }] };
      if (/p36:log-ready/.test(t)) return { rows: [{ ready: logReady }] };
      if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(t)) return { rows: [] };
      if (/p36:supplier-rows/.test(t)) return { rows: current.map((r) => ({ ...r })) };
      if (/^UPDATE supplier_products/i.test(t)) { st.writes.push({ t, params }); return { rows: [], rowCount: 1 }; }
      if (/^INSERT INTO supplier_stock_log/i.test(t)) { if (!/'import'/.test(t)) throw new Error('log source must be import'); st.logs.push(params); return { rows: [], rowCount: 1 }; }
      if (/^(INSERT|UPDATE|DELETE)/i.test(t)) throw new Error(`unexpected write: ${t.slice(0, 60)}`);
      return { rows: [] };
    },
  };
}
async function call(resource, who, body, db = makeDb(), method = 'POST') {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  await handleBrandNew({ method, query: { resource }, body, headers: who ? { authorization: bearer(...who) } : {} }, res, { getClient: async () => db });
  return { res, db };
}
const STAFF = ['SF', ['staff']];

console.log('\nPOST ?resource=import-preview');
{
  const { res, db } = await call('import-preview', STAFF, { supplier: 'MasterKraft', rows: FILE });
  check('preview returns the plan and writes NOTHING', res.statusCode === 200 && res.body.changes.length === 2 && db.st.writes.length === 0 && db.st.logs.length === 0, JSON.stringify(res.body));
  check('…reads only that supplier\'s rows (supplier is a parameter), in a stable order', db.st.sql.some((s) => /p36:supplier-rows/.test(s) && /ORDER BY s\.sku/.test(s)));
  check('…client released', db.st.released === true);
  const canon = await call('import-preview', STAFF, { supplier: 'masterkraft', rows: FILE });
  check('supplier spelling is canonical (masterkraft → MasterKraft)', canon.res.body.supplier === 'MasterKraft');
}
{
  const r1 = await call('import-preview', STAFF, { supplier: '', rows: FILE });
  const r2 = await call('import-preview', STAFF, { supplier: 'MasterKraft', rows: [] });
  const r3 = await call('import-preview', STAFF, { supplier: 'MasterKraft', rows: Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => ({ code: `C${i}`, stock: '1', line: i + 2 })) });
  check('no supplier / no rows / too many rows → 400 before any database work', r1.res.statusCode === 400 && r2.res.statusCode === 400 && r3.res.statusCode === 400 && r1.db.st.sql.length === 0);
  const pre = await call('import-preview', STAFF, { supplier: 'MasterKraft', rows: FILE }, makeDb({ ready: false }));
  check('before 0025 → 409', pre.res.statusCode === 409 && /0025/.test(pre.res.body.error));
  const wk = await call('import-preview', ['WK', ['workshop']], { supplier: 'MasterKraft', rows: FILE });
  check('workshop logins → 403 (G17)', wk.res.statusCode === 403);
  const get = await call('import-preview', STAFF, {}, makeDb(), 'GET');
  check('import resources are POST only', get.res.statusCode === 405);
}

const stockWrites = (db) => db.st.writes.filter((w) => /p36:apply/.test(w.t)); // P46: the confirm stamp is a separate, date-only UPDATE
console.log('\nPOST ?resource=import-apply');
const EXPECTED = [{ sku: 'MSLBPL06', old: 4, new: 6 }, { sku: 'MSLBSE03', old: null, new: 2 }];
{
  const { res, db } = await call('import-apply', STAFF, { supplier: 'MasterKraft', rows: FILE, file_name: 'mk-stock-dec.xlsx', expected: EXPECTED });
  check('applies exactly the previewed changes, in one transaction', res.statusCode === 200 && res.body.applied === 2 && db.st.sql.includes('BEGIN') && db.st.sql.at(-1) === 'COMMIT', JSON.stringify(res.body));
  check('review I2: ONE batched update + ONE batched log insert for the whole file (not two per row)', stockWrites(db).length === 1 && db.st.logs.length === 1 && /unnest\(\$1::varchar\[\], \$2::int\[\]\)/.test(stockWrites(db)[0].t));
  check('…the update carries exactly the two changed SKUs and their new stock', JSON.stringify(stockWrites(db)[0].params[0]) === JSON.stringify(['MSLBPL06', 'MSLBSE03']) && JSON.stringify(stockWrites(db)[0].params[1]) === JSON.stringify([6, 2]));
  // P46: re-stated figures are stamped confirmed (date only; stock untouched; not logged).
  const confirm = db.st.writes.filter((w) => /p46:confirm/.test(w.t));
  check('P46: unchanged figures are stamped "confirmed" in the same transaction (last_supplier_update only)', res.body.confirmed === res.body.unchanged && (res.body.unchanged === 0 ? confirm.length === 0 : confirm.length === 1 && /SET last_supplier_update = now\(\)/.test(confirm[0].t) && !/supplier_stock =/.test(confirm[0].t)), JSON.stringify({ body: res.body, confirm: confirm.map((w) => w.params) }));
  check('…rows locked while re-checking (FOR UPDATE)', db.st.sql.some((s) => /p36:supplier-rows/.test(s) && /FOR UPDATE/.test(s)));
  check('…supplier stock + last update stamped; product (our stock) never touched', /SET supplier_stock = v\.stock, last_supplier_update = now\(\)/.test(db.st.writes[0].t) && !db.st.sql.some((s) => /UPDATE product\b/i.test(s)));
  const lp = db.st.logs[0];
  check('…every change logged (supplier, file, who + per row sku, code, old, new; source import)', lp[0] === 'MasterKraft' && lp[1] === 'mk-stock-dec.xlsx' && lp[2] === 'SF' && JSON.stringify(lp[3]) === JSON.stringify(['MSLBPL06', 'MSLBSE03']) && JSON.stringify(lp[5]) === JSON.stringify([4, null]) && JSON.stringify(lp[6]) === JSON.stringify([6, 2]));
  check('…unknown / invalid / unchanged rows are not written', !db.st.writes[0].params[0].includes('MSWBB04') && !db.st.writes[0].params[0].includes('ZZ-99'));
}
{
  const db = makeDb();
  db.setStock('MSLBPL06', 5); // someone changed it after the preview
  const { res } = await call('import-apply', STAFF, { supplier: 'MasterKraft', rows: FILE, file_name: 'x.csv', expected: EXPECTED }, db);
  check('stock changed since the preview → 409 "preview again", nothing written, rolled back', res.statusCode === 409 && /preview again/i.test(res.body.error) && db.st.writes.length === 0 && db.st.logs.length === 0 && db.st.sql.includes('ROLLBACK'));
  const nox = await call('import-apply', STAFF, { supplier: 'MasterKraft', rows: FILE, file_name: 'x.csv' });
  check('apply without the previewed list → 400 (preview first)', nox.res.statusCode === 400);
  const nolog = await call('import-apply', STAFF, { supplier: 'MasterKraft', rows: FILE, file_name: 'x.csv', expected: EXPECTED }, makeDb({ logReady: false }));
  check('before 0026 (no change log yet) → 409, nothing written', nolog.res.statusCode === 409 && /0026/.test(nolog.res.body.error) && nolog.db.st.writes.length === 0);
  const confirmOnly = await call('import-apply', STAFF, { supplier: 'MasterKraft', rows: [{ code: 'FB-04', stock: '7', line: 2 }], file_name: 'x.csv', expected: [] }, makeDb({ logReady: false }));
  check('review m3 (P46): confirming unchanged figures works before 0026 (no change log needed)', confirmOnly.res.statusCode === 200 && confirmOnly.res.body.applied === 0 && stockWrites(confirmOnly.db).length === 0, JSON.stringify(confirmOnly.res.body));
  const none = await call('import-apply', STAFF, { supplier: 'MasterKraft', rows: [{ code: 'FB-04', stock: '7', line: 2 }], file_name: 'x.csv', expected: [] });
  check('nothing to change → 200 applied 0, no stock written or logged (P46: the re-stated figure is only stamped confirmed)', none.res.statusCode === 200 && none.res.body.applied === 0 && stockWrites(none.db).length === 0 && none.db.st.logs.length === 0 && none.res.body.confirmed === none.res.body.unchanged, JSON.stringify(none.res.body));
}

console.log('\nmigration 0026 + safety');
{
  const up = readFileSync(new URL('../db/migrations/0026_supplier_stock_log.sql', import.meta.url), 'utf8');
  const down = readFileSync(new URL('../db/migrations/0026_supplier_stock_log_down.sql', import.meta.url), 'utf8');
  const code = (s) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  check('up: supplier_stock_log, IF NOT EXISTS, source import|edit', /CREATE TABLE IF NOT EXISTS supplier_stock_log/i.test(code(up)) && /CHECK \(source IN \('import', 'edit'\)\)/i.test(code(up)));
  check('up: no data load, no change to product or supplier_products', !/\bINSERT INTO\b|\bUPDATE\s+\w+\s+SET\b|ALTER TABLE (product|supplier_products)/i.test(code(up)));
  check('down: drops only supplier_stock_log', /DROP TABLE IF EXISTS supplier_stock_log\b/i.test(code(down)) && !/supplier_products|DROP TABLE IF EXISTS product\b/i.test(code(down)));
  const src = readFileSync(new URL('../lib/supplierImport.js', import.meta.url), 'utf8');
  check('import module never imports a website module', !/woo/i.test(src));
}

console.log(`\nops-supplier-import smoke: ${passed} checks passed`);
