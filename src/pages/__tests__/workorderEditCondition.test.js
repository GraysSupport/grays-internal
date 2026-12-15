import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import WorkorderDetailPage from '../delivery_operations/workorder/[id]';
import { conditionForEditRowPick, EDIT_ROW_DEFAULT_CONDITION } from '../../utils/productCondition';

// P39 (owner approved 14 Dec 2026): the workorder EDIT screen's "+ Add Product" row pre-fills the
// line's condition from the product, the same rule as Create Workorder (P34): still editable; a
// pre-filled code is replaced on re-pick (cleared back to the row default if the new product has
// none); a condition chosen by hand is kept.

jest.mock('react-hot-toast', () => {
  const t = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), loading: jest.fn(() => 'id') });
  return { __esModule: true, default: t, toast: t, Toaster: () => null };
});

const WO = {
  workorder_id: 41, invoice_id: '19422', customer_id: 7, customer_name: 'Dana Customer', salesperson: 'GA',
  status: 'Work Ordered', delivery_suburb: 'Altona North', delivery_state: 'VIC', estimated_completion: '2026-10-24',
  date_created: '2026-10-01T00:00:00.000Z', notes: '', important_flag: false,
  outstanding_balance: '0', delivery_charged: '0', delivery_type: 'Standard',
  items: [{ workorder_items_id: 2001, product_id: 'LF-95X', product_name: 'Life Fitness 95X', quantity: 1, condition: 'Reco', technician_id: 'ED', status: 'In Workshop', item_sn: 'SN1', is_custom: false }],
  activity: [],
};
const PRODUCTS = [
  { sku: 'AT-1', name: 'As Traded Bike', brand: 'X', condition: 'AT' },
  { sku: 'CS-1', name: 'Serviced Rower', brand: 'X', condition: 'CS' },
  { sku: 'NONE-1', name: 'Mystery Bench', brand: 'X', condition: null },
];

function login() {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'GA', roles: ['admin'] })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'GA', name: 'GA', access: 'admin', roles: ['admin'] }));
}
function installFetch() {
  global.fetch = jest.fn(async (url) => {
    const u = String(url);
    let body = [];
    if (u.startsWith('/api/workorder?id=')) body = WO;
    else if (u.startsWith('/api/products')) body = PRODUCTS;
    else if (u.startsWith('/api/users')) body = [{ id: 'ED', name: 'Eden' }];
    return { ok: true, status: 200, json: async () => body };
  });
}
function openPage() {
  return render(
    <MemoryRouter initialEntries={['/delivery_operations/workorder/41']}>
      <Routes><Route path="/delivery_operations/workorder/:id" element={<WorkorderDetailPage />} /></Routes>
    </MemoryRouter>
  );
}
// The new row's condition <select> is the one showing a condition code that isn't the saved item's.
async function addRow() {
  fireEvent.click(await screen.findByRole('button', { name: '+ Add Product' }));
  const input = await screen.findByPlaceholderText('Search SKU, name, brand');
  const row = input.closest('tr');
  const pick = async (sku) => {
    fireEvent.focus(within(row).getByPlaceholderText('Search SKU, name, brand'));
    fireEvent.mouseDown(await screen.findByText(sku));
  };
  const condition = () => within(row).getAllByRole('combobox')[0];
  return { row, pick, condition };
}

// jsdom has no global crypto; the page names new rows with crypto.randomUUID (browsers have it).
let uuid = 0;
beforeAll(() => { if (!global.crypto) global.crypto = { randomUUID: () => `row-${++uuid}` }; });
beforeEach(() => localStorage.clear());

describe('conditionForEditRowPick', () => {
  test('product condition fills the line', () => {
    expect(conditionForEditRowPick({ condition: 'AT' }, { condition: 'New', condition_prefilled: false })).toEqual({ condition: 'AT', prefilled: true });
  });
  test('a hand-chosen condition is kept when the product has none', () => {
    expect(conditionForEditRowPick({ condition: null }, { condition: 'CCG', condition_prefilled: false })).toEqual({ condition: 'CCG', prefilled: false });
  });
  test('a pre-filled code is cleared on re-pick → back to the row default', () => {
    expect(conditionForEditRowPick({ condition: null }, { condition: 'AT', condition_prefilled: true })).toEqual({ condition: EDIT_ROW_DEFAULT_CONDITION, prefilled: false });
    expect(EDIT_ROW_DEFAULT_CONDITION).toBe('New');
  });
  test('a pre-filled code is replaced by the next product’s', () => {
    expect(conditionForEditRowPick({ condition: 'CS' }, { condition: 'AT', condition_prefilled: true })).toEqual({ condition: 'CS', prefilled: true });
  });
  test('unknown codes are ignored', () => {
    expect(conditionForEditRowPick({ condition: 'Excellent' }, { condition: 'New' })).toEqual({ condition: 'New', prefilled: false });
  });
});

describe('workorder edit screen — + Add Product', () => {
  test('picking a product pre-fills its condition; still editable', async () => {
    login(); installFetch(); openPage();
    const { pick, condition } = await addRow();
    expect(condition()).toHaveValue('New'); // row default before a pick
    await pick('AT-1');
    expect(condition()).toHaveValue('AT');
    fireEvent.change(condition(), { target: { value: 'Reco' } });
    expect(condition()).toHaveValue('Reco');
  });
  test('re-pick: a pre-filled code follows the new product, or clears back to New', async () => {
    login(); installFetch(); openPage();
    const { pick, condition } = await addRow();
    await pick('AT-1');
    await pick('CS-1');
    expect(condition()).toHaveValue('CS');
    await pick('NONE-1');
    expect(condition()).toHaveValue('New');
  });
  test('OTHER after a pre-filled pick → NA (the old product\'s code is not carried over)', async () => {
    login(); installFetch(); openPage();
    const { pick, condition } = await addRow();
    await pick('AT-1');
    await pick('OTHER — Custom item');
    expect(condition()).toHaveValue('NA');
  });
  test('Save sends the pre-filled condition, never the screen-only flag', async () => {
    login(); installFetch(); openPage();
    const { row, pick } = await addRow();
    await pick('CS-1');
    const tech = within(row).getAllByRole('combobox')[1];
    await within(tech).findByText('ED — Eden');
    fireEvent.change(tech, { target: { value: 'ED' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await new Promise((r) => setTimeout(r, 0));
    const put = global.fetch.mock.calls.find(([, o]) => o && o.method === 'PUT');
    expect(put).toBeTruthy();
    const body = JSON.parse(put[1].body);
    expect(body.add_items[0]).toEqual(expect.objectContaining({ product_id: 'CS-1', condition: 'CS' }));
    expect(body.add_items[0]).not.toHaveProperty('condition_prefilled');
  });
  test('a condition chosen by hand is kept when re-picking a product with none', async () => {
    login(); installFetch(); openPage();
    const { pick, condition } = await addRow();
    await pick('AT-1');
    fireEvent.change(condition(), { target: { value: 'CCG' } });
    await pick('NONE-1');
    expect(condition()).toHaveValue('CCG');
  });
});
