// P34 (owner approved 10 Dec 2026) — product condition on the screen.
//   1. The shared helper: codes, labels, and what a picked product does to a workorder line.
//   2. Products → Current stock: a Condition column and a Condition filter (incl. "Missing"), kept
//      in the URL (?condition=) like the in-stock filter.
//   3. Create workorder: picking a product pre-fills that line's condition from the product; staff
//      can still change it; a product with no condition leaves the line as it was (blank).
import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ProductsPage from '../products/index';
import CreateWorkorderPage from '../create_workorder';
import ProductForm from '../../components/productform';
import { CONDITION_OPTIONS, conditionLabel, conditionForPickedProduct, matchesConditionFilter } from '../../utils/productCondition';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `${b64({ alg: 'none' })}.${b64({ id: 'GS', access: 'superadmin', roles: ['superadmin'] })}.sig`;

const PRODUCTS = [
  { sku: 'LIF-95T', brand: 'Life Fitness', name: '95T Treadmill', stock: 3, price: 6995, condition: 'CS' },
  { sku: 'MK-BENCH', brand: 'MasterKraft', name: 'Flat Bench', stock: 5, price: 395, condition: 'New' },
  { sku: 'TG-RUN', brand: 'Technogym', name: 'Run Excite', stock: 1, price: 3995, condition: null },
];

beforeEach(() => {
  localStorage.setItem('token', TOKEN);
  localStorage.setItem('user', JSON.stringify({ id: 'GS', name: 'Nick', access: 'superadmin', roles: ['superadmin'] }));
  global.fetch = jest.fn(async (url) => {
    const u = String(url);
    const body = u.includes('/api/products') ? PRODUCTS : u.includes('/api/users') ? [{ id: 'GS', name: 'Nick', access: 'superadmin' }] : [];
    const ok = !u.includes('/api/website-stock');
    return { ok, status: ok ? 200 : 403, json: async () => body, text: async () => JSON.stringify(body) };
  });
});

afterEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
});

describe('helper', () => {
  test('the six codes in condition_enum order, with readable labels', () => {
    expect(CONDITION_OPTIONS.map((o) => o.value)).toEqual(['New', 'Reco', 'CS', 'AT', 'CCG', 'NA']);
    expect(conditionLabel('CS')).toBe('Cleaned & Serviced');
    expect(conditionLabel('Reco')).toBe('Reconditioned');
    expect(conditionLabel(null)).toBe('');
  });
  test('picking a product with a condition fills the line (and marks it pre-filled)', () => {
    expect(conditionForPickedProduct({ condition: 'AT' }, '')).toEqual({ condition: 'AT', prefilled: true });
    expect(conditionForPickedProduct({ condition: 'AT' }, 'CS', false)).toEqual({ condition: 'AT', prefilled: true });
  });
  test('a product with no (or an unknown) condition leaves a hand-picked/blank line as it was', () => {
    expect(conditionForPickedProduct({ condition: null }, '')).toEqual({ condition: '', prefilled: false });
    expect(conditionForPickedProduct({}, 'Reco', false)).toEqual({ condition: 'Reco', prefilled: false });
    expect(conditionForPickedProduct({ condition: 'Excellent' }, '')).toEqual({ condition: '', prefilled: false });
    expect(conditionForPickedProduct(null, '')).toEqual({ condition: '', prefilled: false });
  });
  test('review I2: a pre-filled condition is cleared when re-picking a product with none', () => {
    expect(conditionForPickedProduct({ condition: null }, 'CS', true)).toEqual({ condition: '', prefilled: false });
  });
  test('filter: all / a code / missing', () => {
    expect(matchesConditionFilter({ condition: 'CS' }, '')).toBe(true);
    expect(matchesConditionFilter({ condition: 'CS' }, 'CS')).toBe(true);
    expect(matchesConditionFilter({ condition: 'CS' }, 'AT')).toBe(false);
    expect(matchesConditionFilter({ condition: null }, 'missing')).toBe(true);
    expect(matchesConditionFilter({ condition: 'New' }, 'missing')).toBe(false);
  });
});

