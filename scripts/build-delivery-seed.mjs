// scripts/build-delivery-seed.mjs — P37a: turns the owner-approved v1 analysis tables
// (db/seeds/delivery/*.csv, copied from grays-delivery-calculator/zones on 11 Dec 2026; no customer
// data) into db/seeds/0021_delivery_rates_v1_seed.sql. Idempotent SQL: re-running inserts nothing new.
//
//   node scripts/build-delivery-seed.mjs          (re)write the seed SQL
//   node scripts/build-delivery-seed.mjs --check  exit 1 if the committed SQL is out of date
//
// Rules: zone keys are slugs of the zone names; the 20 offshore postcodes with no region ("Quote on
// request") are not seeded (an unknown postcode already gives quote on request); a postcode listed in
// two zones takes the dearer zone (spec §8.3) and keeps both locality lists; size factors are set B
// (column option_B_size_cushion, D5); tiers {"2":0.60,"3":0.30,"4":0.30,"max_items":4} (D6).
//
// v2 (owner, 11 Dec 2026: "more towards these rates", chose "halfway"): the owner's regional rate
// card (db/seeds/delivery/owner_rate_card_regional_2026-12-11.csv, 6 regions x 7 categories) pulls
// v1 halfway towards it:
//   - zone base (treadmill) = halfway between v1 and the card's Large Cardio price, rounded to $x9,
//     for the 6 card regions only (the card's "QLD Regional, Far North, Townsville" column covers both
//     QLD zones); a quote zone moves its guide figure the same way (NT, with no v1 figure, takes the
//     card's). Every other zone, and every zone mode, is unchanged.
//   - size factor = halfway between set B and the card's average ratio to Large Cardio for the
//     category, rounded to 0.05 (factors are shared by all zones). Tiers unchanged.
// A fresh database gets v1 retired + v2 active; one that already has an active version gets v2 as a
// DRAFT for a superadmin to approve.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { roundToNine } from '../lib/deliveryPricing.js';

const DIR = new URL('../db/seeds/delivery/', import.meta.url);
const OUT = new URL('../db/seeds/0021_delivery_rates_v1_seed.sql', import.meta.url);

export const TIERS_V1 = { 2: 0.6, 3: 0.3, 4: 0.3, max_items: 4 };
export const CATEGORY_KEY_BY_LABEL = {
  'Small accessories': 'small-accessories', 'Flooring & mats': 'flooring-mats', 'Rowers & ski ergs': 'rowers-ski',
  Benches: 'benches', 'Spin & air bikes': 'spin-air-bikes', 'Upright & recumbent bikes, UBE': 'upright-recumbent-ube',
  'Ellipticals & cross trainers': 'ellipticals', Treadmills: 'treadmills', 'Stepmills & climbers': 'stepmills',
  'Selectorised single station': 'selectorised', 'Dual / multi-station cable': 'dual-cable',
  'Racks, rigs & Smith machines': 'racks-rigs', 'Plate-loaded & leg press': 'plate-loaded', 'Specialty (reformer, body scan)': 'specialty',
};
const UNASSIGNED = 'Quote on request';

// The owner's card categories → our size categories, and card regions → our zones.
export const CARD_CATEGORY_KEYS = {
  Accessories: ['small-accessories', 'flooring-mats'],
  'Large Cardio': ['treadmills', 'ellipticals', 'stepmills'],
  'Bikes/Rowers': ['spin-air-bikes', 'upright-recumbent-ube', 'rowers-ski'],
  Benches: ['benches'],
  'Strength Machines': ['selectorised', 'plate-loaded'],
  'Racks/Dual Pulleys': ['racks-rigs', 'dual-cable'],
  'Health and Fitness': ['specialty'],
};
const CARD_ZONE_ALIASES = { 'qld-regional': ['qld-regional', 'north-and-far-north-qld'] };
const to05 = (x) => Math.round(x * 20 + 1e-9) / 20;

/** v2 = v1 pulled halfway towards the owner's regional card. Pure. */
export function halfwayTowardsCard(zones, cats, cardCsv) {
  const card = parseCsv(cardCsv);
  const regions = Object.keys(card[0]).filter((k) => k !== 'category');
  const row = (name) => card.find((r) => r.category === name);
  const lc = row('Large Cardio');
  const cardBase = new Map();
  const zoneKeys = new Set(zones.map((z) => z.key));
  for (const r of regions) {
    for (const z of CARD_ZONE_ALIASES[r] || [r]) {
      if (!zoneKeys.has(z)) throw new Error(`rate card region ${r} has no zone ${z}`); // review: never ignore a region silently
      cardBase.set(z, Number(lc[r]));
    }
  }
  const ratio = new Map();
  for (const [name, keys] of Object.entries(CARD_CATEGORY_KEYS)) {
    const r = row(name);
    const avg = regions.reduce((s, z) => s + Number(r[z]) / Number(lc[z]), 0) / regions.length;
    for (const k of keys) ratio.set(k, avg);
  }
  const v2Zones = zones.map((z) => {
    const c = cardBase.get(z.key);
    if (c === undefined) return { ...z };
    if (z.mode === 'quote') return { ...z, guide_figure: roundToNine(((z.guide_figure ?? c) + c) / 2) };
    return { ...z, base_price: roundToNine((z.base_price + c) / 2) };
  });
  const v2Cats = cats.map((c) => (ratio.has(c.key) ? { ...c, factor: to05((c.factor + ratio.get(c.key)) / 2) } : { ...c }));
  return { zones: v2Zones, cats: v2Cats, ratio: Object.fromEntries(ratio) };
}

