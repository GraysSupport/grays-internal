// P42 (owner approved 14 Dec 2026): product delivery size categories for the screens. Same 14 codes,
// labels and order as the database table delivery_size_category (seed 0021) and
// lib/deliveryCategory.js (CRA cannot import lib/).
export const DELIVERY_CATEGORY_OPTIONS = [
  { value: 'small-accessories', label: 'Small accessories' },
  { value: 'flooring-mats', label: 'Flooring & mats' },
  { value: 'rowers-ski', label: 'Rowers & ski ergs' },
  { value: 'benches', label: 'Benches' },
  { value: 'spin-air-bikes', label: 'Spin & air bikes' },
  { value: 'upright-recumbent-ube', label: 'Upright & recumbent bikes, UBE' },
  { value: 'ellipticals', label: 'Ellipticals & cross trainers' },
  { value: 'treadmills', label: 'Treadmills' },
  { value: 'stepmills', label: 'Stepmills & climbers' },
  { value: 'selectorised', label: 'Selectorised single station' },
  { value: 'dual-cable', label: 'Dual / multi-station cable' },
  { value: 'racks-rigs', label: 'Racks, rigs & Smith machines' },
  { value: 'plate-loaded', label: 'Plate-loaded & leg press' },
  { value: 'specialty', label: 'Specialty (reformer, body scan)' },
];

const LABELS = new Map(DELIVERY_CATEGORY_OPTIONS.map((o) => [o.value, o.label]));

/** The readable label; an unknown code shows as itself, none → ''. */
export const deliveryCategoryLabel = (code) => (code ? LABELS.get(code) || code : '');

export const isDeliveryCategory = (code) => LABELS.has(code);

/** Products filter: '' = all, 'missing' = no category, else that code. */
export function matchesDeliveryCategoryFilter(product, filter) {
  if (!filter) return true;
  if (filter === 'missing') return !product?.delivery_category;
  return product?.delivery_category === filter;
}
