// scripts/ops-db-client-release-smoke.mjs — offline smoke for P55 (owner approved 23 Dec 2026):
// getClientWithTimezone() (lib/db.js) must give its pooled connection back when SET TIME ZONE fails.
// Callers only release a client they were handed, so a failure in between used to leak it for good.
//
// Drives the REAL pg Pool with a fake driver client (no network, no database), so the pool's own
// counters prove what happened to the connection.
//
//   node scripts/ops-db-client-release-smoke.mjs

import { EventEmitter } from 'node:events';
import pg from 'pg';

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

let failSet = null; // the error the next SET TIME ZONE should fail with
let opened = 0;
let ended = 0;
const queries = [];
class FakeClient extends EventEmitter {
  constructor() { super(); this._queryable = true; this._ending = false; }
  connect(cb) { opened += 1; setImmediate(() => cb(null)); }
  async query(sql) {
    queries.push(sql);
    if (failSet && /^SET TIME ZONE/i.test(sql)) throw failSet;
    return { rows: [] };
  }
  end(cb) { ended += 1; if (cb) setImmediate(cb); return Promise.resolve(); }
  ref() {}
  unref() {}
}

// lib/db.js keeps its pool private: catch it on the way through, and hand it the fake driver.
let pool = null;
const realConnect = pg.Pool.prototype.connect;
pg.Pool.prototype.connect = function connect(...args) {
  pool = this;
  this.Client = FakeClient;
  return realConnect.apply(this, args);
};
const { getClientWithTimezone } = await import('../lib/db.js');
const out = () => pool.totalCount - pool.idleCount; // connections checked out right now

console.log('normal path (unchanged)');
{
  const client = await getClientWithTimezone();
  check('the caller gets a client with Melbourne time set', queries.length === 1 && queries[0] === "SET TIME ZONE 'Australia/Melbourne'", queries.join(' | '));
  check('it stays checked out until the caller releases it', out() === 1);
  client.release();
  check('released by the caller → back in the pool for reuse', out() === 0 && pool.idleCount === 1 && ended === 0);
}

console.log('SET TIME ZONE fails');
{
  const boom = new Error('terminating connection due to administrator command');
  failSet = boom;
  let thrown = null;
  try { await getClientWithTimezone(); } catch (e) { thrown = e; }
  check('the original error reaches the caller', thrown === boom, String(thrown));
  check('no connection is left checked out', out() === 0, `${out()} still out`);
  check('the connection is closed, not reused with the wrong time zone', ended === 1 && pool.totalCount === 0, `ended ${ended}, pool ${pool.totalCount}`);
}

console.log('repeated failures never use the pool up');
{
  const max = pool.options.max;
  for (let i = 0; i < max + 2; i += 1) {
    let timer;
    const stuck = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`attempt ${i + 1} is waiting for a free connection`)), 500); });
    const r = await Promise.race([getClientWithTimezone(), stuck]).catch((e) => e);
    clearTimeout(timer);
    check(`failure ${i + 1} of ${max + 2} returns at once`, r === failSet, r?.message);
  }
  failSet = null;
  const before = opened;
  const client = await getClientWithTimezone();
  check('once the database answers again, a fresh connection works', opened === before + 1 && out() === 1);
  client.release();
  check('and is given back as usual', out() === 0);
}

console.log(`\nops-db-client-release smoke: ${passed} checks passed`);
process.exit(0); // the pool's idle timer would hold the process open for 10 s
