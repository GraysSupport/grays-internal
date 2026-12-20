// scripts/ops-customer-state-smoke.mjs — offline smoke for P11 (owner approved 14 Dec 2026): customers
// get their own state + postcode (migration 0027, both nullable), edited on the customer form (postcode
// type-ahead from delivery_zone_postcode fills the state), back-filled on Neon dev from each customer's
// latest workorder delivery (Production only after the owner approves the review sheet), and the
// Director's "sales by state" prefers the customer's state when set, with a coverage line.
//
//   node scripts/ops-customer-state-smoke.mjs

import { readFileSync } from 'node:fs';

const { CUSTOMER_STATES, normaliseCustomerState, normaliseCustomerPostcode, readCustomerPlace, customerPlaceReady, placeMismatch } = await import('../lib/customerPlace.js');
const { overviewStatesSql } = await import('../lib/director.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bad = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

console.log('values');
check('the eight states, same as the delivery form', JSON.stringify(CUSTOMER_STATES) === JSON.stringify(['VIC', 'NSW', 'ACT', 'TAS', 'QLD', 'WA', 'SA', 'NT']));
check("state: ' vic ' → VIC; '' / null → null; 'Victoria' / 'Customer Collect' refused", normaliseCustomerState(' vic ') === 'VIC' && normaliseCustomerState('') === null && normaliseCustomerState(null) === null && bad(() => normaliseCustomerState('Victoria')) === 'BAD_CUSTOMER_PLACE' && bad(() => normaliseCustomerState('Customer Collect')) === 'BAD_CUSTOMER_PLACE');
check("postcode: '3025' / '0800' kept, '' → null, '30251' / 'ABC' refused", normaliseCustomerPostcode('3025') === '3025' && normaliseCustomerPostcode('0800') === '0800' && normaliseCustomerPostcode('') === null && bad(() => normaliseCustomerPostcode('30251')) === 'BAD_CUSTOMER_PLACE' && bad(() => normaliseCustomerPostcode('ABC')) === 'BAD_CUSTOMER_PLACE');
check("review I1: a half-typed '302' / '800' is refused, never padded into a wrong postcode", bad(() => normaliseCustomerPostcode('302')) === 'BAD_CUSTOMER_PLACE' && bad(() => normaliseCustomerPostcode('800')) === 'BAD_CUSTOMER_PLACE');
{
  const none = readCustomerPlace({ name: 'x' });
  check('a body without state/postcode → nothing to write (fields left untouched)', none.sent === false);
  const both = readCustomerPlace({ state: 'nsw', postcode: '2000' });
  check('a body with them → normalised and marked sent', both.sent === true && both.state === 'NSW' && both.postcode === '2000');
  const cleared = readCustomerPlace({ state: '', postcode: '' });
  check("'' clears both (NULL)", cleared.sent === true && cleared.state === null && cleared.postcode === null);
}
{
  const calls = [];
  const ready = await customerPlaceReady({ async query(t) { calls.push(t); return { rows: [{ ready: true }] }; } });
  check('readiness = one catalogue query for both columns', ready === true && calls.length === 1 && /pg_attribute/.test(calls[0]) && /'state'/.test(calls[0]) && /'postcode'/.test(calls[0]));
}

console.log('\npostcode vs state (checked against the delivery postcode list, not hard-coded ranges)');
{
  const list = { '3025': ['VIC'], '3644': ['NSW', 'VIC'], '2540': ['NSW', 'ACT'] };
  const db = (has = true) => ({ async query(t, p = []) { if (/p11:pc-check/.test(t)) return { rows: [{ has }] }; if (/p11:pc-states/.test(t)) return { rows: (list[p[0]] || []).map((state) => ({ state })) }; return { rows: [] }; } });
  check('3025 with NSW → refused, naming the right state', /3025 is in VIC, not NSW/.test(await placeMismatch(db(), { state: 'NSW', postcode: '3025' }) || ''));
  check('border towns are fine (Barooga NSW 3644; Jervis Bay ACT 2540)', (await placeMismatch(db(), { state: 'NSW', postcode: '3644' })) === null && (await placeMismatch(db(), { state: 'ACT', postcode: '2540' })) === null);
  check('a postcode not on the list, a missing state/postcode, or no list at all → accepted', (await placeMismatch(db(), { state: 'WA', postcode: '6999' })) === null && (await placeMismatch(db(), { state: null, postcode: '3025' })) === null && (await placeMismatch(db(false), { state: 'NSW', postcode: '3025' })) === null);
}

console.log('\ncustomer API (api/[...path].js)');
{
  const src = readFileSync(new URL('../api/[...path].js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('async function handleCustomers('), src.indexOf('/* ---------- PRODUCTS ---------- */'));
  check('PUT/POST read state + postcode through readCustomerPlace (validated, 400 on bad input)', /readCustomerPlace\(body\)/.test(fn) && /status\(400\)/.test(fn));
  check('…only written once migration 0027 exists (customerPlaceReady), 409 before it', /customerPlaceReady\(client\)/.test(fn) && /0027/.test(fn));
  check('…left untouched when the body does not send them', /place\.sent/.test(fn));
  check('…postcode checked against the state via the postcode list (placeMismatch)', /placeMismatch\(client, place\)/.test(fn));
  check('workshop logins are still refused first (G17)', fn.indexOf('refuseWorkshop') < fn.indexOf('readCustomerPlace'));
  // P47 (owner approved 16 Dec 2026): the Add Customer popup asks whether 0027 is in.
  const probe = fn.slice(fn.indexOf("=== 'place-ready'"), fn.indexOf('// F6 — Customer-360'));
  check("P47: GET ?resource=place-ready answers { ready } from customerPlaceReady (one segment)", /'place-ready'/.test(fn) && /ready: await customerPlaceReady\(pc\)/.test(probe));
  check('P47: …GET only, after the workshop gate, and it releases its connection', /methodNotAllowed\(res, \['GET'\]\)/.test(probe) && fn.indexOf('refuseWorkshop') < fn.indexOf("'place-ready'") && /pc\.release\(\)/.test(probe));
  check('P47: …read-only (no INSERT/UPDATE in the probe)', probe.length > 0 && !/\b(INSERT|UPDATE|DELETE)\b/.test(probe));
}

console.log("\nDirector's sales by state");
{
  const withCol = overviewStatesSql(true);
  const without = overviewStatesSql(false);
  check('after 0027: the customer\'s state first, else the workorder delivery state', /COALESCE\(c\.state, w\.delivery_state::text\)/.test(withCol) && /LEFT JOIN customers c ON c\.id = w\.customer_id/.test(withCol));
  check('…and it counts how many workorders took the customer\'s state (coverage line)', /count\(DISTINCT wo\.workorder_id\) FILTER \(WHERE c\.state IS NOT NULL\) AS from_customer/.test(withCol));
  check('before 0027: exactly the old delivery-state query (never names customers.state)', !/c\.state/.test(without) && /w\.delivery_state::text AS wo_state/.test(without));
  const dsrc = readFileSync(new URL('../lib/director.js', import.meta.url), 'utf8');
  check('the Director stays read-only (no INSERT/UPDATE added for P11)', !/p11[\s\S]{0,200}(INSERT|UPDATE)\b/i.test(dsrc));
}

console.log('\nmigration 0027');
{
  const up = readFileSync(new URL('../db/migrations/0027_customer_state_postcode.sql', import.meta.url), 'utf8');
  const down = readFileSync(new URL('../db/migrations/0027_customer_state_postcode_down.sql', import.meta.url), 'utf8');
  const code = (s) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  check('up: nullable customers.state + postcode, IF NOT EXISTS', /ALTER TABLE customers ADD COLUMN IF NOT EXISTS state TEXT/i.test(code(up)) && /ALTER TABLE customers ADD COLUMN IF NOT EXISTS postcode TEXT/i.test(code(up)) && !/NOT NULL/i.test(code(up)));
  check('up: no back-fill in the migration (the owner approves the sheet first)', !/\bINSERT INTO\b|\bUPDATE\s+\w+\s+SET\b/i.test(code(up)));
  check('down: drops only those two columns', /ALTER TABLE customers DROP COLUMN IF EXISTS state/i.test(code(down)) && /ALTER TABLE customers DROP COLUMN IF EXISTS postcode/i.test(code(down)) && !/DROP TABLE/i.test(code(down)));
}

console.log(`\nops-customer-state smoke: ${passed} checks passed`);
