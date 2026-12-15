// scripts/ops-director-zones-smoke.mjs — offline smoke for P10 (owner approved 14 Dec 2026): Director's
// View → Deliveries maps each delivery to its rate-card ZONE through the postcode list
// (delivery_zone_postcode, migration 0021) — postcode when a delivery has one, else suburb + state
// matched against the list's localities — and shows zone-level figures. A suburb that falls in two
// zones takes the dearer zone (same rule as the quote calculator). Read-only; superadmin only.
//
//   node scripts/ops-director-zones-smoke.mjs

import { readFileSync } from 'node:fs';

const D = await import('../lib/director.js');
const { shapeZones, deliveryZonesSql, ZONE_DRIFT_LIMIT } = D;
const DELIVERY_ZONES = deliveryZonesSql(false);

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('the zone query');
{
  const sql = DELIVERY_ZONES.replace(/\s+/g, ' ');
  check('suburbs come from the postcode list localities (split on commas; blanks ignored; normalised)', /unnest\(string_to_array\(z\.localities, ','\)\)/.test(sql) && /btrim\(loc\) <> ''/.test(sql) && /lower\(loc\)/.test(sql));
  check('a delivery matches on normalised suburb AND state; a blank suburb never matches', /lower\(dj\.suburb\)/.test(sql) && /sz\.state = dj\.state/.test(sql) && /NULLIF\(btrim\(dj\.suburb\), ''\) IS NOT NULL/.test(sql));
  check('review m: Mt/Mount and St/Saint are folded', /'mount'/.test(sql) && /'saint'/.test(sql));
  check('before delivery.postcode exists (P41 / 0024): never names it', !/postcode = /.test(sql.replace(/z\.postcode/g, '')) && !/dd\.postcode/.test(sql));
  const withPc = deliveryZonesSql(true).replace(/\s+/g, ' ');
  check('once it exists: a delivery\'s postcode is matched first (padded to 4 digits), suburb + state only when it has none', /lpad\(btrim\(dd\.postcode::text\), 4, '0'\)/.test(withPc) && /COALESCE\(pz\.zones, sz\.zones\)/.test(withPc));
  check('review I1: two zones → the dearer by the calculator\'s rule (price, else guide figure) in the ACTIVE version', /status = 'active'/.test(sql) && /ORDER BY COALESCE\(zr\.base_price, zr\.guide_figure, 0\) DESC/.test(sql));
  check('review I2: single-item cost scaled by the item\'s size factor before comparing with the treadmill carrier cost', /delivery_category_factor/.test(sql) && /avg\(djz\.cost \/ djz\.factor\)/.test(sql));
  check('carrier cost compared with the zone\'s carrier cost reference (like for like), customer price shown too', /carrier_cost_ref/.test(sql) && /base_price/.test(sql));
  check('jobs in two possible zones are counted (shown on screen)', /cardinality\(m\.zones\) > 1/.test(sql));
  check('read-only: no INSERT / UPDATE / DELETE', !/\b(INSERT|UPDATE|DELETE)\b/i.test(sql));
}

console.log('\nshapeZones');
{
  const rows = [
    { zone_key: 'melbourne-metro', zone_name: 'Melbourne Metro', mode: 'fixed', base_price: '309.00', carrier_cost_ref: '262.00', jobs: '120', multi_zone_jobs: '4', single_jobs: '60', single_avg_cost: '300.00', jobs_both: '100', both_cost: '30000.00', both_charged: '33000.00' },
    { zone_key: 'vic-regional', zone_name: 'VIC Regional', mode: 'fixed', base_price: '509.00', carrier_cost_ref: '474.00', jobs: '30', multi_zone_jobs: '0', single_jobs: '12', single_avg_cost: '480.00', jobs_both: '20', both_cost: '9000.00', both_charged: '8000.00' },
    { zone_key: 'perth', zone_name: 'Perth', mode: 'fixed', base_price: '799.00', carrier_cost_ref: null, jobs: '5', multi_zone_jobs: '0', single_jobs: '2', single_avg_cost: '700.00', jobs_both: '5', both_cost: '3000.00', both_charged: '3500.00' },
    { zone_key: null, zone_name: null, mode: null, base_price: null, carrier_cost_ref: null, jobs: '15', multi_zone_jobs: '0', single_jobs: '3', single_avg_cost: '350.00', jobs_both: '10', both_cost: '3000.00', both_charged: '3100.00' },
  ];
  const z = shapeZones(rows);
  const melb = z.zones.find((x) => x.zone_key === 'melbourne-metro');
  check('drift = avg single-item carrier cost vs the zone\'s carrier cost reference', Math.abs(melb.drift - (300 / 262 - 1)) < 0.0001 && melb.flag === 'drift', JSON.stringify(melb));
  check(`…within ±${ZONE_DRIFT_LIMIT * 100}% → ok`, z.zones.find((x) => x.zone_key === 'vic-regional').flag === 'ok');
  check('…no carrier reference for the zone → no drift, says so', z.zones.find((x) => x.zone_key === 'perth').flag === 'no-card' && z.zones.find((x) => x.zone_key === 'perth').drift === null);
  check('the customer price (active rates) is shown with each zone', melb.price === 309 && melb.card_cost === 262);
  check('price difference = charged − cost on jobs with both', melb.price_difference === 3000 && z.zones.find((x) => x.zone_key === 'vic-regional').price_difference === -1000);
  check('jobs that matched no zone are their own "Not matched" row, listed last', z.zones.at(-1).zone_key === null && z.zones.at(-1).zone_name === 'Not matched to a zone');
  check('coverage: matched / total jobs and jobs in two possible zones', z.coverage.matched_jobs === 155 && z.coverage.total_jobs === 170 && z.coverage.multi_zone_jobs === 4, JSON.stringify(z.coverage));
  check('too few single-item jobs (< 3) → no drift', shapeZones([{ ...rows[1], single_jobs: '2' }]).zones[0].flag === 'too-few');
  check('no rows → empty zones, zero coverage', JSON.stringify(shapeZones([]).coverage) === JSON.stringify({ matched_jobs: 0, total_jobs: 0, multi_zone_jobs: 0 }));
}

