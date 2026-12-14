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
  check('suburbs come from the postcode list localities (split on commas, trimmed, case-insensitive)', /unnest\(string_to_array\(z\.localities, ','\)\)/.test(sql) && /lower\(btrim\(loc\)\)/.test(sql));
  check('a delivery matches on suburb AND state', /sz\.suburb = lower\(btrim\(dj\.suburb\)\) AND sz\.state = dj\.state/.test(sql));
  check('before delivery.postcode exists (P41 / 0024): never names it', !/postcode = /.test(sql.replace(/z\.postcode/g, '')) && !/dd\.postcode/.test(sql));
  const withPc = deliveryZonesSql(true).replace(/\s+/g, ' ');
  check('once it exists: a delivery\'s postcode is matched first, suburb + state only when it has none', /dd\.postcode/.test(withPc) && /COALESCE\(pz\.zones, sz\.zones\)/.test(withPc));
  check('two zones for one suburb → the dearer zone of the ACTIVE rate version', /status = 'active'/.test(sql) && /ORDER BY zr\.base_price DESC NULLS LAST/.test(sql));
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

console.log('\nwiring');
{
  const src = readFileSync(new URL('../lib/director.js', import.meta.url), 'utf8');
  check('zone figures only once the postcode list + rates exist (checked first — read-only transaction)', /DELIVERY_ZONES_READY/.test(src) && /zones: zonesReady \? \(await client\.query\(deliveryZonesSql\(zonePostcode\), p\)\)\.rows : null/.test(src.replace(/\s+/g, ' ')));
  check('the deliveries resource stays superadmin-only (handleDirector gate unchanged)', /requireRoles\(req, \['superadmin'\]\)/.test(readFileSync(new URL('../api/[...path].js', import.meta.url), 'utf8')));
}

console.log(`\nops-director-zones smoke: ${passed} checks passed`);
