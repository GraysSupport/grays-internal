// P47 (owner approved 16 Dec 2026): state + postcode on the "+ Add Customer" popup, with the same postcode
// type-ahead as Edit Customer (P11). The popup asks the server whether database update 0027 is in
// (GET /api/customers?resource=place-ready); before it the two fields are hidden and never sent.
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import CreateCustomerModal from '../../components/CreateCustomerModal';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(() => 't'), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

let ready;
beforeEach(() => {
  ready = true;
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('resource=zones')) {
      return { ok: true, status: 200, json: async () => ({ matches: [
        { postcode: '3025', state: 'VIC', zone_name: 'Melbourne Metro', mode: 'fixed', localities: 'Altona East, Altona North' },
      ] }) };
    }
    if (u.includes('resource=place-ready')) {
      if (ready === 'error') return { ok: false, status: 500, json: async () => ({ error: 'Server error' }) };
      return { ok: true, status: 200, json: async () => ({ ready }) };
    }
    if (u === '/api/customers' && opts.method === 'POST') return { ok: true, status: 201, json: async () => ({ id: 99, name: 'Jo' }) };
    return { ok: true, status: 200, json: async () => ({}) };
  });
});
afterEach(() => { jest.clearAllMocks(); });

const fillRequired = () => {
  fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Jo Citizen' } });
  fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'jo@example.com' } });
};
const postBody = () => {
  const call = global.fetch.mock.calls.find(([u, o]) => u === '/api/customers' && o?.method === 'POST');
  return call ? JSON.parse(call[1].body) : null;
};

test('after 0027: picking a postcode fills the state, and Create sends both', async () => {
  const onSuccess = jest.fn();
  render(<CreateCustomerModal onClose={jest.fn()} onSuccess={onSuccess} />);
  const pc = await screen.findByLabelText('Postcode');
  fillRequired();
  fireEvent.focus(pc);
  fireEvent.change(pc, { target: { value: '3025' } });
  const list = await screen.findByRole('listbox', { name: /postcodes/i });
  fireEvent.mouseDown(within(list).getByRole('option', { name: /3025 VIC/ }));
  expect(pc.value).toBe('3025');
  expect(screen.getByLabelText('State').value).toBe('VIC');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /create customer/i })); });
  expect(postBody()).toEqual(expect.objectContaining({ name: 'Jo Citizen', state: 'VIC', postcode: '3025' }));
  expect(onSuccess).toHaveBeenCalledWith(expect.objectContaining({ id: 99 }));
});

test('a full postcode typed without picking fills its (only) state', async () => {
  render(<CreateCustomerModal onClose={jest.fn()} />);
  const pc = await screen.findByLabelText('Postcode');
  fireEvent.change(pc, { target: { value: '3025' } });
  await waitFor(() => expect(screen.getByLabelText('State').value).toBe('VIC'));
});

test('the postcode box takes digits only, 4 at most', async () => {
  render(<CreateCustomerModal onClose={jest.fn()} />);
  const pc = await screen.findByLabelText('Postcode');
  fireEvent.change(pc, { target: { value: '30a2 51' } });
  expect(pc.value).toBe('3025');
});

test('state and postcode stay optional — left blank, they are sent blank', async () => {
  render(<CreateCustomerModal onClose={jest.fn()} />);
  await screen.findByLabelText('State');
  fillRequired();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /create customer/i })); });
  expect(postBody()).toEqual(expect.objectContaining({ state: '', postcode: '' }));
});

test('before database update 0027 the fields are hidden and never sent', async () => {
  ready = false;
  render(<CreateCustomerModal onClose={jest.fn()} />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('resource=place-ready'), expect.anything()));
  expect(screen.queryByLabelText('State')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Postcode')).not.toBeInTheDocument();
  fillRequired();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /create customer/i })); });
  const body = postBody();
  expect(body).not.toHaveProperty('state');
  expect(body).not.toHaveProperty('postcode');
});

test('if the readiness check fails the popup still works without the fields', async () => {
  ready = 'error';
  render(<CreateCustomerModal onClose={jest.fn()} />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  expect(screen.queryByLabelText('State')).not.toBeInTheDocument();
  fillRequired();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /create customer/i })); });
  expect(postBody()).not.toHaveProperty('state');
});

test('review m1: a half-typed postcode is stopped before anything is sent', async () => {
  const toast = require('react-hot-toast').default;
  render(<CreateCustomerModal onClose={jest.fn()} />);
  const pc = await screen.findByLabelText('Postcode');
  fillRequired();
  fireEvent.change(pc, { target: { value: '302' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /create customer/i })); });
  expect(postBody()).toBeNull();
  expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/4 digits/));
});

test('review m2: a state chosen by hand after the postcode filled it sticks', async () => {
  render(<CreateCustomerModal onClose={jest.fn()} />);
  const pc = await screen.findByLabelText('Postcode');
  fireEvent.change(pc, { target: { value: '3025' } });
  const st = screen.getByLabelText('State');
  await waitFor(() => expect(st.value).toBe('VIC'));
  fireEvent.change(st, { target: { value: '' } });
  await new Promise((r) => setTimeout(r, 50));
  expect(st.value).toBe('');
});

test('Escape closes the postcode suggestions first, then the popup', async () => {
  const onClose = jest.fn();
  render(<CreateCustomerModal onClose={onClose} />);
  const pc = await screen.findByLabelText('Postcode');
  fireEvent.focus(pc);
  fireEvent.change(pc, { target: { value: '3025' } });
  await screen.findByRole('listbox', { name: /postcodes/i });
  fireEvent.keyDown(pc, { key: 'Escape' });
  expect(screen.queryByRole('listbox', { name: /postcodes/i })).not.toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(pc, { key: 'Escape' });
  expect(onClose).toHaveBeenCalled();
});

test('edit mode is unchanged: no readiness check and no state/postcode sent', async () => {
  render(<CreateCustomerModal mode="edit" customerId={7} initialForm={{ name: 'Jo', email: 'jo@example.com' }} onClose={jest.fn()} />);
  await screen.findByDisplayValue('Jo');
  expect(global.fetch.mock.calls.some(([u]) => String(u).includes('place-ready'))).toBe(false);
  expect(screen.queryByLabelText('State')).not.toBeInTheDocument();
});
