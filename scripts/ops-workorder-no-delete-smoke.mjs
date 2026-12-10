// scripts/ops-workorder-no-delete-smoke.mjs — offline smoke for P29 (owner approved 10 Dec 2026,
// option (a)): the hard workorder DELETE route is REMOVED. Cancel is the only way to retire a
// workorder; activity logs and deliveries are never deleted.
//
// Why: workorder_logs / delivery → workorder are ON DELETE RESTRICT and every workorder has a log
// line, so the hard DELETE could never succeed (P23 found it had always failed; since P23 it
// answered 409 "Cancel it instead"). No screen called it.
//
// The route now answers DELETE like any other unsupported method: 405 with an Allow header that
// does not list DELETE — for every role — and touches nothing (no transaction, no write, no stock).
//
//   node scripts/ops-workorder-no-delete-smoke.mjs

import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p29-smoke-secret';
const { default: handler } = await import('../lib/handlers/workorder.js');
const wooRestock = await import('../lib/wooRestock.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const token = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

// A fake client that records every statement and refuses any write, so a regression that brings
// the delete back (or starts a transaction for it) fails loudly.
function makeDb() {
  const st = { sql: [], released: false };
  return {
    st,
    release() { st.released = true; },
    async query(text) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/^(BEGIN|COMMIT)$/i.test(t)) throw new Error(`DELETE must not open a transaction: ${t}`);
      if (/^(INSERT|UPDATE|DELETE)\b/i.test(t)) throw new Error(`DELETE must not write: ${t.slice(0, 80)}`);
      if (/FROM users/i.test(t)) return { rows: [{ id: 'GS', access: 'superadmin' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
}

async function del(who, query = { id: '41' }) {
  const db = makeDb();
  const res = { statusCode: 200, body: null, headers: {}, ended: false };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = (b) => { res.ended = true; res.body = b ?? res.body; return res; };
  res.setHeader = (k, v) => { res.headers[String(k).toLowerCase()] = v; };
  const headers = who ? { authorization: token(...who), 'x-user-id': who[0] } : {};
  await handler({ method: 'DELETE', query, headers, body: {} }, res, [], {
    getClient: async () => db,
    env: { FEATURE_WOO_STOCK_SYNC: 'true', WOO_STOCK_SYNC_DRY_RUN: 'false' },
  });
  return { res, db };
}
const allowList = (res) => [].concat(res.headers.allow || []).map(String);

console.log('DELETE /api/workorder?id= is gone');
{
  const { res, db } = await del(['GS', ['superadmin']]);
  check('superadmin DELETE → 405 Method Not Allowed', res.statusCode === 405, JSON.stringify({ code: res.statusCode, body: res.body }));
  check('…Allow header lists GET, POST, PUT and not DELETE',
    ['GET', 'POST', 'PUT'].every((m) => allowList(res).includes(m)) && !allowList(res).includes('DELETE'), JSON.stringify(res.headers));
  check('…no transaction, no write, nothing deleted', !db.st.sql.some((s) => /^(BEGIN|COMMIT|INSERT|UPDATE|DELETE)\b/i.test(s)), db.st.sql.join(' | '));
  check('…the database connection is released', db.st.released === true);
}
for (const who of [['GA', ['admin']], ['SF', ['staff']], ['ED', ['technician']], ['WK', ['admin']]]) {
  const { res, db } = await del(who);
  check(`${who[0]} (${who[1][0]}) DELETE → refused (405/403), nothing written`,
    [403, 405].includes(res.statusCode) && !db.st.sql.some((s) => /^(BEGIN|INSERT|UPDATE|DELETE)\b/i.test(s)), String(res.statusCode));
}
{
  const { res } = await del(['GS', ['superadmin']], {});
  check('DELETE without an id → 405 too (not 400)', res.statusCode === 405);
}

console.log('\nthe code path is removed, not just unreachable');
{
  const src = readFileSync(new URL('../lib/handlers/workorder.js', import.meta.url), 'utf8');
  check("workorder handler has no `method === 'DELETE'` branch", !/method\s*===\s*['"]DELETE['"]/.test(src));
  check('workorder handler never runs DELETE FROM workorder / workorder_items', !/DELETE\s+FROM\s+workorder(_items)?\b/i.test(src));
  check('workorder handler no longer advertises DELETE in Allow', !/Allow['"]\s*,\s*\[[^\]]*DELETE/.test(src));
  check('the P23 delete guard is gone from wooRestock', !('websiteStockOwedOnDelete' in wooRestock));
  check('Cancel is still exported for the handler (the only way to retire a workorder)',
    /cancelWorkorder/.test(src) && /WORKORDER_CANCEL_ROLES/.test(src));
}

console.log(`\nops-workorder-no-delete smoke: ${passed} checks passed`);
