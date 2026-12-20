// scripts/delivery-quote-api-smoke.mjs — offline smoke for P37b (owner-approved spec 10 Dec 2026 §6):
// GET/POST /api/delivery-quote?resource=categories|zones|quote. Read-only: never writes anything.
// Roles: superadmin, admin (office staff), staff, sales, logistics. Workshop logins and others → 403;
// no login → 401. Before migration 0021 → 409 "needs database update 0021" (42P01/42703-safe).
//
//   node scripts/delivery-quote-api-smoke.mjs
import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p37b-smoke-secret';
const { handleDeliveryQuote, QUOTE_ROLES } = await import('../lib/handlers/deliveryQuote.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;

const VERSION = { id: 1, label: 'v1', tiers: { 2: 0.6, 3: 0.3, 4: 0.3, max_items: 4 } };
const ZONES = {
  'melbourne-metro': { key: 'melbourne-metro', name: 'Melbourne Metro', mode: 'fixed', base_price: '309.00', guide_figure: null, sort: 1 },
  'sydney-metro': { key: 'sydney-metro', name: 'Sydney Metro', mode: 'fixed', base_price: '799.00', guide_figure: null, sort: 5 },
  'northern-territory': { key: 'northern-territory', name: 'Northern Territory', mode: 'quote', base_price: null, guide_figure: null, sort: 19 },
};
const POSTCODES = [
  { postcode: '3025', state: 'VIC', zone_key: 'melbourne-metro', localities: 'Altona East, Altona Gate, Altona North' },
  { postcode: '2000', state: 'NSW', zone_key: 'sydney-metro', localities: 'Barangaroo, Sydney' },
  { postcode: '0810', state: 'NT', zone_key: 'northern-territory', localities: 'Alawa, Casuarina' },
];
const CATS = [
  { key: 'upright-recumbent-ube', label: 'Upright & recumbent bikes, UBE', grp: 'Small cardio', factor: '0.90', sort: 6 },
  { key: 'treadmills', label: 'Treadmills', grp: 'Large cardio', factor: '1.00', sort: 8 },
  { key: 'benches', label: 'Benches', grp: 'Benches & small', factor: '0.70', sort: 4 },
  { key: 'dual-cable', label: 'Dual / multi-station cable', grp: 'Strength', factor: '1.25', sort: 11 },
];
const PRODUCTS = [
  { sku: 'LIF-95T', name: '95T Treadmill', delivery_category: 'treadmills' },
  { sku: 'LIF-95C', name: '95C Upright Bike', delivery_category: 'upright-recumbent-ube' },
  { sku: 'MYSTERY', name: 'Mystery Widget', delivery_category: null },
  { sku: 'GUESS', name: 'Flat Bench', delivery_category: null }, // P42b: priced from its name
];

function makeDb({ missing = false, noActive = false } = {}) {
  const st = { sql: [], writes: 0, released: false };
  const rows = (r) => ({ rows: r, rowCount: r.length });
  return {
    st,
    release() { st.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/^(INSERT|UPDATE|DELETE|BEGIN|TRUNCATE|ALTER|CREATE|DROP)/i.test(t)) { st.writes += 1; throw new Error(`delivery-quote must not write: ${t.slice(0, 60)}`); }
      if (missing && /delivery_/.test(t)) { const e = new Error('relation "delivery_rate_version" does not exist'); e.code = '42P01'; throw e; }
      if (/dq:version/.test(t)) return rows(noActive ? [] : [VERSION]);
      if (/dq:categories/.test(t)) return rows(CATS);
      if (/dq:zones/.test(t)) return rows(Object.values(ZONES));
      if (/dq:postcode/.test(t)) {
        const [pc, state] = params;
        return rows(POSTCODES.filter((p) => p.postcode === pc && (!state || p.state === state)).map((p) => ({ ...p, ...ZONES[p.zone_key], zone_key: p.zone_key, zone_name: ZONES[p.zone_key].name })));
      }
      if (/dq:search/.test(t)) {
        const q = String(params[0]).replace(/%/g, '').toLowerCase();
        return rows(POSTCODES.filter((p) => p.localities.toLowerCase().includes(q) || p.postcode.startsWith(q)).map((p) => ({ ...p, zone_name: ZONES[p.zone_key].name, mode: ZONES[p.zone_key].mode })));
      }
      if (/dq:products/.test(t)) return rows(PRODUCTS.filter((p) => params[0].includes(p.sku)));
      return rows([]);
    },
  };
}
async function call(method, who, { query = {}, body = {}, db = makeDb() } = {}) {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  await handleDeliveryQuote({ method, query, body, headers: who ? { authorization: bearer(...who) } : {} }, res, { getClient: async () => db });
  return { res, db };
}
const SALES = ['BR', ['sales']];

