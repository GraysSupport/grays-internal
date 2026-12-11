// scripts/delivery-pricing-smoke.mjs — offline smoke for P37a (owner-approved spec 10 Dec 2026,
// feature-plan-2026-12-10-delivery-calculator-p37.md): the pure delivery pricing library and the
// product-name → size-category rules. No database, no network, no AI.
//
//   node scripts/delivery-pricing-smoke.mjs

const P = await import('../lib/deliveryPricing.js');
const C = await import('../lib/deliveryCategory.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const TIERS = { 2: 0.6, 3: 0.3, 4: 0.3, max_items: 4 };
const MELB = { key: 'melbourne-metro', name: 'Melbourne Metro', mode: 'fixed', base_price: 309, guide_figure: null };
const NSWR = { key: 'nsw-regional', name: 'NSW Regional', mode: 'guide', base_price: 599, guide_figure: null };
const FNQ = { key: 'north-far-north-qld', name: 'North & Far North QLD', mode: 'quote', base_price: null, guide_figure: 1949 };
const NT = { key: 'northern-territory', name: 'Northern Territory', mode: 'quote', base_price: null, guide_figure: null };
const item = (label, factor, qty = 1, category = 'x') => ({ label, category, factor, qty });
const TM = item('Treadmill', 1.0, 1, 'treadmills');

console.log('rounding + money');
for (const [x, want] of [[309, 309], [474, 479], [475.9, 479], [476, 479], [481, 479], [484, 489], [485, 489], [581.0, 579], [1219, 1219], [5, 9], [0, 0]]) {
  check(`roundToNine(${x}) = ${want}`, P.roundToNine(x) === want, String(P.roundToNine(x)));
}
check('formatAud(1219) = $1,219', P.formatAud(1219) === '$1,219');
check('formatAud(309) = $309', P.formatAud(309) === '$309');
check('formatAud(12.5) = $12.50 (cents only when not whole)', P.formatAud(12.5) === '$12.50');

console.log('\nworked examples (spec §4.8, Melbourne Metro)');
{
  const q = P.priceQuote({ zone: MELB, items: [TM], tiers: TIERS });
  check('treadmill → $309, fixed', q.mode === 'fixed' && q.total === 309 && q.flags.length === 0, JSON.stringify(q));
  const q2 = P.priceQuote({ zone: MELB, items: [item('Upright bike', 0.9, 1, 'upright'), TM], tiers: TIERS });
  check('treadmill + upright bike → $479 (biggest first: 1.00 + 0.90×0.60)', q2.total === 479, JSON.stringify(q2));
  check('…lines sorted biggest factor first, shares 1.00 / 0.60', q2.lines[0].label === 'Treadmill' && q2.lines[0].share === 1 && q2.lines[1].share === 0.6);
  const q3 = P.priceQuote({ zone: MELB, items: [item('Bench', 0.7, 2, 'benches'), item('Dual adjustable pulley', 1.25, 1, 'dual-cable')], tiers: TIERS });
  check('dual adjustable pulley + 2 benches → $579 (qty expands)', q3.total === 579 && q3.lines.length === 3, JSON.stringify(q3));
}

console.log('\nzone modes');
{
  const g = P.priceQuote({ zone: NSWR, items: [TM], tiers: TIERS });
  check('guide zone → priced, mode guide, flagged "logistics to confirm"', g.mode === 'guide' && g.total === 599 && g.flags.includes('guide') && /logistics to confirm/i.test(g.message));
  const f = P.priceQuote({ zone: FNQ, items: [TM], tiers: TIERS });
  check('quote zone with data → no total, guide $1,949', f.mode === 'quote' && f.total === null && f.guide === 1949 && /quote on request/i.test(f.message), JSON.stringify(f));
  const n = P.priceQuote({ zone: NT, items: [TM], tiers: TIERS });
  check('quote zone without data (NT) → no total, no guide', n.mode === 'quote' && n.total === null && n.guide === null);
  const u = P.priceQuote({ zone: null, items: [TM], tiers: TIERS });
  check('unknown postcode → quote on request, flagged', u.mode === 'quote' && u.total === null && u.flags.includes('unknown_postcode'));
}

console.log('\n5+ items, uncategorised, installation');
{
  const five = P.priceQuote({ zone: MELB, items: [item('Bike', 0.8, 5, 'spin')], tiers: TIERS });
  // 309 × 0.8 × (1 + 0.6 + 0.3 + 0.3 + 0.3) = 618 → 619
  check('5 items → still priced, extra items at 30% (owner, 11 Dec 2026)', five.mode === 'fixed' && five.total === 619 && five.guide === null && five.flags.includes('five_plus'), JSON.stringify(five));
  check('… with the "may be inaccurate — quote separately to confirm" warning', /Quotes for 5 or more items may be inaccurate — please quote separately to confirm\./.test(five.message), five.message);
  check('… and the copy text never states it as a firm price', /an estimate for this many items; our logistics team will confirm/.test(P.quoteText(five)) && /\$619/.test(P.quoteText(five)));
  const tm5 = P.priceQuote({ zone: MELB, items: [item('Treadmill', 1, 5, 'treadmills')], tiers: TIERS });
  check('5 treadmills, Melbourne Metro → 309 × (1 + 0.6 + 0.3 × 3) = 772.50 → $769', tm5.mode === 'fixed' && tm5.total === 769 && tm5.lines.map((l) => l.share).join() === '1,0.6,0.3,0.3,0.3', JSON.stringify(tm5));
  const four = P.priceQuote({ zone: MELB, items: [item('Bike', 0.8, 4, 'spin')], tiers: TIERS });
  check('4 items still priced (max_items 4)', four.mode === 'fixed' && four.total === P.roundToNine(309 * 0.8 * 2.2));
  const unc = P.priceQuote({ zone: MELB, items: [item('Mystery', null, 1, null)], tiers: TIERS });
  check('uncategorised item → priced as a treadmill (×1.00) and flagged', unc.total === 309 && unc.flags.includes('uncategorised') && unc.lines[0].factor === 1);
  const inst = P.priceQuote({ zone: MELB, items: [TM], tiers: TIERS, installation: true });
  check('installation → price unchanged + "Installation: logistics to quote"', inst.total === 309 && inst.flags.includes('installation') && /Installation: logistics to quote/.test(inst.message));
  const none = P.priceQuote({ zone: MELB, items: [], tiers: TIERS });
  check('no items → error, no price', none.mode === 'error' && none.total === null);
  check('never offers free delivery or reads a workorder', !/free/i.test(JSON.stringify(inst)));
  const g5 = P.priceQuote({ zone: NSWR, items: [item('Bike', 0.8, 5, 'spin')], tiers: TIERS });
  check('guide zone + 5 items → guide price + the 5+ warning', g5.mode === 'guide' && g5.total === P.roundToNine(599 * 0.8 * 2.5) && g5.flags.includes('five_plus') && /logistics to confirm/.test(g5.message) && /may be inaccurate/.test(g5.message));
  const big = P.priceQuote({ zone: MELB, items: [item('Plate', 0.5, 1000000, 'small-accessories')], tiers: TIERS });
  check('absurd quantity → error, no huge array', big.mode === 'error' && /Too many items/.test(big.message));
  check('error quote text says what to do + phone', /Too many items/.test(P.quoteText(big)) && /1300 769 556/.test(P.quoteText(big)));
}

console.log('\nzone pick + quote text');
check('pickZone: none → null', P.pickZone([]) === null);
check('pickZone: two zones → the dearer', P.pickZone([{ zone_key: 'a', base_price: 599 }, { zone_key: 'b', base_price: 799 }]) === 'b');
check('pickZone: a quote zone counts at its guide figure', P.pickZone([{ zone_key: 'q', base_price: null, guide_figure: 1949 }, { zone_key: 'r', base_price: 1219 }]) === 'q');
{
  const t = P.quoteText(P.priceQuote({ zone: MELB, items: [TM], tiers: TIERS }), { zoneName: 'Melbourne Metro', postcode: '3025' });
  check('quote text: price, GST inc., phone 1300 769 556, no shipping-time promise',
    /\$309/.test(t) && /GST/i.test(t) && /1300 769 556/.test(t) && /from first payment/.test(t) && !/ships? (in|within)/i.test(t), t);
  const tq = P.quoteText(P.priceQuote({ zone: NT, items: [TM], tiers: TIERS }), { zoneName: 'Northern Territory', postcode: '0810' });
  check('quote text for quote-on-request says so', /quote on request/i.test(tq) && /1300 769 556/.test(tq), tq);
}

console.log('\nname → size category (port of scripts/categories.py)');
for (const [name, want] of [
  ['Life Fitness 95T Treadmill', 'treadmills'], ['Technogym Dual Adjustable Pulley', 'dual-cable'],
  ['Hammer Strength Power Rack', 'racks-rigs'], ['Flat Bench', 'benches'], ['Keiser M3i Indoor Cycle', 'spin-air-bikes'],
  ['Concept2 Rower Model D', 'rowers-ski'], ['45 Degree Leg Press', 'plate-loaded'], ['Life Fitness Lat Pulldown', 'selectorised'],
  ['Precor AMT 885', 'ellipticals'], ['StairMaster Stepmill', 'stepmills'], ['Life Fitness 95C Upright Bike', 'upright-recumbent-ube'],
  ['Rubber Flooring Tiles', 'flooring-mats'], ['Hex Dumbbell Set', 'small-accessories'], ['Pilates Reformer', 'specialty'],
  ['Mystery Widget', null], ['Hammer Strength Flat Bench', 'benches'], ['Smith Machine', 'racks-rigs'], ['Flat Bench Press', 'benches'],
]) {
  check(`"${name}" → ${want}`, C.categoriseName(name) === want, String(C.categoriseName(name)));
}
check('14 category keys, in spec order', C.CATEGORY_KEYS.length === 14 && new Set(C.CATEGORY_KEYS).size === 14);

console.log(`\ndelivery-pricing smoke: ${passed} checks passed`);
