// scripts/ops-extraction-split-smoke.mjs — offline smoke for P59 (owner request 18 Dec 2026):
// a collection's extraction difference (actual − estimated) is split across its items by equipment
// size — the delivery quote's size factors from the ACTIVE rate version — instead of equally per unit.
//   1. lib and src/utils compute the same shares (CRA can't import lib/).
//   2. Apply inventory stamps avg_cost and lot unit_cost with the size-weighted price; OTHER untouched.
//   3. Before migration 0021 (no factor tables / no category column) nothing errors inside the
//      transaction — the split falls back to the old equal-per-unit one.
//   4. The collection detail returns each item's category and the factors.
//   5. Hawkesbury Oasis (#134, Production read 18 Dec 2026) worked end to end: shares add up to the
//      $13,090 difference and follow the size order.
// Fake pg clients only — no network, no database, no secrets.
//
//   node scripts/ops-extraction-split-smoke.mjs

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p59_smoke_secret';

const jwt = (await import('jsonwebtoken')).default;
const lib = await import('../lib/extractionSplit.js');
const ui = await import('../src/utils/extractionSplit.js');
const collectionsHandler = (await import('../lib/handlers/collections.js')).default;

let passed = 0;
function check(name, cond, detail) {
  if (!cond) {
    console.error(`  ✗ FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
    process.exit(1);
  }
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const near = (a, b, eps = 1e-6) => Math.abs(Number(a) - Number(b)) < eps;

// Active rate version v2 factors (Production, 18 Dec 2026).
const V2 = { 'small-accessories': 0.4, 'flooring-mats': 0.4, 'rowers-ski': 0.75, benches: 0.75, 'spin-air-bikes': 0.8,
  'upright-recumbent-ube': 0.85, specialty: 0.9, treadmills: 1, ellipticals: 1, stepmills: 1.05, selectorised: 1.1,
  'plate-loaded': 1.15, 'dual-cable': 1.25, 'racks-rigs': 1.3 };

// Hawkesbury Oasis Aquatic Centre, collection #134 (Production, read-only, 18 Dec 2026).
const HAWKESBURY = [
  ['TEC-TR7000', 8, 1000, 'treadmills'], ['TEC-UB7000', 4, 400, 'upright-recumbent-ube'], ['TEC-RB7000', 2, 400, 'upright-recumbent-ube'],
  ['TEC-CX7000', 4, 400, 'ellipticals'], ['TEC-CLB7000', 1, 1000, 'stepmills'], ['TEC-BN008', 1, 50, 'benches'],
  ['TEC-BN009', 1, 50, 'benches'], ['TEC-BN7457', 3, 50, 'benches'], ['TEC-SM003', 1, 400, 'racks-rigs'],
  ['TEC-RK001', 1, 50, 'racks-rigs'], ['2812', 1, 50, 'selectorised'], ['TEC-PN9676', 1, 400, 'selectorised'],
  ['#2348', 1, 400, 'selectorised'], ['9875', 1, 400, 'selectorised'], ['TEC-PN1668', 1, 400, 'selectorised'],
  ['TEC-SELPCD', 1, 400, 'selectorised'], ['TEC-SELXC', 1, 400, 'selectorised'], ['TEC-PN1665', 1, 600, 'selectorised'],
  ['TEC-FT1744', 2, 800, 'dual-cable'], ['TEC-SELADB', 1, 400, 'dual-cable'], ['TEC-PL1751', 1, 300, 'plate-loaded'],
  ['TEC-PN8929', 1, 300, 'plate-loaded'], ['TEC-PS01', 1, 300, 'plate-loaded'], ['1783', 2, 100, 'rowers-ski'],
  ['TEC-PL2853', 1, 300, 'plate-loaded'], ['SB1117', 2, 50, 'spin-air-bikes'], ['CN2-RW9041', 2, 200, 'rowers-ski'],
  ['TEC-PN9179', 1, 400, 'selectorised'], ['TEC-PRSCL', 1, 50, 'plate-loaded'],
].map(([product_sku, quantity, purchase_price, delivery_category]) => ({ product_sku, quantity, purchase_price, delivery_category }));

console.log('P59 — the shared arithmetic');
{
  const cases = [
    [HAWKESBURY, 13090, V2],
    [HAWKESBURY, -500, V2],
    [HAWKESBURY, 13090, null],
    [[{ product_sku: 'OTHER', quantity: 3 }, { product_sku: 'X', quantity: 1, delivery_category: 'nope' }], 90, V2],
    [[], 100, V2],
  ];
  for (const [items, diff, f] of cases) {
    const a = lib.extractionShares(items, diff, f);
    const b = ui.extractionShares(items, diff, f);
    check(`lib and src agree (${items.length} lines, diff ${diff}, ${f ? 'factors' : 'no factors'})`,
      a.length === b.length && a.every((v, i) => near(v, b[i])), `${a} vs ${b}`);
  }
}

console.log('P59 — Cap at $0 (owner, 18 Dec 2026): a saving never takes an item below $0');
{
  // Hawkesbury with a $9,000 SAVING: the $50 benches/racks would go far below $0 uncapped.
  const shares = lib.extractionShares(HAWKESBURY, -9000, V2);
  const eff = HAWKESBURY.map((it, i) => Number(it.purchase_price) + shares[i]);
  check('no item ends below $0', eff.every((e) => e >= -1e-9), eff.filter((e) => e < 0).join(','));
  const handedOut = HAWKESBURY.reduce((s, it, i) => s + it.quantity * shares[i], 0);
  check('the whole saving is still shared out', near(handedOut, -9000, 1e-6), String(handedOut));
  check('the $50 half rack stops at exactly $0', near(eff[HAWKESBURY.findIndex((x) => x.product_sku === 'TEC-RK001')], 0));
  const ui2 = ui.extractionShares(HAWKESBURY, -9000, V2);
  check('lib and src agree on the capped split', shares.every((v, i) => near(v, ui2[i])));
  const all0 = lib.extractionShares(HAWKESBURY, -1e7, V2);
  check('a saving bigger than everything stops every item at $0 (rest dropped)',
    HAWKESBURY.every((it, i) => near(Number(it.purchase_price) + all0[i], 0)));
}

console.log('P59 — Hawkesbury Oasis (#134): $13,090 difference');
{
  const shares = lib.extractionShares(HAWKESBURY, 13090, V2);
  const handedOut = HAWKESBURY.reduce((s, it, i) => s + it.quantity * shares[i], 0);
  check('the shares add up to exactly the difference', near(handedOut, 13090, 1e-6), String(handedOut));
  const per = (sku) => shares[HAWKESBURY.findIndex((it) => it.product_sku === sku)];
  // 58 units, weighted units = 54.15 → 241.736… per 1.00
  const unit = 13090 / HAWKESBURY.reduce((s, it) => s + it.quantity * V2[it.delivery_category], 0);
  check('a treadmill carries 1.00 × the base share', near(per('TEC-TR7000'), unit));
  check('a bench carries 0.75 ×', near(per('TEC-BN7457'), unit * 0.75));
  check('a Smith machine carries 1.30 ×', near(per('TEC-SM003'), unit * 1.3));
  check('Smith machine share > treadmill > bench', per('TEC-SM003') > per('TEC-TR7000') && per('TEC-TR7000') > per('TEC-BN008'));
  const equal = 13090 / HAWKESBURY.reduce((s, it) => s + it.quantity, 0);
  check('the old split gave every unit the same', near(lib.extractionShares(HAWKESBURY, 13090, null)[0], equal));
  console.log(`    (per 1.00 = $${unit.toFixed(2)}; old equal split = $${equal.toFixed(2)} per unit)`);
}

// ---------- fake pg for the handler ----------
const USERS = { GS: { access: 'superadmin', roles: ['superadmin'] } };
const COLL = { id: 134, name: 'Hawkesbury Oasis Aquatic Centre', status: 'Completed', est_extraction: '2200.00',
  act_extraction: '2605.00', inventory_applied_at: null, collection_date: '2027-01-11' };
const ITEMS = [
  { collection_items_id: 1, collection_id: 134, product_sku: 'TM', quantity: 2, purchase_price: '1000.00' },
  { collection_items_id: 2, collection_id: 134, product_sku: 'bn', quantity: 1, purchase_price: '50.00' }, // case-insensitive SKU
  { collection_items_id: 3, collection_id: 134, product_sku: 'RK', quantity: 1, purchase_price: '50.00' },
  { collection_items_id: 4, collection_id: 134, product_sku: 'OTHER', quantity: 1, purchase_price: '20.00' },
];
const CATS = { TM: 'treadmills', BN: 'benches', RK: 'racks-rigs' };

function fakeClient({ ready = true, items = ITEMS } = {}) {
  const c = {
    sql: [], aborted: false, released: false,
    release() { c.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      c.sql.push({ t, params });
      if (c.aborted && !/^ROLLBACK/i.test(t)) throw Object.assign(new Error('current transaction is aborted'), { code: '25P02' });
      if (/FROM users u LEFT JOIN user_roles/i.test(t)) {
        const u = USERS[String(params[0]).toUpperCase()];
        return { rows: u ? [{ access: u.access, roles: u.roles }] : [] };
      }
      if (/SELECT id, access FROM users WHERE id = \$1/i.test(t)) {
        const u = USERS[String(params[0]).toUpperCase()];
        return { rows: u ? [{ id: String(params[0]).toUpperCase(), access: u.access }] : [] };
      }
      if (/p59:split-ready/.test(t)) return { rows: [{ factors_ready: ready, category_ready: ready }] };
      if (/delivery_category_factor|delivery_rate_version|delivery_category FROM product/i.test(t)) {
        if (!ready) { c.aborted = true; throw Object.assign(new Error('relation does not exist'), { code: '42P01' }); }
        if (/p59:split-factors/.test(t)) return { rows: Object.entries({ treadmills: 1, benches: 0.75, 'racks-rigs': 1.3 }).map(([category_key, factor]) => ({ category_key, factor: String(factor) })) };
        // Behaves like Postgres: `sku = ANY` is exact-case; only `UPPER(sku) = ANY` folds case.
        // Products are stored as below (one in mixed case) — review I1.
        const PRODUCTS = { TM: 'treadmills', Bn: 'benches', RK: 'racks-rigs' };
        const folds = /UPPER\(sku\) = ANY/i.test(t);
        return { rows: Object.entries(PRODUCTS)
          .filter(([sku]) => params[0].includes(folds ? sku.toUpperCase() : sku))
          .map(([sku, delivery_category]) => ({ sku, delivery_category })) };
      }
      if (/FROM collections\b.*FOR UPDATE/i.test(t)) return { rows: [{ ...COLL }] };
      if (/FROM collections c/i.test(t)) return { rows: [{ ...COLL }] };
      if (/FROM collection_items/i.test(t)) return { rows: items.map((x) => ({ ...x })) };
      if (/FROM product WHERE sku = ANY\(\$1\) FOR UPDATE/i.test(t)) return { rows: params[0].map((sku) => ({ sku, avg_cost: null, stock: 0 })) };
      if (/SET inventory_applied_at = NOW\(\)/i.test(t)) return { rows: [{ inventory_applied_at: '2026-12-18T00:00:00Z' }] };
      return { rows: [], rowCount: 0 };
    },
  };
  return c;
}
function fakeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  res.setHeader = () => {};
  return res;
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@graysfitness.com.au`, roles }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;
async function call({ method = 'GET', query = {}, body = {}, ready = true, items } = {}) {
  const req = { method, query, body, headers: { authorization: bearer('GS', ['superadmin']), 'x-user-id': 'GS' } };
  const client = fakeClient({ ready, items });
  const res = fakeRes();
  await collectionsHandler(req, res, [], { getClient: async () => client });
  return { res, client };
}
const updatesOf = (client, re) => client.sql.filter((q) => re.test(q.t));

console.log('P59 — Apply inventory uses the size-weighted price');
{
  const { res, client } = await call({ method: 'POST', query: { resource: 'apply-inventory', id: '134' } });
  check('apply succeeds', res.statusCode === 200 && res.body?.success === true, JSON.stringify(res.body));
  const avg = updatesOf(client, /^UPDATE product SET avg_cost/i).map((q) => ({ sku: q.params[2], price: Number(q.params[0]) }));
  const lots = updatesOf(client, /^UPDATE product_lots SET unit_cost = \$1/i).map((q) => ({ sku: q.params[2], price: Number(q.params[0]) }));
  // difference 405, weighted units 2 + 0.75 + 1.3 = 4.05 → +100 / +75 / +130
  const priceOf = (arr, sku) => arr.find((x) => String(x.sku).toUpperCase() === sku)?.price;
  check('treadmill avg_cost = 1000 + 100', near(priceOf(avg, 'TM'), 1100), JSON.stringify(avg));
  check('bench avg_cost = 50 + 75', near(priceOf(avg, 'BN'), 125));
  check('rack avg_cost = 50 + 130', near(priceOf(avg, 'RK'), 180));
  check('lot unit_cost stamped with the same weighted prices',
    near(priceOf(lots, 'TM'), 1100) && near(priceOf(lots, 'BN'), 125) && near(priceOf(lots, 'RK'), 180), JSON.stringify(lots));
  check('OTHER never touches product or lots', ![...avg, ...lots].some((x) => String(x.sku).toUpperCase() === 'OTHER'));
  check('committed', client.sql.some((q) => q.t === 'COMMIT'));
}

console.log('P59 — before migration 0021 the apply still works (old equal split, transaction intact)');
{
  const { res, client } = await call({ method: 'POST', query: { resource: 'apply-inventory', id: '134' }, ready: false });
  check('apply succeeds', res.statusCode === 200 && res.body?.success === true, JSON.stringify(res.body));
  check('never queried a missing table', !client.aborted);
  const avg = updatesOf(client, /^UPDATE product SET avg_cost/i).map((q) => Number(q.params[0]));
  // 4 product units share 405 → +101.25 each
  check('equal split: +101.25 per unit', near(avg[0], 1101.25) && near(avg[1], 151.25) && near(avg[2], 151.25), JSON.stringify(avg));
}

console.log('P59 review — the same SKU on two lines adds up (was: second line overwrote the first)');
{
  const two = [
    { collection_items_id: 1, collection_id: 134, product_sku: 'TM', quantity: 2, purchase_price: '1000.00' },
    { collection_items_id: 2, collection_id: 134, product_sku: 'TM', quantity: 1, purchase_price: '1000.00' },
  ];
  const { res, client } = await call({ method: 'POST', query: { resource: 'apply-inventory', id: '134' }, items: two });
  check('apply succeeds', res.statusCode === 200, JSON.stringify(res.body));
  const ups = updatesOf(client, /^UPDATE product SET avg_cost/i).map((q) => Number(q.params[1]));
  check('stock ends at 3 (2 + 1), not 1', ups[ups.length - 1] === 3, JSON.stringify(ups));
}

console.log('P59 — collection detail carries categories + factors');
{
  const { res } = await call({ query: { id: '134', include: 'items' } });
  check('200', res.statusCode === 200, JSON.stringify(res.body));
  check('extraction_factors returned', res.body?.extraction_factors?.['racks-rigs'] === 1.3);
  const cat = (sku) => res.body.items.find((x) => x.product_sku === sku)?.delivery_category;
  check('items carry their category (any SKU case)', cat('TM') === 'treadmills' && cat('bn') === 'benches' && cat('OTHER') === null);
  const before = await call({ query: { id: '134', include: 'items' }, ready: false });
  check('before 0021: factors null, still 200', before.res.statusCode === 200 && before.res.body.extraction_factors === null);
}

console.log(`\nP59 extraction split smoke: ${passed} checks passed`);
