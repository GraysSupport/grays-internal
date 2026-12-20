// P49 (owner approved 16 Dec 2026): Brand New tab polish (follow-ups declined in the P35 review):
// a "Saved" confirmation, Retry after a failed (re)load, Escape cancels an edit, and a warning before
// unsaved edits are thrown away by opening another row. Portal only — no server change.
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import BrandNewTab, { isSupplierFormDirty } from '../BrandNewTab';

const ROWS = [
  { sku: 'MSLBPL06', brand: 'MKT', name: 'MasterKraft Reverse Hyper', stock: 0, condition: 'New',
    supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 4, last_supplier_update: '2026-12-14T00:00:00Z', lead_time_text: '1–2 weeks', lead_time: '1–2 weeks from first payment' },
  { sku: 'MSK-BN8291', brand: 'MKT', name: 'Masterkraft Olympic Squat Power Rack', stock: 2, condition: 'New',
    supplier: null, supplier_code: null, supplier_stock: null, last_supplier_update: null, lead_time_text: null, lead_time: '' },
];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
let listReplies; // queue of [status, body] for GET /api/brand-new; the last one repeats
let putReply;

beforeEach(() => {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'SF', roles: ['staff'] })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'SF', name: 'Sam', access: 'staff', roles: ['staff'] }));
  listReplies = [[200, { ready: true, can_change: true, products: ROWS }]];
  putReply = [200, { message: 'Supplier details saved' }];
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('/api/brand-new') && opts.method === 'PUT') {
      const [status, json] = putReply;
      return { ok: status < 300, status, json: async () => json };
    }
    if (u.startsWith('/api/brand-new')) {
      const [status, json] = listReplies.length > 1 ? listReplies.shift() : listReplies[0];
      return { ok: status < 300, status, json: async () => json };
    }
    return { ok: true, status: 200, json: async () => [] };
  });
  window.confirm = jest.fn(() => true);
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderTab = () => render(<MemoryRouter><BrandNewTab /></MemoryRouter>);
const rowOf = async (sku) => (await screen.findByText(sku)).closest('tr');
const openEdit = async (sku) => fireEvent.click(within(await rowOf(sku)).getByRole('button', { name: /edit/i }));

test('isSupplierFormDirty compares the form with what was loaded', () => {
  const base = { supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 4, lead_time_text: '' };
  expect(isSupplierFormDirty(base, { ...base, supplier_stock: '4' })).toBe(false);
  expect(isSupplierFormDirty(base, { ...base, supplier_code: 'RH-02' })).toBe(true);
  expect(isSupplierFormDirty(null, base)).toBe(false);
});

test('a successful save shows a "Saved" confirmation', async () => {
  renderTab();
  await openEdit('MSLBPL06');
  fireEvent.change(screen.getByLabelText('Available from supplier'), { target: { value: '9' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save/i })); });
  expect(await screen.findByRole('status')).toHaveTextContent(/saved.*MSLBPL06/i);
});

test('a failed first load offers Retry, which loads the list', async () => {
  listReplies = [[500, { error: 'Server error' }], [200, { ready: true, can_change: true, products: ROWS }]];
  renderTab();
  expect(await screen.findByRole('alert')).toHaveTextContent(/server error/i);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /retry/i })); });
  expect(await screen.findByText('MSLBPL06')).toBeInTheDocument();
});

test('a failed reload after a save keeps the save confirmed and offers Retry', async () => {
  listReplies = [[200, { ready: true, can_change: true, products: ROWS }], [500, { error: 'Server error' }], [200, { ready: true, can_change: true, products: ROWS }]];
  renderTab();
  await openEdit('MSLBPL06');
  fireEvent.change(screen.getByLabelText('Available from supplier'), { target: { value: '9' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save/i })); });
  expect(await screen.findByRole('status')).toHaveTextContent(/saved/i);
  expect(screen.getByRole('alert')).toHaveTextContent(/could not refresh|server error/i);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /retry/i })); });
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(screen.getByText('MSLBPL06')).toBeInTheDocument();
});

test('Escape cancels an edit (nothing saved)', async () => {
  renderTab();
  await openEdit('MSLBPL06');
  const code = screen.getByLabelText('Supplier code');
  fireEvent.keyDown(code, { key: 'Escape' });
  expect(screen.queryByLabelText('Supplier code')).not.toBeInTheDocument();
  expect(global.fetch.mock.calls.some(([, o]) => o?.method === 'PUT')).toBe(false);
});

test('review m1: Escape with unsaved changes asks first; "Cancel" keeps the edit open', async () => {
  window.confirm = jest.fn(() => false);
  renderTab();
  await openEdit('MSLBPL06');
  const code = screen.getByLabelText('Supplier code');
  fireEvent.change(code, { target: { value: 'RH-77' } });
  fireEvent.keyDown(code, { key: 'Escape' });
  expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/unsaved changes for MSLBPL06/i));
  expect(screen.getByLabelText('Supplier code')).toHaveValue('RH-77');
});

test('review m2: after Escape, focus goes back to that row\'s Edit button', async () => {
  renderTab();
  await openEdit('MSLBPL06');
  fireEvent.keyDown(screen.getByLabelText('Supplier code'), { key: 'Escape' });
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /edit supplier details for MSLBPL06/i })));
});

test('review m5: Edit buttons are disabled while a save is running', async () => {
  let release;
  putReply = null;
  global.fetch.mockImplementation(async (url, opts = {}) => {
    if (opts.method === 'PUT') { await new Promise((r) => { release = r; }); return { ok: true, status: 200, json: async () => ({}) }; }
    return { ok: true, status: 200, json: async () => ({ ready: true, can_change: true, products: ROWS }) };
  });
  renderTab();
  await openEdit('MSLBPL06');
  fireEvent.click(screen.getByRole('button', { name: /^save/i }));
  await waitFor(() => expect(screen.getByRole('button', { name: /edit supplier details for MSK-BN8291/i })).toBeDisabled());
  await act(async () => { release(); });
  expect(await screen.findByRole('status')).toHaveTextContent(/saved/i);
});

test('opening another row with unsaved edits asks first; "Cancel" keeps the edits', async () => {
  window.confirm = jest.fn(() => false);
  renderTab();
  await openEdit('MSLBPL06');
  fireEvent.change(screen.getByLabelText('Supplier code'), { target: { value: 'RH-99' } });
  await openEdit('MSK-BN8291');
  expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/unsaved changes.*MSLBPL06/i));
  expect(screen.getByLabelText('Supplier code')).toHaveValue('RH-99');
});

test('…"OK" discards them and opens the other row', async () => {
  renderTab();
  await openEdit('MSLBPL06');
  fireEvent.change(screen.getByLabelText('Supplier code'), { target: { value: 'RH-99' } });
  await openEdit('MSK-BN8291');
  expect(window.confirm).toHaveBeenCalled();
  expect(screen.getByRole('form', { name: /MSK-BN8291/ })).toBeInTheDocument();
  expect(screen.getByLabelText('Supplier code')).toHaveValue('');
});

test('no question when nothing was changed', async () => {
  renderTab();
  await openEdit('MSLBPL06');
  await openEdit('MSK-BN8291');
  expect(window.confirm).not.toHaveBeenCalled();
  expect(screen.getByRole('form', { name: /MSK-BN8291/ })).toBeInTheDocument();
});
