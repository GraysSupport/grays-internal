// P59 (owner request 18 Dec 2026) — the collection extraction difference (actual − estimated) is split
// across the items by equipment size, using the same size factors as the delivery quote (active rate
// version), instead of equally per unit. OTHER lines get nothing (as before); a product with no
// category counts as 1.00. The total handed out always equals the difference.
import { extractionShares, splitWeight } from '../../utils/extractionSplit';

const FACTORS = { treadmills: 1, benches: 0.75, 'racks-rigs': 1.3, selectorised: 1.1 };

describe('extractionShares', () => {
  test('weights each unit by its category factor and hands out exactly the difference', () => {
    const items = [
      { product_sku: 'TM', quantity: 2, delivery_category: 'treadmills' },
      { product_sku: 'BN', quantity: 1, delivery_category: 'benches' },
      { product_sku: 'RK', quantity: 1, delivery_category: 'racks-rigs' },
    ];
    // weighted units = 2×1 + 0.75 + 1.3 = 4.05
    const s = extractionShares(items, 405, FACTORS);
    expect(s[0]).toBeCloseTo(100, 6);
    expect(s[1]).toBeCloseTo(75, 6);
    expect(s[2]).toBeCloseTo(130, 6);
    const handedOut = items.reduce((a, it, i) => a + it.quantity * s[i], 0);
    expect(handedOut).toBeCloseTo(405, 6);
  });

  test('OTHER lines get nothing and do not count', () => {
    const items = [
      { product_sku: 'OTHER', quantity: 5, delivery_category: null },
      { product_sku: 'TM', quantity: 1, delivery_category: 'treadmills' },
    ];
    expect(extractionShares(items, 300, FACTORS)).toEqual([0, 300]);
  });

  test('no category, or an unknown one, counts as 1.00', () => {
    expect(splitWeight(null, FACTORS)).toBe(1);
    expect(splitWeight('mystery', FACTORS)).toBe(1);
    expect(splitWeight('benches', FACTORS)).toBe(0.75);
  });

  test('no factors available (before the rate card exists) falls back to the old equal split', () => {
    const items = [
      { product_sku: 'A', quantity: 1, delivery_category: 'benches' },
      { product_sku: 'B', quantity: 3, delivery_category: 'racks-rigs' },
    ];
    expect(extractionShares(items, 400, null)).toEqual([100, 100]);
  });

  test('a saving (actual below estimate) is spread the same way, as a negative', () => {
    const items = [
      { product_sku: 'TM', quantity: 1, purchase_price: 1000, delivery_category: 'treadmills' },
      { product_sku: 'BN', quantity: 1, purchase_price: 500, delivery_category: 'benches' },
    ];
    const s = extractionShares(items, -175, FACTORS);
    expect(s[0]).toBeCloseTo(-100, 6);
    expect(s[1]).toBeCloseTo(-75, 6);
  });

  // Owner decision 18 Dec 2026: "Cap at $0". A saving never takes an item below $0; what it can't
  // absorb moves to the other items by size, so the total still equals the difference.
  test('a saving never takes an item below $0 — the rest moves to the others by size', () => {
    const items = [
      { product_sku: 'RK', quantity: 1, purchase_price: 50, delivery_category: 'racks-rigs' },
      { product_sku: 'TM', quantity: 2, purchase_price: 1000, delivery_category: 'treadmills' },
    ];
    // uncapped: weighted units 3.3 → rack −393.94, treadmill −303.03 each; rack would go to −343.94
    const s = extractionShares(items, -1000, FACTORS);
    expect(s[0]).toBeCloseTo(-50, 6); // rack stops at $0 effective
    expect(s[1]).toBeCloseTo(-475, 6); // treadmills absorb the remaining 950 between them
    const handedOut = items.reduce((a, it, i) => a + it.quantity * s[i], 0);
    expect(handedOut).toBeCloseTo(-1000, 6);
  });

  test('if every item reaches $0 the rest of the saving is dropped (never negative)', () => {
    const items = [
      { product_sku: 'A', quantity: 1, purchase_price: 50, delivery_category: 'benches' },
      { product_sku: 'B', quantity: 2, purchase_price: 20, delivery_category: 'racks-rigs' },
    ];
    const s = extractionShares(items, -5000, FACTORS);
    expect(s).toEqual([-50, -20]);
  });

  test('the cap is a no-op for extra cost and when nothing goes below $0', () => {
    const items = [
      { product_sku: 'TM', quantity: 2, purchase_price: 1000, delivery_category: 'treadmills' },
      { product_sku: 'BN', quantity: 1, purchase_price: 500, delivery_category: 'benches' },
    ];
    const s = extractionShares(items, -275, FACTORS);
    expect(s[0]).toBeCloseTo(-100, 6);
    expect(s[1]).toBeCloseTo(-75, 6);
  });

  test('nothing to spread over → zeros, never NaN', () => {
    expect(extractionShares([], 500, FACTORS)).toEqual([]);
    expect(extractionShares([{ product_sku: 'OTHER', quantity: 2 }], 500, FACTORS)).toEqual([0]);
  });
});
