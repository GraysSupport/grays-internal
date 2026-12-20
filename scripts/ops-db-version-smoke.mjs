// scripts/ops-db-version-smoke.mjs — offline smoke for P51 (owner approved 16 Dec 2026): a "Database version
// NNNN · code expects NNNN" line for the superadmin on Settings.
//
//   - GET /api/system?resource=db-version (one segment) → { database, code_expects, behind, missing, extra }.
//   - "database" = the highest migration recorded in schema_migrations; "code_expects" = the highest
//     migration bundled with this build (lib/migrationVersions.js, pinned to db/migrations below).
//   - behind = the code expects a migration the database hasn't got (the screen shows it red).
//   - Superadmin only, re-checked on the server from the signed login (others 403, no login 401).
//   - Read-only: one SELECT; no migration.
//
//   node scripts/ops-db-version-smoke.mjs

import { readdirSync, readFileSync } from 'node:fs';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p51-smoke-secret';
const jwt = (await import('jsonwebtoken')).default;
const { BUNDLED_MIGRATIONS, KNOWN_UNRECORDED } = await import('../lib/migrationVersions.js');
const { dbVersionReport, handleSystem } = await import('../lib/systemInfo.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('bundled migrations');
{
  // Review m2: the same filter as the runner (db/migrate.js migrationFiles) — every .sql that isn't _down.
  const files = readdirSync(new URL('../db/migrations/', import.meta.url))
    .filter((f) => f.endsWith('.sql') && !f.endsWith('_down.sql'))
    .map((f) => f.replace(/\.sql$/, ''))
    .sort();
  const notListed = files.filter((f) => !BUNDLED_MIGRATIONS.includes(f));
  const noFile = BUNDLED_MIGRATIONS.filter((v) => !files.includes(v));
  check('lib/migrationVersions.js lists exactly the up-migrations in db/migrations (add yours there too)',
    !notListed.length && !noFile.length && BUNDLED_MIGRATIONS.length === files.length,
    `\n    in db/migrations but not listed: ${notListed.join(', ') || '—'}\n    listed but no file: ${noFile.join(', ') || '—'}`);
  check('every bundled migration is numbered NNNN_…', BUNDLED_MIGRATIONS.every((v) => /^\d{4}_/.test(v)));
  check('KNOWN_UNRECORDED is only the four hand-applied dev ones, and all are bundled', KNOWN_UNRECORDED.length === 4 && KNOWN_UNRECORDED.every((v) => BUNDLED_MIGRATIONS.includes(v)));
}

console.log('\nthe report');
{
  const code = ['0001_a', '0002_b', '0003_c'];
  const R = (applied, bundled = code, known = []) => dbVersionReport(applied, bundled, known);
  const same = R(['0001_a', '0002_b', '0003_c']);
  check('same → database 0003, code expects 0003, not behind', same.database === '0003' && same.code_expects === '0003' && same.behind === false && same.missing.length === 0);
  const ahead = R(['0001_a', '0002_b']);
  check('code ahead → behind, the missing migration named', ahead.behind === true && ahead.database === '0002' && ahead.code_expects === '0003' && ahead.missing.join() === '0003_c');
  const gap = R(['0001_a', '0003_c']);
  check('review I1: a skipped migration below the top (e.g. 0028 after 0029 was applied) is RED', gap.behind === true && gap.database === '0003' && gap.missing.join() === '0002_b');
  const known = R(['0001_a', '0003_c'], code, ['0002_b']);
  check('…unless it is on the KNOWN_UNRECORDED allowlist → amber note, not red', known.behind === false && known.unrecorded.join() === '0002_b' && !known.missing.length);
  const twins = R(['0001_a', '0002_b', '0003_c', '0004_x'], [...code, '0004_x', '0004_y']);
  check('review I1: two parallel 0004s, only one applied → the other is red', twins.behind === true && twins.missing.join() === '0004_y');
  const manual = R(['0001_a', '0002_b', '0003_c', 'manual_fix']);
  check('review I1: an unnumbered ledger row never becomes the version (still 0003) and is listed as extra', manual.database === '0003' && manual.behind === false && manual.extra.join() === 'manual_fix');
  const big = R(['0001_a', '0002_b', '0003_c', '0030_pilot'], [...code, '0004_d']);
  check('review I1: a higher test-only migration does not hide a real missing one', big.behind === true && big.missing.join() === '0004_d' && big.database === '0030');
  const extra = R(['0001_a', '0002_b', '0003_c', '0004_pilot']);
  check('database ahead of the code (e.g. a pilot branch migration) → not behind, listed as extra', extra.behind === false && extra.database === '0004' && extra.extra.join() === '0004_pilot');
  const none = R([]);
  check('no ledger rows → database "none", behind', none.database === null && none.behind === true);
}

console.log('\nreal ledgers (read 17 Dec 2026, read-only)');
{
  const prod = '0001_podium,0002_lead_lost_reason,0003_customer_type,0004_delivery_type,0005_product_lots,0006_user_roles_granted_by_fk,0007_delivery_board_notes,0008_delivery_run_order,0009_lot_checklists,0010_dispatch_evidence,0011_free_weights,0012_status_options,0013_lot_photos,0014_woo_stock_outbox,0015_woo_outbox_claimed_at,0016_woo_outbox_kind,0017_woo_outbox_collection,0018_ecom_auto_ticked,0019_woo_outbox_item_id,0020_product_condition,0021_delivery_rates,0023_to_be_booked_popup,0024_delivery_postcode,0025_supplier_products,0026_supplier_stock_log,0027_customer_state_postcode'.split(',');
  const dev = '0001_podium,0003_customer_type,0004_delivery_type,0005_product_lots,0009_lot_checklists,0010_dispatch_evidence,0011_free_weights,0012_status_options,0013_lot_photos,0014_woo_stock_outbox,0015_woo_outbox_claimed_at,0016_woo_outbox_kind,0017_woo_outbox_collection,0018_ecom_auto_ticked,0019_woo_outbox_item_id,0020_product_condition,0021_delivery_rates,0022_sms_pilot,0023_to_be_booked_popup,0024_delivery_postcode,0025_supplier_products,0026_supplier_stock_log,0027_customer_state_postcode'.split(',');
  // the build as of 17 Dec 2026 (before the texting pilot #160 bundled 0022)
  const code = BUNDLED_MIGRATIONS.filter((v) => v <= '0027_~' && v !== '0022_sms_pilot');
  const p = dbVersionReport(prod, code);
  check('Production: 0027 · code expects 0027, up to date, nothing unrecorded or extra', p.database === '0027' && p.code_expects === '0027' && !p.behind && !p.unrecorded.length && !p.extra.length);
  const d = dbVersionReport(dev, code);
  check('Neon dev: not behind; 0002/0006/0007/0008 unrecorded; 0022 (pilot) extra', !d.behind && d.unrecorded.map((v) => v.slice(0, 4)).join() === '0002,0006,0007,0008' && d.extra.join() === '0022_sms_pilot');
  check('Production one update short (e.g. before 0027 was applied) → red, naming it', dbVersionReport(prod.slice(0, -1), code).missing.join() === '0027_customer_state_postcode');
  // #160 merged: the code now expects 0022 too. Production stays red, naming 0022, until 0022 is run at merge;
  // Neon dev (which already has it) is no longer 'extra'.
  const withPilot = BUNDLED_MIGRATIONS.filter((v) => v <= '0027_~');
  check('pilot bundled: 0022_sms_pilot is in BUNDLED_MIGRATIONS', withPilot.includes('0022_sms_pilot'));
  check('pilot bundled: Production without 0022 → red, naming only 0022', dbVersionReport(prod, withPilot).missing.join() === '0022_sms_pilot');
  const dp = dbVersionReport(dev, withPilot);
  check('pilot bundled: Neon dev → not behind, nothing extra', !dp.behind && !dp.extra.length);
}

function fakeClient({ rows, throwCode } = {}) {
  const c = { sql: [], released: false, async query(t) { c.sql.push(t); if (throwCode) { const e = new Error('x'); e.code = throwCode; throw e; } return { rows: rows.map((version) => ({ version })) }; }, release() { c.released = true; } };
  return c;
}
async function call(auth, { method = 'GET', resource = 'db-version', client = fakeClient({ rows: BUNDLED_MIGRATIONS }) } = {}) {
  const res = { statusCode: 200, payload: null, headers: {} };
  res.status = (s) => { res.statusCode = s; return res; };
  res.json = (p) => { res.payload = p; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  await handleSystem({ method, query: { resource }, headers: auth ? { authorization: auth } : {} }, res, { getClient: async () => client });
  return { res, client };
}
const tok = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

console.log('\nAPI — GET /api/system?resource=db-version');
{
  let r = await call(null);
  check('no login → 401, no query', r.res.statusCode === 401 && r.client.sql.length === 0);
  r = await call(tok('GM', ['admin', 'staff']));
  check('admin / staff → 403 (superadmin only, from the signed login)', r.res.statusCode === 403 && r.client.sql.length === 0);
  r = await call(tok('TE', ['technician']));
  check('workshop → 403', r.res.statusCode === 403);
  r = await call(tok('GS', ['superadmin']), { method: 'POST' });
  check('POST → 405', r.res.statusCode === 405);
  r = await call(tok('GS', ['superadmin']), { resource: 'other' });
  check('unknown resource → 400', r.res.statusCode === 400);
  r = await call(tok('GS', ['superadmin']));
  const latest = BUNDLED_MIGRATIONS[BUNDLED_MIGRATIONS.length - 1].slice(0, 4);
  check('superadmin → database + code_expects, not behind when all are applied', r.res.statusCode === 200 && r.res.payload.database === latest && r.res.payload.code_expects === latest && r.res.payload.behind === false, JSON.stringify(r.res.payload));
  check('…one read-only SELECT on schema_migrations, connection released', r.client.sql.length === 1 && /^\s*SELECT version FROM schema_migrations/i.test(r.client.sql[0]) && r.client.released);
  r = await call(tok('GS', ['superadmin']), { client: fakeClient({ rows: BUNDLED_MIGRATIONS.slice(0, -1) }) });
  check('superadmin, one migration not applied → behind with its name', r.res.payload.behind === true && r.res.payload.missing.join() === BUNDLED_MIGRATIONS[BUNDLED_MIGRATIONS.length - 1]);
  r = await call(tok('GS', ['superadmin']), { client: fakeClient({ rows: [], throwCode: '42P01' }) });
  check('no schema_migrations table (42P01) → database none, behind, no crash', r.res.statusCode === 200 && r.res.payload.database === null && r.res.payload.behind === true && r.client.released);
}

console.log('\nwiring');
{
  const router = readFileSync(new URL('../api/[...path].js', import.meta.url), 'utf8');
  check("routed through the catch-all as one segment: case 'system'", /case 'system':\s*\n\s*return handleSystem\(/.test(router));
  const src = readFileSync(new URL('../lib/systemInfo.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  check('read-only: no INSERT / UPDATE / DELETE / ALTER in lib/systemInfo.js', !/\b(INSERT|UPDATE|DELETE|ALTER|CREATE)\b/.test(src));
}

console.log(`\nops-db-version smoke: ${passed} checks passed`);
