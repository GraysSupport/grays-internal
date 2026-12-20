// P11 (owner approved 14 Dec 2026): the customer's own state + postcode on Edit Customer. Typing a postcode
// suggests matches from the postcode list (delivery_zone_postcode); picking one fills the state. Hidden
// before database update 0027 (the customer record then has no `state` key).
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import EditCustomerPage from '../customers/edit';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
let customer;
beforeEach(() => {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'SF', roles: ['staff'] })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'SF', name: 'Sam', access: 'staff', roles: ['staff'] }));
  customer = { id: 7, name: 'Jo Citizen', email: 'jo@example.com', phone: '0400 000 000', address: '1 Main St', notes: '', customer_type: 'Individual', state: null, postcode: null };
  const H = { get: () => 'application/json' };
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('resource=zones')) {
      return { ok: true, status: 200, json: async () => ({ matches: [
        { postcode: '3025', state: 'VIC', zone_name: 'Melbourne Metro', mode: 'fixed', localities: 'Altona East, Altona North' },
      ] }) };
    }
    if (u.startsWith('/api/customers') && opts.method === 'PUT') return { ok: true, status: 200, headers: H, json: async () => ({}), text: async () => '{}' };
    if (u.startsWith('/api/customers')) return { ok: true, status: 200, headers: H, json: async () => customer, text: async () => JSON.stringify(customer) };
    return { ok: true, status: 200, json: async () => [], text: async () => '[]' };
  });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderEdit = () => render(
  <MemoryRouter initialEntries={['/customers/7/edit']}>
    <Routes>
      <Route path="/customers/:id/edit" element={<EditCustomerPage />} />
      <Route path="/customers" element={<div>LIST</div>} />
    </Routes>
  </MemoryRouter>,
);

test('postcode type-ahead fills the state; Save sends state + postcode', async () => {
  renderEdit();
  const pc = await screen.findByLabelText('Postcode');
  fireEvent.focus(pc);
  fireEvent.change(pc, { target: { value: '3025' } });
  const list = await screen.findByRole('listbox', { name: /postcodes/i });
  fireEvent.mouseDown(within(list).getByRole('option', { name: /3025 VIC/ }));
  expect(pc.value).toBe('3025');
  expect(screen.getByLabelText('State').value).toBe('VIC');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /save changes/i })); });
  const put = global.fetch.mock.calls.find(([, o]) => o?.method === 'PUT');
  expect(JSON.parse(put[1].body)).toEqual(expect.objectContaining({ state: 'VIC', postcode: '3025' }));
  await screen.findByText('LIST');
});

test('review m: a full postcode typed without picking fills its (only) state', async () => {
  renderEdit();
  const pc = await screen.findByLabelText('Postcode');
  fireEvent.change(pc, { target: { value: '3025' } });
  await waitFor(() => expect(screen.getByLabelText('State').value).toBe('VIC'));
});

test('state can be chosen by hand, and both can be cleared', async () => {
  customer = { ...customer, state: 'NSW', postcode: '2000' };
  renderEdit();
  const st = await screen.findByLabelText('State');
  expect(st.value).toBe('NSW');
  fireEvent.change(st, { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Postcode'), { target: { value: '' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /save changes/i })); });
  const put = global.fetch.mock.calls.find(([, o]) => o?.method === 'PUT');
  expect(JSON.parse(put[1].body)).toEqual(expect.objectContaining({ state: '', postcode: '' }));
});

test('before database update 0027 (no state key) the fields are hidden and never sent', async () => {
  const { state, postcode, ...old } = customer;
  customer = old;
  renderEdit();
  await screen.findByPlaceholderText('Name');
  expect(screen.queryByLabelText('State')).not.toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /save changes/i })); });
  const put = global.fetch.mock.calls.find(([, o]) => o?.method === 'PUT');
  expect(JSON.parse(put[1].body)).not.toHaveProperty('state');
  await waitFor(() => expect(screen.getByText('LIST')).toBeInTheDocument());
});
