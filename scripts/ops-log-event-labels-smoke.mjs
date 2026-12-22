// scripts/ops-log-event-labels-smoke.mjs — P6 (owner-approved 8 Dec 2026).
//
// Bug: lib/handlers/delivery.js logged event_type 'DELIVERY_CREATED' when a delivery was
// created straight through POST /api/delivery with any status other than "Booked for
// Delivery". The database enum workorder_log_event has no such label (it has
// DELIVERY_ORDER_CREATED), so Postgres would answer 22P02 and roll the whole create back.
// Latent (no screen calls that path today) but a trap for the next feature that does.
//
// Two guards: (1) the handler logs DELIVERY_ORDER_CREATED on that path; (2) every literal
// event_type in lib/ and api/ is a real enum label, so a new typo fails CI, not prod.
//
//   node scripts/ops-log-event-labels-smoke.mjs

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p6_smoke_secret';
const jwt = (await import('jsonwebtoken')).default;
const deliveryHandler = (await import('../lib/handlers/delivery.js')).default;

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

// enum workorder_log_event, read from the production database (read only) on 8 Dec 2026.
const LOG_EVENT_LABELS = new Set([
  'WORKORDER_CREATED', 'WORKORDER_STATUS_CHANGED', 'ITEM_IN_WORKSHOP', 'ITEM_STATUS_CHANGED',
  'ITEM_COMPLETED', 'WORKORDER_COMPLETED', 'DELIVERY_ORDER_CREATED', 'DELIVERY_BOOKED',
  'ORDER_DISPATCHED', 'PAYMENT_UPDATED', 'NOTE_ADDED', 'ITEM_ADDED', 'ITEM_REMOVED',
  'WORKORDER_FLAG_CHANGED', 'WORKORDER_REOPENED', 'WEBSITE_STOCK_SYNC',
  'ITEM_BACKORDERED', 'BACKORDER_ALLOCATED', // P62, migration 0029
]);

const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;
function fakeRes() {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  res.setHeader = (k, v) => { res.headers[k] = v; };
  return res;
}

console.log('P6 workorder log labels — no DB, no network\n');

console.log('POST /api/delivery straight to To Be Booked:');
for (const status of [undefined, 'To Be Booked']) {
  const db = {
    sql: [], params: [], release() {},
    async query(text, params) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      db.sql.push(t); db.params.push(params);
      if (/FROM workorder WHERE workorder_id = \$1 FOR UPDATE/i.test(t)) return { rows: [{ status: 'Completed' }] };
      if (/^INSERT INTO delivery/i.test(t)) return { rows: [{ delivery_id: 9, workorder_id: 41, delivery_status: 'To Be Booked' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  };
  const res = fakeRes();
  await deliveryHandler({
    method: 'POST', query: {}, url: '/api/delivery',
    headers: { authorization: bearer('LG', ['logistics']), 'x-user-id': 'LG' },
    body: { invoice_id: 'INV-41', customer_id: 7, delivery_state: 'VIC', workorder_id: 41, ...(status ? { delivery_status: status } : {}) },
  }, res, [], { getClient: async () => db });
  const logged = db.sql.map((s, i) => (/INSERT INTO workorder_logs/i.test(s) ? db.params[i] : null)).filter(Boolean).flat();
  check(`status ${status ?? '(none)'}: the create succeeds`, res.statusCode < 400, `${res.statusCode} ${JSON.stringify(res.body)}`);
  check(`status ${status ?? '(none)'}: logs DELIVERY_ORDER_CREATED`, logged.includes('DELIVERY_ORDER_CREATED'), JSON.stringify(logged));
  check(`status ${status ?? '(none)'}: never logs the non-existent DELIVERY_CREATED`, !logged.includes('DELIVERY_CREATED'));
}

console.log('\nevery literal event_type in lib/ and api/ is a real enum label:');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(m?js)$/.test(f)) out.push(p);
  }
  return out;
}
// Labels added by later migrations (ALTER TYPE workorder_log_event ADD VALUE ...) join the
// known set automatically, so the hardcoded list cannot drift into a false red.
for (const f of readdirSync(join(ROOT, 'db', 'migrations'))) {
  if (!f.endsWith('.sql') || f.endsWith('_down.sql')) continue;
  const sql = readFileSync(join(ROOT, 'db', 'migrations', f), 'utf8');
  for (const m of sql.matchAll(/ALTER TYPE\s+workorder_log_event\s+ADD VALUE(?:\s+IF NOT EXISTS)?\s+'([^']+)'/gi)) LOG_EVENT_LABELS.add(m[1]);
}

// Two nets, any quote style (' " `):
//  (1) every `event_type: <literal>` object key, including both arms of a ternary, any case;
//  (2) in any file that writes workorder_logs, every quoted ALL-CAPS token shaped like a log
//      event (SQL VALUES literals and parameter arrays, e.g. 'NOTE_ADDED', 'WEBSITE_STOCK_SYNC').
const EVENTISH = /^(WORKORDER|ITEM|DELIVERY|ORDER|PAYMENT|NOTE|WEBSITE)_[A-Z0-9_]+$/;
const found = [];
for (const file of [...walk(join(ROOT, 'lib')), ...walk(join(ROOT, 'api'))]) {
  const src = readFileSync(file, 'utf8');
  const rel = file.slice(ROOT.length + 1);
  for (const m of src.matchAll(/event_type:\s*([^,}\n]+)/g)) {
    for (const q of m[1].matchAll(/['"`]([A-Za-z0-9_]+)['"`]/g)) found.push([rel, q[1]]);
  }
  if (/workorder_logs/.test(src)) {
    for (const q of src.matchAll(/['"`]([A-Z][A-Z0-9_]{3,})['"`]/g)) if (EVENTISH.test(q[1])) found.push([rel, q[1]]);
  }
}
check('the scan found the known call sites', found.length >= 10, String(found.length));
check('the scan sees SQL-literal labels (NOTE_ADDED in a VALUES list)', found.some(([f, l]) => l === 'NOTE_ADDED' && !/handlers/.test(f)));
check('the scan sees parameter-array labels (WEBSITE_STOCK_SYNC)', found.some(([, l]) => l === 'WEBSITE_STOCK_SYNC'));
// Event-shaped tokens that are NOT log writes. Keep this list tiny and say why for each.
const NOT_LOG_LABELS = new Set([
  'DELIVERY_RECORD', // lib/customerJourney.js: a synthetic row kind in a READ query (delivery rows), never inserted
]);
const bad = found.filter(([, label]) => !LOG_EVENT_LABELS.has(label) && !NOT_LOG_LABELS.has(label));
check('no unknown labels', bad.length === 0, JSON.stringify(bad));

console.log(`\n${passed} checks passed`);