console.log('access');
check('roles = superadmin, admin, staff, sales, logistics', JSON.stringify([...QUOTE_ROLES].sort()) === JSON.stringify(['admin', 'logistics', 'sales', 'staff', 'superadmin']));
check('no login → 401', (await call('GET', null, { query: { resource: 'categories' } })).res.statusCode === 401);
for (const who of [['ED', ['technician']], ['WS', ['workshop']], ['WK', ['admin']]]) {
  const { res, db } = await call('GET', who, { query: { resource: 'categories' } });
  check(`${who[0]} (${who[1][0]}) → 403, no database work`, res.statusCode === 403 && db.st.sql.length === 0, String(res.statusCode));
}
for (const who of [['GS', ['superadmin']], ['GA', ['admin']], ['SF', ['staff']], SALES, ['LG', ['logistics']]]) {
  check(`${who[1][0]} can read categories`, (await call('GET', who, { query: { resource: 'categories' } })).res.statusCode === 200);
}
check('unknown resource → 400', (await call('GET', SALES, { query: { resource: 'nonsense' } })).res.statusCode === 400);
check('P37c: rates is superadmin-only (sales → 403)', (await call('GET', SALES, { query: { resource: 'rates' } })).res.statusCode === 403);
check('PUT → 405 with Allow GET, POST', (await call('PUT', SALES, { query: { resource: 'quote' } })).res.statusCode === 405);

console.log('\ncategories + zones');
{
  const { res, db } = await call('GET', SALES, { query: { resource: 'categories' } });
  check('categories: key, label, factor as numbers, from the active version', res.body.version?.label === 'v1' && res.body.categories.length === 4 && res.body.categories.find((c) => c.key === 'treadmills').factor === 1, JSON.stringify(res.body));
  check('…read-only and the client is released', db.st.writes === 0 && db.st.released);
  const z = await call('GET', SALES, { query: { resource: 'zones' } });
  check('zones list: name + mode + base price (numbers)', z.res.body.zones.find((x) => x.key === 'melbourne-metro').base_price === 309 && z.res.body.zones.find((x) => x.key === 'northern-territory').base_price === null);
  const s = await call('GET', SALES, { query: { resource: 'zones', q: 'altona' } });
  check('suburb search "altona" → 3025 VIC Melbourne Metro', s.res.body.matches.length === 1 && s.res.body.matches[0].postcode === '3025' && s.res.body.matches[0].zone_name === 'Melbourne Metro', JSON.stringify(s.res.body));
  const p = await call('GET', SALES, { query: { resource: 'zones', q: '2000' } });
  check('postcode search "2000" → Sydney Metro', p.res.body.matches[0]?.zone_name === 'Sydney Metro');
  const mixed = await call('GET', SALES, { query: { resource: 'zones', q: 'st 3' } });
  const mixedSql = mixed.db.st.sql.find((q) => /dq:search/.test(q));
  check('review m6: digits inside a suburb search are not used as a postcode prefix', mixedSql && /\$3::text IS NOT NULL/.test(mixedSql));
  const short = await call('GET', SALES, { query: { resource: 'zones', q: 'a' } });
  check('a 1-letter search returns nothing (no full-table scan)', short.res.statusCode === 200 && short.res.body.matches.length === 0 && !short.db.st.sql.some((q) => /dq:search/.test(q)));
}

