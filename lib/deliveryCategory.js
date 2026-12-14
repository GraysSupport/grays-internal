// lib/deliveryCategory.js — P37a: product name → delivery size category. A faithful port of the
// owner-approved analysis rules (grays-delivery-calculator/scripts/categories.py, 10 Dec 2026).
// First matching rule wins; no match → null. P42: staff set/fix it on Products; new products get
// one from these rules; a quote prices a product with none from its name (flagged "please check"),
// and only a name no rule matches is priced as a treadmill with a warning.
const B = '\\b';
const rx = (s) => new RegExp(s, 'i');

export const CATEGORY_RULES = [
  ['dual-cable', rx(`(dual adjustable pulley|${B}dap${B}|functional trainer|crossover|fts glide|multi[- ]?gym|multi[- ]?station|\\d ?station|jungle|kinesis|cable station|cable pull station|multi flight|multi-flight|${B}combo${B}|2 in 1|dual|unica)`)],
  ['racks-rigs', rx(`(smith|${B}rack|${B}rig${B}|power ?cage|${B}cage${B}|power tower|platform|squat stand)`)],
  ['plate-loaded', rx(`(leg press|hack squat|plate[- ]?loaded|hammer strength(?!.*bench)|linear|iso[- ]?lateral|belt squat|pendulum|${B}sled${B}|calf raise|v[- ]?squat|t[- ]?bar)`)],
  ['stepmills', rx(`(stepmill|climbmill|${B}climb|powermill|${B}stair|stepper)`)],
  ['treadmills', rx(`(treadmill|treamdill|${B}run${B}|skillrun|skillmill|${B}curve${B}|${B}mill${B}|${B}95t${B})`)],
  ['ellipticals', rx(`(elliptical|cross ?trainer|${B}amt${B}|adaptive motion|${B}efx${B}|synchro|${B}vario${B}|${B}wave${B}|arc trainer|latitude|alpine trainer|${B}95x${B})`)],
  ['rowers-ski', rx('(rower|rowing|ski ?erg|ski trainer|skillrow)')],
  ['spin-air-bikes', rx(`(${B}spin|${B}ic\\d|indoor cycle|group cycle|airdyne|air ?bike|assault|echo bike|wattbike|keiser|${B}stages${B}|body bike)`)],
  ['upright-recumbent-ube', rx(`(${B}bike|cycle|recumbent|upright|${B}ube${B}|arm grinder|hand krank|ergometer|${B}95c${B}|${B}95r${B})`)],
  ['benches', rx(`(${B}bench|preacher|hyper|${B}ghd${B}|glute ham|roman chair|${B}vkr${B}|captain|dip station|ab board|hip thrust)`)],
  ['selectorised', rx(`(pulldown|${B}row${B}|press|curl|extension|${B}fly|pec|delt|abduct|adduct|${B}leg${B}|glute|calf|chest|shoulder|${B}lat${B}|tricep|bicep|${B}ab${B}|abdominal|crunch|torso|${B}back${B}|pullover|chin|${B}dip${B}|selection|pulley|lateral raise|machine|squat)`)],
  ['flooring-mats', rx(`(${B}matt?s?${B}|flooring|tiles?)`)],
  ['small-accessories', rx(`(dumbbell|${B}db${B}|kettle ?bell|weight ?plate|bumper|${B}plates?${B}|ball|${B}bands?${B}|${B}ropes?${B}|collar|barbell|${B}bars?${B}|boxing bag|punch|jammer|aerobic step|${B}step${B})`)],
  ['specialty', rx('(reformer|pilates|inbody|biometric)')],
];

/** The 14 keys in spec §4.2 order (smallest factor first). */
export const CATEGORY_KEYS = ['small-accessories', 'flooring-mats', 'rowers-ski', 'benches', 'spin-air-bikes', 'upright-recumbent-ube',
  'ellipticals', 'treadmills', 'specialty', 'stepmills', 'selectorised', 'dual-cable', 'plate-loaded', 'racks-rigs'];

export function categoriseName(name) {
  const t = String(name ?? '').toLowerCase();
  if (!t.trim()) return null;
  for (const [key, re] of CATEGORY_RULES) if (re.test(t)) return key;
  return null;
}

// P42 (owner approved 14 Dec 2026): staff set a product's category on Products.
const KEY_BY_LOWER = new Map(CATEGORY_KEYS.map((k) => [k, k]));

/** '' / null / undefined → null (clear). A known code (any case, trimmed) → that code. Else throws. */
export function normaliseDeliveryCategory(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim().toLowerCase();
  if (!s) return null;
  const key = KEY_BY_LOWER.get(s);
  if (!key) {
    const e = new Error(`Delivery category must be one of ${CATEGORY_KEYS.join(', ')} (or blank)`);
    e.code = 'BAD_DELIVERY_CATEGORY';
    throw e;
  }
  return key;
}

/** Does product.delivery_category exist yet? (Migration 0021.) */
export async function productHasDeliveryCategory(client) {
  const r = await client.query(
    `/* p42:has-delivery-category */ SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.product') AND attname = 'delivery_category' AND NOT attisdropped) AS has`
  );
  return r.rows?.[0]?.has === true;
}

/**
 * P42b: the category a quote prices a product as — its own, else worked out from its name, else null.
 * `guessed` is true when it came from the name (review I1: the quote flags it for checking).
 * @returns {{ key: string|null, guessed: boolean }}
 */
export function categoryForQuote(product) {
  if (product?.delivery_category) return { key: product.delivery_category, guessed: false };
  const key = categoriseName(product?.name);
  return { key, guessed: Boolean(key) };
}
