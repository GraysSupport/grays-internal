// P54 (owner request 18 Dec 2026) — Collection page: the extraction difference is shown per item,
// split by equipment size (the delivery quote's size factors), no formula on screen.
import React from 'react';
import { render, screen, within, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import CollectionDetailPage from '../delivery_operations/collections/[id]';

jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));
jest.mock('../../components/CollectionWebsitePanel', () => () => null);
jest.mock('../../components/CreateProductModal', () => () => null);
jest.mock('../../components/backbutton', () => () => null);
jest.mock('../../components/homebutton', () => () => null);
jest.mock('../../components/WorkshopBlocked', () => ({ blockWorkshop: (C) => C }));

const COLL = { id: 134, name: 'Hawkesbury Oasis Aquatic Centre', status: 'Confirmed', collection_date: '2027-01-11',
  est_extraction: '2200.00', act_extraction: '2605.00', inventory_applied_at: null };
const ITEMS = [
  { collection_items_id: 1, product_sku: 'TM', quantity: 2, purchase_price: '1000.00', name: 'Treadmill', delivery_category: 'treadmills' },
  { collection_items_id: 2, product_sku: 'BN', quantity: 1, purchase_price: '50.00', name: 'Bench', delivery_category: 'benches' },
  { collection_items_id: 3, product_sku: 'RK', quantity: 1, purchase_price: '50.00', name: 'Half Rack', delivery_category: 'racks-rigs' },
  { collection_items_id: 4, product_sku: 'OTHER', quantity: 1, purchase_price: '20.00', custom_description: 'Spare cables' },
];
const PRODUCTS = [
  { sku: 'TM', name: 'Treadmill', delivery_category: 'treadmills' },
  { sku: 'BN', name: 'Bench', delivery_category: 'benches' },
  { sku: 'RK', name: 'Half Rack', delivery_category: 'racks-rigs' },
  { sku: 'OTHER', name: 'Other' },
];
const FACTORS = { treadmills: 1, benches: 0.75, 'racks-rigs': 1.3 };

const json = (body, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve(body) });

function setup(factors = FACTORS) {
  global.fetch = jest.fn((url) => {
    const u = String(url);
    if (u.includes('/api/collections?id=134')) return json({ collection: COLL, items: ITEMS, extraction_factors: factors });
    if (u.includes('/api/products')) return json(PRODUCTS);
    if (u.includes('/api/lots')) return json([]);
    return json({});
  });
  localStorage.setItem('user', JSON.stringify({ id: 'GS', access: 'superadmin' }));
  render(
    <MemoryRouter initialEntries={['/collections/134']}>
      <Routes><Route path="/collections/:id" element={<CollectionDetailPage />} /></Routes>
    </MemoryRouter>
  );
}

const rowFor = (sku) => screen.getAllByRole('row').find((r) => within(r).queryAllByRole('cell')[0]?.textContent === sku);
const cells = (sku) => within(rowFor(sku)).getAllByRole('cell').map((c) => c.textContent);

afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

test('each item carries its size-weighted share of the $405 difference', async () => {
  setup();
  await screen.findByText('Collection #134');
  // weighted units = 2×1.00 + 0.75 + 1.30 = 4.05 → $100 per treadmill, $75 bench, $130 rack
  expect(cells('TM')[4]).toMatch(/100\.00/);
  expect(cells('TM')[5]).toMatch(/1,100\.00/);
  expect(cells('BN')[4]).toMatch(/75\.00/);
  expect(cells('BN')[5]).toMatch(/125\.00/);
  expect(cells('RK')[4]).toMatch(/130\.00/);
  expect(cells('OTHER')[4]).toBe('—');
  // grand total = purchases 2,120 + difference 405
  expect(screen.getByText(/2,525\.00/)).toBeInTheDocument();
});

test('no explanation of the formula and no single "per unit" figure on screen', async () => {
  setup();
  await screen.findByText('Collection #134');
  expect(screen.queryByText(/Extraction \/ Unit \(live\)/i)).toBeNull();
  expect(screen.queryByText(/factor/i)).toBeNull();
});

test('changing Actual Extraction re-splits live', async () => {
  setup();
  await screen.findByText('Collection #134');
  const actual = screen.getAllByRole('spinbutton')[1];
  fireEvent.change(actual, { target: { value: '3010' } }); // difference 810 → double
  await waitFor(() => expect(cells('RK')[4]).toMatch(/260\.00/));
  expect(cells('BN')[4]).toMatch(/150\.00/);
});

test("the product's current category wins over the one on the line (review m5)", async () => {
  const saved = PRODUCTS[1].delivery_category;
  PRODUCTS[1].delivery_category = 'racks-rigs'; // bench re-categorised on Products since the line was saved
  try {
    setup();
    await screen.findByText('Collection #134');
    // weighted units = 2 + 1.30 + 1.30 = 4.6 → bench now takes 405 × 1.3 / 4.6
    expect(cells('BN')[4]).toMatch(/114\.46/);
  } finally {
    PRODUCTS[1].delivery_category = saved;
  }
});

test('without size factors it falls back to the old equal split', async () => {
  setup(null);
  await screen.findByText('Collection #134');
  // 4 units share 405 equally
  expect(cells('BN')[4]).toMatch(/101\.25/);
  expect(cells('RK')[4]).toMatch(/101\.25/);
});
