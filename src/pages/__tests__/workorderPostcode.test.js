// Owner, 11 Dec 2026: on Create Workorder, typing the delivery postcode suggests its suburbs; picking one
// fills Delivery Suburb and Delivery State. The postcode is a helper only (not saved).
import React from 'react';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CreateWorkorderPage from '../create_workorder';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const MATCHES = [
  { postcode: '2540', state: 'NSW', zone_name: 'NSW Regional', mode: 'guide', localities: 'Bamarang, Culburra Beach' },
  { postcode: '2540', state: 'ACT', zone_name: 'Canberra & ACT', mode: 'fixed', localities: 'Jervis Bay' },
];
let zonesOk;
beforeEach(() => {
  zonesOk = true;
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'GS', access: 'superadmin', roles: ['superadmin'] })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'GS', name: 'Nick', access: 'superadmin', roles: ['superadmin'] }));
  global.fetch = jest.fn(async (url) => {
    const u = String(url);
    if (u.includes('resource=zones')) {
      return zonesOk ? { ok: true, status: 200, json: async () => ({ matches: MATCHES }) } : { ok: false, status: 409, json: async () => ({ error: 'needs 0021' }) };
    }
    const body = u.includes('/api/users') ? [{ id: 'GS', name: 'Nick', access: 'superadmin' }] : [];
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderPage = () => render(<MemoryRouter><CreateWorkorderPage /></MemoryRouter>);
const stateSelect = () => screen.getAllByRole('combobox').find((s) => s.tagName === 'SELECT' && within(s).queryByText('Delivery State *'));

test('postcode → pick a suburb → Delivery Suburb and Delivery State are filled', async () => {
  renderPage();
  const pc = await screen.findByLabelText('Delivery Postcode');
  fireEvent.focus(pc);
  fireEvent.change(pc, { target: { value: '2540' } });
  const list = await screen.findByRole('listbox', { name: 'Suburbs for this postcode' });
  expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['Bamarang NSW 2540', 'Culburra Beach NSW 2540', 'Jervis Bay ACT 2540']);
  fireEvent.mouseDown(within(list).getByRole('option', { name: 'Jervis Bay ACT 2540' }));
  expect(screen.getByPlaceholderText('Delivery Suburb').value).toBe('Jervis Bay');
  expect(stateSelect().value).toBe('ACT');
  expect(screen.queryByRole('listbox', { name: 'Suburbs for this postcode' })).not.toBeInTheDocument();
});

test('keyboard: ArrowDown + Enter picks a suburb and fills suburb + state', async () => {
  renderPage();
  const pc = await screen.findByLabelText('Delivery Postcode');
  fireEvent.focus(pc);
  fireEvent.change(pc, { target: { value: '2540' } });
  await screen.findByRole('listbox', { name: 'Suburbs for this postcode' });
  fireEvent.keyDown(pc, { key: 'ArrowDown' });
  fireEvent.keyDown(pc, { key: 'Enter' });
  expect(screen.getByPlaceholderText('Delivery Suburb').value).toBe('Bamarang');
  expect(stateSelect().value).toBe('NSW');
});

test('only digits are kept, at most 4; nothing is searched under 3 digits', async () => {
  renderPage();
  const pc = await screen.findByLabelText('Delivery Postcode');
  fireEvent.change(pc, { target: { value: '25a' } });
  expect(pc.value).toBe('25');
  fireEvent.change(pc, { target: { value: '254099' } });
  expect(pc.value).toBe('2540');
  await new Promise((r) => setTimeout(r, 0));
  fireEvent.change(pc, { target: { value: '25' } });
  await new Promise((r) => setTimeout(r, 400));
  expect(global.fetch.mock.calls.filter(([u]) => String(u).includes('resource=zones&q=25')).length).toBeLessThanOrEqual(1);
  expect(global.fetch.mock.calls.some(([u]) => String(u).endsWith('resource=zones&q=25'))).toBe(false);
});

test('when the postcode list is not available, suburb and state are still typed by hand', async () => {
  zonesOk = false;
  renderPage();
  const pc = await screen.findByLabelText('Delivery Postcode');
  fireEvent.focus(pc);
  fireEvent.change(pc, { target: { value: '3025' } });
  await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => String(u).includes('resource=zones'))).toBe(true));
  expect(screen.queryByRole('listbox', { name: 'Suburbs for this postcode' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByPlaceholderText('Delivery Suburb'), { target: { value: 'Altona North' } });
  expect(screen.getByPlaceholderText('Delivery Suburb').value).toBe('Altona North');
});