describe('Products page', () => {
  const renderAt = (path) => render(
    <MemoryRouter initialEntries={[path]}><ProductsPage /></MemoryRouter>,
  );

  test('shows a Condition column with the code and its label', async () => {
    renderAt('/products');
    await screen.findByText('LIF-95T');
    expect(screen.getByRole('columnheader', { name: 'Condition' })).toBeInTheDocument();
    const row = screen.getByText('LIF-95T').closest('tr');
    expect(within(row).getByText('CS')).toBeInTheDocument();
    expect(within(row).getByText('CS').getAttribute('title')).toBe('Cleaned & Serviced');
    const blank = screen.getByText('TG-RUN').closest('tr');
    const idx = screen.getAllByRole('columnheader').findIndex((h) => h.textContent === 'Condition');
    expect(within(blank).getAllByRole('cell')[idx].textContent).toBe('—');
  });

  test('the Condition filter narrows the list, including "Missing"', async () => {
    renderAt('/products');
    await screen.findByText('LIF-95T');
    const filter = screen.getByLabelText('Condition filter');
    fireEvent.change(filter, { target: { value: 'missing' } });
    await waitFor(() => expect(screen.queryByText('LIF-95T')).not.toBeInTheDocument());
    expect(screen.getByText('TG-RUN')).toBeInTheDocument();
    fireEvent.change(filter, { target: { value: 'New' } });
    await waitFor(() => expect(screen.getByText('MK-BENCH')).toBeInTheDocument());
    expect(screen.queryByText('TG-RUN')).not.toBeInTheDocument();
  });

  test('review I1: before database update 0020 (no condition key) column, filter and URL filter are ignored', async () => {
    global.fetch = jest.fn(async (url) => {
      const u = String(url);
      const body = u.includes('/api/products') ? PRODUCTS.map(({ condition, ...p }) => p) : [];
      const ok = !u.includes('/api/website-stock');
      return { ok, status: ok ? 200 : 403, json: async () => body, text: async () => JSON.stringify(body) };
    });
    renderAt('/products?condition=CS');
    await screen.findByText('MK-BENCH');
    expect(screen.queryByRole('columnheader', { name: 'Condition' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Condition filter')).not.toBeInTheDocument();
    expect(screen.getByText('TG-RUN')).toBeInTheDocument();
  });

  test('the filter is read from the URL (?condition=)', async () => {
    renderAt('/products?condition=CS');
    await screen.findByText('LIF-95T');
    expect(screen.queryByText('MK-BENCH')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Condition filter').value).toBe('CS');
  });
});

describe('Product form', () => {
  test('edit: shows the condition and sends it (blank = none)', () => {
    const onSubmit = jest.fn();
    render(<ProductForm initialValues={{ sku: 'X', name: 'n', brand: '', stock: 1, price: 2, condition: 'AT' }} onSubmit={onSubmit} />);
    const sel = screen.getByLabelText('Condition');
    expect(sel.value).toBe('AT');
    fireEvent.change(sel, { target: { value: '' } });
    fireEvent.submit(sel.closest('form'));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ condition: '' }));
  });
  test('a product loaded with no condition shows "Not set"', () => {
    render(<ProductForm initialValues={{ sku: 'X', name: 'n', brand: '', stock: 1, price: 2, condition: null }} onSubmit={() => {}} />);
    expect(screen.getByLabelText('Condition').value).toBe('');
  });
});

describe('Create workorder', () => {
  const renderPage = () => render(<MemoryRouter><CreateWorkorderPage /></MemoryRouter>);
  const lineCondition = () => screen.getAllByRole('combobox').find((s) => within(s).queryByText('Select Condition'));

  async function pick(sku) {
    const input = (await screen.findAllByPlaceholderText('Search product...'))[0];
    fireEvent.focus(input);
    fireEvent.mouseDown(await screen.findByText(new RegExp(`^${sku} —`)));
  }

  test('picking a product pre-fills its condition', async () => {
    renderPage();
    await pick('LIF-95T');
    await waitFor(() => expect(lineCondition().value).toBe('CS'));
  });

  test('the pre-filled condition can still be changed', async () => {
    renderPage();
    await pick('MK-BENCH');
    await waitFor(() => expect(lineCondition().value).toBe('New'));
    fireEvent.change(lineCondition(), { target: { value: 'Reco' } });
    expect(lineCondition().value).toBe('Reco');
  });

  test('review I2: re-picking a product with no condition clears the pre-filled one', async () => {
    renderPage();
    await pick('LIF-95T');
    await waitFor(() => expect(lineCondition().value).toBe('CS'));
    await pick('TG-RUN');
    await waitFor(() => expect(lineCondition().value).toBe(''));
  });

  test('a condition chosen by hand survives re-picking a product with none', async () => {
    renderPage();
    await screen.findAllByPlaceholderText('Search product...');
    fireEvent.change(lineCondition(), { target: { value: 'AT' } });
    await pick('TG-RUN');
    await waitFor(() => expect(screen.getAllByPlaceholderText('Search product...')[0].value).toMatch(/TG-RUN/));
    expect(lineCondition().value).toBe('AT');
  });

  test('a product with no condition leaves the line blank, as today', async () => {
    renderPage();
    await pick('TG-RUN');
    await waitFor(() => expect(screen.getAllByPlaceholderText('Search product...')[0].value).toMatch(/TG-RUN/));
    expect(lineCondition().value).toBe('');
  });
});

// P40 (owner approved 14 Dec 2026): the Add / Edit product submit button is Brand Red #B50B1D,
// the portal's only primary colour (was bg-blue-500).
test('ProductForm submit button is Brand Red, not blue', () => {
  render(<ProductForm initialValues={{ sku: 'X', name: 'n', brand: '', stock: 1, price: 2, condition: null }} onSubmit={() => {}} submitLabel="Add Product" />);
  const btn = screen.getByRole('button', { name: 'Add Product' });
  expect(btn.className).toContain('bg-[#B50B1D]');
  expect(btn.className).toContain('hover:bg-[#9a0918]');
  expect(btn.className).not.toMatch(/bg-blue-/);
});