console.log('\nreview I3: end to end through handleDirector');
{
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'p10-smoke';
  const jwt = (await import('jsonwebtoken')).default;
  const auth = `Bearer ${jwt.sign({ id: 'GS', roles: ['superadmin'] }, process.env.JWT_SECRET)}`;
  const run = async ({ ready, hasPc }) => {
    const sql = [];
    const client = { async query(t) {
      const s = String(t); sql.push(s);
      if (/AS zones_ready/.test(s)) return { rows: [{ zones_ready: ready, has_postcode: hasPc }] };
      if (/FROM djz/.test(s)) return { rows: [{ zone_key: 'melbourne-metro', zone_name: 'Melbourne Metro', mode: 'fixed', base_price: '309', carrier_cost_ref: '258', jobs: '3', multi_zone_jobs: '0', single_jobs: '3', single_avg_cost: '250', jobs_both: '0', both_cost: '0', both_charged: '0', has_rates: '1' }] };
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)/.test(s)) return { rows: [] };
      if (/excluded_collects/.test(s)) return { rows: [{ excluded_collects: '0' }] };
      if (/(INSERT|UPDATE|DELETE)\b/.test(s.replace(/--.*$/gm, ''))) throw new Error('write in the Director!');
      return { rows: [] };
    } };
    const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await D.handleDirector({ method: 'GET', query: { resource: 'deliveries', from: '2025-07-01', to: '2026-06-30' }, headers: { authorization: auth } }, res, client);
    return { res, sql };
  };
  const a = await run({ ready: true, hasPc: true });
  check('tables ready + delivery.postcode → the postcode variant runs and by_zone is returned', a.res.statusCode === 200 && a.sql.some((s) => /FROM djz/.test(s) && /dd\.postcode/.test(s)) && a.res.body.by_zone?.zones?.[0]?.zone_name === 'Melbourne Metro' && a.res.body.by_zone.coverage.matched_jobs === 3, JSON.stringify(a.res.body?.by_zone));
  check('…inside the READ ONLY transaction, the readiness check before the zone query', a.sql[0] === 'BEGIN TRANSACTION READ ONLY' && a.sql.findIndex((s) => /zones_ready/.test(s)) < a.sql.findIndex((s) => /FROM djz/.test(s)));
  const b = await run({ ready: true, hasPc: false });
  check('no delivery.postcode yet → the suburb-only variant (never names dd.postcode)', b.sql.some((s) => /FROM djz/.test(s)) && !b.sql.some((s) => /dd\.postcode/.test(s)));
  const c = await run({ ready: false, hasPc: false });
  check('zone tables absent → no zone query, by_zone null, page still loads', c.res.statusCode === 200 && !c.sql.some((s) => /FROM djz/.test(s)) && c.res.body.by_zone === null);
}

console.log('\nwiring');
{
  const src = readFileSync(new URL('../lib/director.js', import.meta.url), 'utf8');
  check('zone figures only once the postcode list + rates exist (checked first — read-only transaction)', /DELIVERY_ZONES_READY/.test(src) && /zones: zonesReady \? \(await client\.query\(deliveryZonesSql\(zonePostcode\), p\)\)\.rows : null/.test(src.replace(/\s+/g, ' ')));
  check('the deliveries resource stays superadmin-only (handleDirector gate unchanged)', /requireRoles\(req, \['superadmin'\]\)/.test(readFileSync(new URL('../api/[...path].js', import.meta.url), 'utf8')));
}

console.log(`\nops-director-zones smoke: ${passed} checks passed`);
