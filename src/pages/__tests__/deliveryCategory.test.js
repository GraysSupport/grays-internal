// P42 (owner approved 14 Dec 2026) — product delivery size category on Products.
//   1. The shared helper: the 14 codes (same as delivery_size_category) with readable labels.
//   2. Products → Current stock: a "Delivery category" column and filter (incl. "missing"), kept in
//      the URL (?deliveryCategory=) like the Condition filter; included in Export CSV.
//   3. Product form: edit shows/sends the category ('' = clear); create offers "Work it out from
//      the name" (blank) so the server sets it from the product name.
import React from 'react';
import { render, screen, waitFor, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ProductsPage from '../products/index';
import ProductForm from '../../components/productform';
import { DELIVERY_CATEGORY_OPTIONS, deliveryCategoryLabel, matchesDeliveryCategoryFilter } from '../../utils/deliveryCategory';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'none' })}.${b64({ id: 'SF', access: 'staff', roles: ['staff'] })}.sig`;

const PRODUCTS = [
  { sku: 'LIF-95T', brand: 'Life Fitness', name: '95T Treadmill', stock: 3, price: 6995, condition: 'CS', delivery_category: 'treadmills' },
  { sku: 'MK-BENCH', brand: 'MasterKraft', name: 'Flat Bench', stock: 5, price: 395, condition: 'New', delivery_category: 'benches' },
  { sku: 'PKG-1', brand: 'Grays', name: 'Studio package', stock: 1, price: 9995, condition: null, delivery_category: null },
];

const mockFetch = (rows) => jest.fn(async (url) => {
  const u = String(url);
  const body = u.includes('/api/products') ? rows : [];
  const ok = !u.includes('/api/website-stock');
  return { ok, status: ok ? 200 : 403, json: async () => body, text: async () => JSON.stringify(body) };
});

beforeEach(() => {
  localStorage.setItem('token', TOKEN);
  localStorage.setItem('user', JSON.stringify({ id: 'SF', name: 'Sam', access: 'staff', roles: ['staff'] }));
  global.fetch = mockFetch(PRODUCTS);
});

afterEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
});

describe('helper', () => {
  test('the 14 codes in rate-card order, with readable labels', () => {
    expect(DELIVERY_CATEGORY_OPTIONS).toHaveLength(14);
    expect(DELIVERY_CATEGORY_OPTIONS[0]).toEqual({ value: 'small-accessories', label: 'Small accessories' });
    expect(DELIVERY_CATEGORY_OPTIONS.at(-1).value).toBe('specialty');
    expect(deliveryCategoryLabel('racks-rigs')).toBe('Racks, rigs & Smith machines');
    expect(deliveryCategoryLabel(null)).toBe('');
    expect(deliveryCategoryLabel('mystery')).toBe('mystery');
  });
  test('filter: all / a code / missing', () => {
    expect(matchesDeliveryCategoryFilter({ delivery_category: 'benches' }, '')).toBe(true);
    expect(matchesDeliveryCategoryFilter({ delivery_category: 'benches' }, 'benches')).toBe(true);
    expect(matchesDeliveryCategoryFilter({ delivery_category: 'benches' }, 'treadmills')).toBe(false);
    expect(matchesDeliveryCategoryFilter({ delivery_category: null }, 'missing')).toBe(true);
    expect(matchesDeliveryCategoryFilter({ delivery_category: 'benches' }, 'missing')).toBe(false);
  });
});

describe('Products page', () => {
  const renderAt = (path) => render(
    <MemoryRouter initialEntries={[path]}><ProductsPage /></MemoryRouter>,
  );
  const colIndex = () => screen.getAllByRole('columnheader').findIndex((h) => h.textContent === 'Delivery category');

  test('shows a Delivery category column with the label (blank = "—")', async () => {
    renderAt('/products');
    await screen.findByText('LIF-95T');
    expect(screen.getByRole('columnheader', { name: 'Delivery category' })).toBeInTheDocument();
    const row = screen.getByText('MK-BENCH').closest('tr');
    expect(within(row).getAllByRole('cell')[colIndex()].textContent).toBe('Benches');
    const blank = screen.getByText('PKG-1').closest('tr');
    expect(within(blank).getAllByRole('cell')[colIndex()].textContent).toBe('—');
  });

  test('the filter narrows the list, including "missing", and is read from the URL', async () => {
    renderAt('/products?deliveryCategory=treadmills');
    await screen.findByText('LIF-95T');
    expect(screen.queryByText('MK-BENCH')).not.toBeInTheDocument();
    const filter = screen.getByLabelText('Delivery category filter');
    expect(filter.value).toBe('treadmills');
    fireEvent.change(filter, { target: { value: 'missing' } });
    await waitFor(() => expect(screen.getByText('PKG-1')).toBeInTheDocument());
    expect(screen.queryByText('LIF-95T')).not.toBeInTheDocument();
    fireEvent.change(filter, { target: { value: '' } });
    await waitFor(() => expect(screen.getByText('MK-BENCH')).toBeInTheDocument());
  });

  test('before database update 0021 (no delivery_category key) column, filter and URL filter are ignored', async () => {
    global.fetch = mockFetch(PRODUCTS.map(({ delivery_category, ...p }) => p));
    renderAt('/products?deliveryCategory=benches');
    await screen.findByText('LIF-95T');
    expect(screen.queryByRole('columnheader', { name: 'Delivery category' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Delivery category filter')).not.toBeInTheDocument();
    expect(screen.getByText('PKG-1')).toBeInTheDocument();
  });

  test('Export CSV includes the Delivery category code', async () => {
    const blobs = [];
    const RealBlob = global.Blob;
    global.Blob = class { constructor(parts) { blobs.push(parts.join('')); } };
    global.URL.createObjectURL = jest.fn(() => 'blob:x');
    global.URL.revokeObjectURL = jest.fn();
    try {
      renderAt('/products');
      await screen.findByText('LIF-95T');
      fireEvent.click(screen.getByRole('button', { name: /export csv/i }));
      const csv = blobs.join('');
      expect(csv.split('\r\n')[0]).toContain('"Delivery category"');
      expect(csv).toContain('"benches"');
    } finally {
      global.Blob = RealBlob;
    }
  });
});

describe('Product form', () => {
  // Review M6: let the form's /api/brands load settle inside act() (no act warnings).
  const renderForm = async (ui) => { const r = render(ui); await act(async () => {}); return r; };
  test('edit: shows the category and sends it; blank clears it', async () => {
    const onSubmit = jest.fn();
    await renderForm(<ProductForm initialValues={{ sku: 'X', name: 'n', brand: '', stock: 1, price: 2, condition: null, delivery_category: 'benches' }} onSubmit={onSubmit} />);
    const sel = screen.getByLabelText('Delivery category');
    expect(sel.value).toBe('benches');
    fireEvent.change(sel, { target: { value: 'racks-rigs' } });
    fireEvent.submit(sel.closest('form'));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ delivery_category: 'racks-rigs' }));
    fireEvent.change(sel, { target: { value: '' } });
    fireEvent.submit(sel.closest('form'));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ delivery_category: '' }));
  });
  test('edit: a product with no category shows "Not set"', async () => {
    await renderForm(<ProductForm initialValues={{ sku: 'X', name: 'n', brand: '', stock: 1, price: 2, delivery_category: null }} onSubmit={() => {}} />);
    const sel = screen.getByLabelText('Delivery category');
    expect(sel.value).toBe('');
    expect(within(sel).getByRole('option', { name: 'Not set' })).toBeInTheDocument();
  });
  test('edit: loaded before 0021 (no key) → field hidden and never sent', async () => {
    const onSubmit = jest.fn();
    await renderForm(<ProductForm initialValues={{ sku: 'X', name: 'n', brand: '', stock: 1, price: 2 }} onSubmit={onSubmit} />);
    expect(screen.queryByLabelText('Delivery category')).not.toBeInTheDocument();
    fireEvent.submit(screen.getByPlaceholderText('Name').closest('form'));
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('delivery_category');
  });
  test('create: blank means "work it out from the name"', async () => {
    await renderForm(<ProductForm onSubmit={() => {}} />);
    const sel = screen.getByLabelText('Delivery category');
    expect(sel.value).toBe('');
    expect(within(sel).getByRole('option', { name: /work it out from the name/i })).toBeInTheDocument();
  });
});