/** Minimal RFC-4180 CSV parser (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { f += '"'; i += 1; } else if (c === '"') q = false; else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i += 1; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.length > 1 || r[0] !== '');
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

export const zoneKey = (name) => name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const num = (v) => (v === '' || v === undefined ? null : Number(v));
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

export function buildSeed({ zonesCsv, postcodesCsv, factorsCsv } = {}) {
  const zones = parseCsv(zonesCsv ?? readFileSync(new URL('zone_rates_v1.csv', DIR), 'utf8')).map((z, i) => ({
    key: zoneKey(z.zone), name: z.zone, sort: i + 1, mode: z.mode, base_price: num(z.base_price_inc_gst),
    guide_figure: num(z.guide_figure), carrier_cost_ref: num(z.treadmill_carrier_cost), sample_jobs: num(z.single_item_jobs),
  }));
  const zoneByName = new Map(zones.map((z) => [z.name, z]));
  const cats = parseCsv(factorsCsv ?? readFileSync(new URL('category_factors.csv', DIR), 'utf8')).map((c, i) => {
    const key = CATEGORY_KEY_BY_LABEL[c.category];
    if (!key) throw new Error(`unknown category label ${c.category}`);
    return { key, label: c.category, grp: c.group, sort: i + 1, factor: Number(c.option_B_size_cushion) };
  });
  const raw = parseCsv(postcodesCsv ?? readFileSync(new URL('zone_postcodes.csv', DIR), 'utf8'));
  const price = (z) => Number(z.base_price ?? z.guide_figure ?? 0);
  const byPc = new Map();
  const doubles = [];
  let unassigned = 0;
  const skipped = [];
  for (const r of raw) {
    if (r.zone === UNASSIGNED) { unassigned += 1; skipped.push(`${r.postcode} ${r.state} (${String(r.locality).slice(0, 40)})`); continue; }
    const z = zoneByName.get(r.zone);
    if (!z) throw new Error(`postcode ${r.postcode} names unknown zone ${r.zone}`);
    const k = `${r.postcode.padStart(4, '0')}|${r.state}`;
    const prev = byPc.get(k);
    if (!prev) { byPc.set(k, { postcode: r.postcode.padStart(4, '0'), state: r.state, zone: z, localities: r.locality }); continue; }
    const keep = price(z) > price(prev.zone) ? z : prev.zone;
    const loc = [...new Set(`${prev.localities}, ${r.locality}`.split(',').map((s) => s.trim()).filter(Boolean))].sort().join(', ');
    doubles.push({ postcode: prev.postcode, state: r.state, zones: [prev.zone.name, z.name], kept: keep.name });
    byPc.set(k, { ...prev, zone: keep, localities: loc });
  }
  const postcodes = [...byPc.values()].sort((a, b) => a.state.localeCompare(b.state) || a.postcode.localeCompare(b.postcode));

  const v2 = halfwayTowardsCard(zones, cats, readFileSync(new URL('owner_rate_card_regional_2026-12-11.csv', DIR), 'utf8'));
  const versionRates = (label, vz, vc) => [
    `INSERT INTO delivery_zone_rate (rate_version_id, zone_key, mode, base_price, guide_figure, carrier_cost_ref, sample_jobs)
SELECT v.id, z.key, z.mode, z.base_price, z.guide_figure, z.carrier_cost_ref, z.sample_jobs
  FROM delivery_rate_version v, (VALUES\n${vz.map((z) => `    (${lit(z.key)}, ${lit(z.mode)}, ${lit(z.base_price)}::numeric, ${lit(z.guide_figure)}::numeric, ${lit(z.carrier_cost_ref)}::numeric, ${lit(z.sample_jobs)}::int)`).join(',\n')}\n  ) AS z(key, mode, base_price, guide_figure, carrier_cost_ref, sample_jobs)
 WHERE v.label = '${label}'
ON CONFLICT (rate_version_id, zone_key) DO NOTHING;`,
    `INSERT INTO delivery_category_factor (rate_version_id, category_key, factor)
SELECT v.id, c.key, c.factor
  FROM delivery_rate_version v, (VALUES\n${vc.map((c) => `    (${lit(c.key)}, ${c.factor.toFixed(2)}::numeric)`).join(',\n')}\n  ) AS c(key, factor)
 WHERE v.label = '${label}'
ON CONFLICT (rate_version_id, category_key) DO NOTHING;`,
  ];

  const L = [];
  L.push('-- 0021_delivery_rates_v1_seed.sql — GENERATED by scripts/build-delivery-seed.mjs from db/seeds/delivery/*.csv.');
  L.push('-- Do not edit by hand. P37a: the v1 delivery rates (spec 10 Dec 2026) + v2 = v1 halfway towards the owner\'s regional rate card (11 Dec 2026). Idempotent.');
  L.push('-- Run after migration 0021, on Neon dev now and on Production only when the owner merges P37a.');
  L.push('BEGIN;');
  L.push(`INSERT INTO delivery_zone (key, name, sort) VALUES\n${zones.map((z) => `  (${lit(z.key)}, ${lit(z.name)}, ${z.sort})`).join(',\n')}\nON CONFLICT (key) DO NOTHING;`);
  L.push(`INSERT INTO delivery_size_category (key, label, grp, sort) VALUES\n${cats.map((c) => `  (${lit(c.key)}, ${lit(c.label)}, ${lit(c.grp)}, ${c.sort})`).join(',\n')}\nON CONFLICT (key) DO NOTHING;`);
  L.push(`INSERT INTO delivery_zone_postcode (postcode, state, zone_key, localities) VALUES\n${postcodes.map((p) => `  (${lit(p.postcode)}, ${lit(p.state)}, ${lit(p.zone.key)}, ${lit(p.localities)})`).join(',\n')}\nON CONFLICT (postcode, state) DO NOTHING;`);
  L.push(`INSERT INTO delivery_rate_version (label, fitted_from, fitted_to, jobs_used, notes, tiers, status, approved_at)
SELECT 'v1', DATE '2025-09-02', DATE '2026-12-10', 481,
       'v1 from the owner-approved analysis (spec 10 Dec 2026): base = zone treadmill carrier cost x 1.20, set-B size factors, tiers 100/60/30/30, 5+ items quote on request. Back-test on 481 jobs: price/cost 1.19.',
       ${lit(JSON.stringify(TIERS_V1))}::jsonb,
       'retired', NULL
WHERE NOT EXISTS (SELECT 1 FROM delivery_rate_version WHERE label = 'v1');`);
  L.push(...versionRates('v1', zones, cats));
  // Review I1: a superadmin draft made in the rates admin is also called v{n}; if a different "v2"
  // already exists the seed must stop loudly, never skip the halfway rates in silence.
  L.push(`DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM delivery_rate_version WHERE label = 'v2' AND notes NOT LIKE 'v2 (owner, 11 Dec 2026)%') THEN
    RAISE EXCEPTION 'A different rate version is already labelled v2 - rename or discard it, then re-run this seed';
  END IF;
END $$;`);
  L.push(`INSERT INTO delivery_rate_version (label, fitted_from, fitted_to, jobs_used, notes, tiers, status, approved_at)
SELECT 'v2', DATE '2025-09-02', DATE '2026-12-10', 481,
       'v2 (owner, 11 Dec 2026): v1 pulled halfway towards the owner''s regional rate card - regional zone prices and all size factors moved halfway, tiers and zone modes unchanged.',
       ${lit(JSON.stringify(TIERS_V1))}::jsonb,
       CASE WHEN EXISTS (SELECT 1 FROM delivery_rate_version WHERE status = 'active') THEN 'draft' ELSE 'active' END,
       CASE WHEN EXISTS (SELECT 1 FROM delivery_rate_version WHERE status = 'active') THEN NULL ELSE now() END
WHERE NOT EXISTS (SELECT 1 FROM delivery_rate_version WHERE label = 'v2');`);
  L.push(...versionRates('v2', v2.zones, v2.cats));
  L.push('COMMIT;');
  return { sql: `${L.join('\n\n')}\n`, zones, cats, postcodes, doubles, unassigned, skipped, v2 };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { sql, zones, cats, postcodes, doubles, unassigned, skipped, v2 } = buildSeed();
  if (process.argv.includes('--check')) {
    const cur = readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n');
    if (cur !== sql) { console.error('db/seeds/0021_delivery_rates_v1_seed.sql is out of date — run node scripts/build-delivery-seed.mjs'); process.exit(1); }
    console.log('seed SQL is up to date');
  } else {
    writeFileSync(OUT, sql);
    console.log(`wrote seed: ${zones.length} zones, ${cats.length} categories, ${postcodes.length} postcodes (${unassigned} unassigned skipped)`);
    for (const d of doubles) console.log(`  two zones: ${d.postcode} ${d.state} ${d.zones.join(' / ')} → ${d.kept}`);
    for (const k of skipped) console.log(`  not seeded (quote on request, owner to confirm): ${k}`);
    for (const z of v2.zones) { const a = zones.find((x) => x.key === z.key); if (a.base_price !== z.base_price || a.guide_figure !== z.guide_figure) console.log(`  v2 ${z.key}: base ${a.base_price} -> ${z.base_price}, guide ${a.guide_figure} -> ${z.guide_figure}`); }
    for (const c of v2.cats) { const a = cats.find((x) => x.key === c.key); if (a.factor !== c.factor) console.log(`  v2 ${c.key}: x${a.factor} -> x${c.factor}`); }
  }
}