console.log('\nquote');
{
  const { res, db } = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '3025', items: [{ sku: 'LIF-95T', qty: 1 }] } });
  check('treadmill to 3025 → $309 fixed, Melbourne Metro', res.statusCode === 200 && res.body.quote.total === 309 && res.body.quote.mode === 'fixed' && res.body.zone.name === 'Melbourne Metro', JSON.stringify(res.body));
  check('…copy text has $309, GST inclusive, 1300 769 556, from first payment', /\$309/.test(res.body.text) && /GST inclusive/.test(res.body.text) && /1300 769 556/.test(res.body.text) && /from first payment/.test(res.body.text));
  check('…never writes (no INSERT/UPDATE/BEGIN)', db.st.writes === 0);
  const two = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '3025', items: [{ sku: 'LIF-95C', qty: 1 }, { sku: 'LIF-95T', qty: 1 }] } });
  check('treadmill + upright bike (by SKU) → $479', two.res.body.quote.total === 479);
  const other = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '3025', items: [{ category: 'dual-cable', label: 'DAP', qty: 1 }, { category: 'benches', label: 'Bench', qty: 2 }] } });
  check('"other item" by category: DAP + 2 benches → $579', other.res.body.quote.total === 579, JSON.stringify(other.res.body.quote));
  const unc = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '3025', items: [{ sku: 'MYSTERY', qty: 1 }] } });
  check('product with no category → priced as a treadmill + uncategorised flag', unc.res.body.quote.total === 309 && unc.res.body.quote.flags.includes('uncategorised'));
  const gs = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '3025', items: [{ sku: 'GUESS', qty: 1 }] } });
  const gq = gs.res.body.quote;
  check('P42b: blank category but a name rule matches (Flat Bench) → priced as Benches ×0.70 → $219', gq.total === 219 && gq.lines[0].category === 'benches' && gq.lines[0].category_label === 'Benches', JSON.stringify(gq));
  check('…flagged guessed_category (not uncategorised), line marked guessed, staff note says check it', gq.flags.includes('guessed_category') && !gq.flags.includes('uncategorised') && gq.lines[0].guessed === true && /worked out from its name/.test(gq.message));
  check('…the customer copy text never carries the staff note', !/worked out/.test(gs.res.body.text));
  const set = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '3025', items: [{ sku: 'LIF-95T', qty: 1 }] } });
  check('…a category staff set is never flagged as guessed', !set.res.body.quote.flags.includes('guessed_category') && !set.res.body.quote.lines[0].guessed);
  const get = await call('GET', SALES, { query: { resource: 'quote', postcode: '2000', items: JSON.stringify([{ sku: 'LIF-95T', qty: 1 }]), installation: '1' } });
  check('GET form works too; Sydney + installation → $799 + note', get.res.body.quote.total === 799 && /Installation: logistics to quote/.test(get.res.body.quote.message));
  const nt = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '0810', items: [{ sku: 'LIF-95T' }] } });
  check('NT → quote on request, no total', nt.res.body.quote.mode === 'quote' && nt.res.body.quote.total === null);
  const unknown = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '9999', items: [{ sku: 'LIF-95T' }] } });
  check('unknown postcode → 200 quote on request (not an error)', unknown.res.statusCode === 200 && unknown.res.body.quote.flags.includes('unknown_postcode') && unknown.res.body.zone === null);
  const unknownSku = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '3025', items: [{ sku: 'NOPE' }] } });
  check('unknown SKU → 400 naming it', unknownSku.res.statusCode === 400 && /NOPE/.test(unknownSku.res.body.error));
  for (const [label, body] of [['bad postcode', { postcode: '30A5', items: [{ sku: 'LIF-95T' }] }], ['no items', { postcode: '3025', items: [] }],
    ['bad qty', { postcode: '3025', items: [{ sku: 'LIF-95T', qty: 0 }] }], ['huge qty', { postcode: '3025', items: [{ sku: 'LIF-95T', qty: 5000 }] }],
    ['unknown category', { postcode: '3025', items: [{ category: 'spaceship', qty: 1 }] }], ['51 lines', { postcode: '3025', items: Array.from({ length: 51 }, () => ({ sku: 'LIF-95T' })) }]]) {
    const r = await call('POST', SALES, { query: { resource: 'quote' }, body });
    check(`${label} → 400`, r.res.statusCode === 400, `${r.res.statusCode} ${JSON.stringify(r.res.body)}`);
  }
}

console.log('\nbefore migration 0021 / no active version');
{
  const m = await call('GET', SALES, { query: { resource: 'categories' }, db: makeDb({ missing: true }) });
  check('tables missing (42P01) → 409 "needs database update 0021", released', m.res.statusCode === 409 && /0021/.test(m.res.body.error) && m.db.st.released);
  const n = await call('POST', SALES, { query: { resource: 'quote' }, body: { postcode: '3025', items: [{ sku: 'LIF-95T' }] }, db: makeDb({ noActive: true }) });
  check('no active rate version → 409, never a made-up price', n.res.statusCode === 409 && /rate version/i.test(n.res.body.error));
}

console.log('\nwiring');
{
  const router = readFileSync(new URL('../api/[...path].js', import.meta.url), 'utf8');
  check("router has a one-segment 'delivery-quote' case", /case 'delivery-quote':\s*\n\s*return handleDeliveryQuote\(/.test(router));
  const src = readFileSync(new URL('../lib/handlers/deliveryQuote.js', import.meta.url), 'utf8');
  check('handler gates with requireRoles and refuses workshop logins', /requireRoles\(req, QUOTE_ROLES\)/.test(src) && /isWorkshopRestricted/.test(src));
  check('handler never imports an AI, website or workorder module', !/anthropic|openai|woo|workorder/i.test(src.split('\n').filter((l) => /^import /.test(l)).join('\n')));
}

console.log(`\ndelivery-quote-api smoke: ${passed} checks passed`);
