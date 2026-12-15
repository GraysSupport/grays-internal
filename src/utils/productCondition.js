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

/**
 * The condition a workorder line gets when a product is picked: the product's own. A product with
 * none leaves the line as it was — unless the line's condition was itself pre-filled by an earlier
 * pick (review I2), which is cleared so a stale code never carries over. A condition staff chose by
 * hand (prefilled false) is kept.
 * @returns {{ condition: string, prefilled: boolean }}
 */
export function conditionForPickedProduct(product, current, prefilled = false) {
  const code = product?.condition;
  if (code && LABELS.has(code)) return { condition: code, prefilled: true };
  if (prefilled) return { condition: '', prefilled: false };
  return { condition: current ?? '', prefilled: false };
}

/**
 * P39 (owner approved 14 Dec 2026): the same rule on the workorder EDIT screen's "+ Add Product"
 * row. That row starts on 'New' and its select has no "Not set" option, so where Create would
 * clear a stale pre-filled code to '' the edit row goes back to its own default instead.
 */
export const EDIT_ROW_DEFAULT_CONDITION = 'New';
export function conditionForEditRowPick(product, row) {
  const picked = conditionForPickedProduct(product, row?.condition, row?.condition_prefilled);
  return picked.condition ? picked : { condition: EDIT_ROW_DEFAULT_CONDITION, prefilled: false };
}

/** Products filter: '' = all, 'missing' = no condition, else that code. */
export function matchesConditionFilter(product, filter) {
  if (!filter) return true;
  if (filter === 'missing') return !product?.condition;
  return product?.condition === filter;
}
