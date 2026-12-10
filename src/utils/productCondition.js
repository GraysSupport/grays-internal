// P34 (owner approved 10 Dec 2026): product condition codes for the screens. Same set and order as
// the database enum (condition_enum) and lib/productCondition.js.
export const CONDITION_OPTIONS = [
  { value: 'New', label: 'Brand New' },
  { value: 'Reco', label: 'Reconditioned' },
  { value: 'CS', label: 'Cleaned & Serviced' },
  { value: 'AT', label: 'As Traded' },
  { value: 'CCG', label: 'Check, Clean and Go' },
  { value: 'NA', label: 'Not applicable' },
];

const LABELS = new Map(CONDITION_OPTIONS.map((o) => [o.value, o.label]));

export const conditionLabel = (code) => (code && LABELS.get(code)) || '';

/** The condition a workorder line gets when a product is picked: the product's own, else unchanged. */
export function conditionForPickedProduct(product, current) {
  const code = product?.condition;
  return code && LABELS.has(code) ? code : (current ?? '');
}

/** Products filter: '' = all, 'missing' = no condition, else that code. */
export function matchesConditionFilter(product, filter) {
  if (!filter) return true;
  if (filter === 'missing') return !product?.condition;
  return product?.condition === filter;
}
