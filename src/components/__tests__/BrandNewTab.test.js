// P35 (owner approved 14 Dec 2026): Products → "Brand New" tab. Lists condition = New products with
// OUR warehouse stock and the SUPPLIER's stock side by side (never mixed), the supplier code staff type
// in, and the lead time — always "… from first payment". Saves via PUT /api/brand-new?sku=.
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import BrandNewTab, { matchesBrandNewFilter } from '../BrandNewTab';
import ProductsPage from '../../pages/products';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const ROWS = [
  { sku: 'MSLBPL06', brand: 'MKT', name: 'MasterKraft Reverse Hyper', stock: 0, price: '3350.00', condition: 'New',
    supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 4, last_supplier_update: '2026-12-14T00:00:00Z', lead_time_text: '1–2 weeks', lead_time: '1–2 weeks from first payment' },
  { sku: 'MSK-BN8291', brand: 'MKT', name: 'Masterkraft Olympic Squat Power Rack', stock: 2, price: '2150.00', condition: 'New',
    supplier: null, supplier_code: null, supplier_stock: null, last_supplier_update: null, lead_time_text: null, lead_time: '' },
];
let listBody;
let putReply;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

beforeEach(() => {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'SF', roles: ['staff'] })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'SF', name: 'Sam', access: 'staff', roles: ['staff'] }));
  listBody = { ready: true, can_change: true, products: ROWS };
  putReply = [200, { message: 'Supplier details saved' }];
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('/api/brand-new') && (opts.method || 'GET') === 'PUT') {
      const [status, json] = putReply;
      return { ok: status < 300, status, json: async () => json };
    }
    if (u.startsWith('/api/brand-new')) return { ok: true, status: 200, json: async () => listBody };
    return { ok: true, status: 200, json: async () => [] };
  });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderTab = () => render(<MemoryRouter><BrandNewTab /></MemoryRouter>);
const rowOf = async (sku) => (await screen.findByText(sku)).closest('tr');

describe('matchesBrandNewFilter', () => {
  test('search, supplier and "no supplier code yet"', () => {
    expect(matchesBrandNewFilter(ROWS[0], { search: 'hyper' })).toBe(true);
    expect(matchesBrandNewFilter(ROWS[0], { search: 'rack' })).toBe(false);
    expect(matchesBrandNewFilter(ROWS[0], { supplier: 'MasterKraft' })).toBe(true);
    expect(matchesBrandNewFilter(ROWS[1], { supplier: 'MasterKraft' })).toBe(false);
    expect(matchesBrandNewFilter(ROWS[1], { missingCode: true })).toBe(true);
    expect(matchesBrandNewFilter(ROWS[0], { missingCode: true })).toBe(false);
  });
});

describe('Brand New tab', () => {
  test('warehouse stock and supplier stock are separate columns; lead time "from first payment"', async () => {
    renderTab();
    const row = await rowOf('MSLBPL06');
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(heads).toEqual(expect.arrayContaining(['In our warehouse', 'Available from supplier', 'Supplier code', 'Lead time']));
    const cell = (name) => within(row).getAllByRole('cell')[heads.indexOf(name)].textContent;
    expect(cell('In our warehouse')).toBe('0');
    expect(cell('Available from supplier')).toBe('4');
    expect(cell('Lead time')).toBe('1–2 weeks from first payment');
    const blank = await rowOf('MSK-BN8291');
    expect(within(blank).getAllByRole('cell')[heads.indexOf('Available from supplier')].textContent).toBe('—');
    expect(screen.getByText(/1 product has no supplier code yet/i)).toBeInTheDocument();
  });

  test('"No supplier code yet" filter', async () => {
    renderTab();
    await rowOf('MSLBPL06');
    fireEvent.click(screen.getByLabelText(/no supplier code yet/i));
    await waitFor(() => expect(screen.queryByText('MSLBPL06')).not.toBeInTheDocument());
    expect(screen.getByText('MSK-BN8291')).toBeInTheDocument();
  });

  test('Edit → Save sends the supplier row and reloads the list', async () => {
    renderTab();
    const row = await rowOf('MSK-BN8291');
    fireEvent.click(within(row).getByRole('button', { name: /edit/i }));
    fireEvent.change(screen.getByLabelText('Supplier'), { target: { value: 'MasterKraft' } });
    fireEvent.change(screen.getByLabelText('Supplier code'), { target: { value: 'BN8291' } });
    fireEvent.change(screen.getByLabelText('Available from supplier'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText(/Lead time/), { target: { value: '1–2 weeks' } });
    expect(screen.getByText(/from first payment/i, { selector: 'span' })).toBeInTheDocument();
    const listCallsBefore = global.fetch.mock.calls.filter(([u, o]) => String(u).startsWith('/api/brand-new') && !o?.method).length;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save/i })); });
    const put = global.fetch.mock.calls.find(([, o]) => o?.method === 'PUT');
    expect(put[0]).toBe('/api/brand-new?sku=MSK-BN8291');
    expect(JSON.parse(put[1].body)).toEqual({ supplier: 'MasterKraft', supplier_code: 'BN8291', supplier_stock: '6', lead_time_text: '1–2 weeks' });
    expect(put[1].headers.Authorization).toMatch(/^Bearer /);
    await waitFor(() => expect(global.fetch.mock.calls.filter(([u, o]) => String(u).startsWith('/api/brand-new') && !o?.method).length).toBeGreaterThan(listCallsBefore));
  });

  test('a refused save shows the server message and keeps the form open', async () => {
    putReply = [409, { error: 'Supplier code RH-01 is already used for another MasterKraft product' }];
    renderTab();
    const row = await rowOf('MSK-BN8291');
    fireEvent.click(within(row).getByRole('button', { name: /edit/i }));
    fireEvent.change(screen.getByLabelText('Supplier'), { target: { value: 'MasterKraft' } });
    fireEvent.change(screen.getByLabelText('Supplier code'), { target: { value: 'RH-01' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save/i })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('already used');
    expect(screen.getByLabelText('Supplier code')).toBeInTheDocument();
  });

  test('before database update 0025: list shows, a note explains, no Edit buttons', async () => {
    listBody = { ready: false, can_change: true, products: ROWS.map((r) => ({ ...r, supplier: null, supplier_code: null, supplier_stock: null, lead_time: '' })) };
    renderTab();
    await rowOf('MSLBPL06');
    expect(screen.getByText(/database update 0025/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
  });

  test('Products page has a "Brand New" tab (?tab=brand-new)', async () => {
    render(
      <MemoryRouter initialEntries={['/products?tab=brand-new']}>
        <Routes><Route path="/products" element={<ProductsPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('tab', { name: 'Brand New' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('MSLBPL06')).toBeInTheDocument();
  });
});
