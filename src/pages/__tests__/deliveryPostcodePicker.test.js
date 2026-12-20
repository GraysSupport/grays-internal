// P41 (owner approved 14 Dec 2026): on Create Workorder the delivery suburb is picked from the postcode
// reference list (delivery_zone_postcode) — by postcode (existing helper) or by typing the suburb —
// and the postcode is now SAVED (workorder.delivery_postcode → delivery.postcode, migration 0024).
// Free text is still allowed for a place not in the list; the screen only warns.
import React from 'react';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CreateWorkorderPage from '../create_workorder';
import { placeListNote, postcodeForSave } from '../../hooks/usePlaceSearch';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const MATCHES = [
  { postcode: '2540', state: 'NSW', zone_name: 'NSW Regional', mode: 'guide', localities: 'Bamarang, Culburra Beach' },
  { postcode: '2795', state: 'NSW', zone_name: 'NSW Regional', mode: 'guide', localities: 'Bathurst, Kelso' },
];
let zonesOk;
beforeEach(() => {
  zonesOk = true;
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'GS', access: 'superadmin', roles: ['superadmin'] })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'GS', name: 'Nick', access: 'superadmin', roles: ['superadmin'] }));
  global.fetch = jest.fn(async (url) => {
    const u = String(url);
    if (u.includes('resource=zones')) {
      if (!zonesOk) return { ok: false, status: 409, json: async () => ({ error: 'needs 0021' }) };
      const q = decodeURIComponent(u.split('q=')[1] || '').toLowerCase();
      const rows = MATCHES.filter((m) => m.postcode.startsWith(q) || m.localities.toLowerCase().includes(q));
      return { ok: true, status: 200, json: async () => ({ matches: rows }) };
    }
    if (u === '/api/workorder') return { ok: true, status: 201, json: async () => ({ workorder_id: 1 }) };
    const body = u.includes('/api/users') ? [{ id: 'GS', name: 'Nick', access: 'superadmin' }]
      : u.includes('/api/customers') ? [{ id: 7, name: 'Jo Citizen' }] : [];
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderPage = () => render(<MemoryRouter><CreateWorkorderPage /></MemoryRouter>);
const stateSelect = () => screen.getAllByRole('combobox').find((s) => s.tagName === 'SELECT' && within(s).queryByText('Delivery State *'));
const NOTE = /not in the postcode list/i;

describe('helpers', () => {
  test('postcodeForSave: only a full 4-digit postcode is saved', () => {
    expect(postcodeForSave('3025')).toBe('3025');
    expect(postcodeForSave('0810')).toBe('0810');
    expect(postcodeForSave('302')).toBeNull();
    expect(postcodeForSave('')).toBeNull();
    expect(postcodeForSave(undefined)).toBeNull();
  });
  test('placeListNote: warns only for a typed suburb the list does not have', () => {
    const ready = { status: 'ready', query: 'Bathhurst' };
    expect(placeListNote({ suburb: 'Bathhurst', picked: false, search: ready, options: [] })).toMatch(NOTE);
    expect(placeListNote({ suburb: 'Bathhurst', picked: true, search: ready, options: [] })).toBeNull();
    expect(placeListNote({ suburb: '', picked: false, search: ready, options: [] })).toBeNull();
    expect(placeListNote({ suburb: 'Bathurst', picked: false, search: { status: 'ready', query: 'Bathurst' }, options: [{ suburb: 'Bathurst' }] })).toMatch(/pick it from the list to save its postcode/i);
    expect(placeListNote({ suburb: 'Bathhurst', picked: false, search: { status: 'unavailable', query: 'Bathhurst' }, options: [] })).toBeNull();
    expect(placeListNote({ suburb: 'Bathhurst', picked: false, search: { status: 'loading', query: 'Bathhurst' }, options: [] })).toBeNull();
    expect(placeListNote({ suburb: 'Bathhurst', picked: false, search: { status: 'ready', query: 'Bath' }, options: [] })).toBeNull();
  });
});

describe('Create Workorder', () => {
  test('typing a suburb suggests places from the list; picking fills suburb, state and postcode', async () => {
    renderPage();
    const sub = await screen.findByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Bathu' } });
    const list = await screen.findByRole('listbox', { name: 'Suburbs matching' });
    fireEvent.mouseDown(within(list).getByRole('option', { name: 'Bathurst NSW 2795' }));
    expect(sub.value).toBe('Bathurst');
    expect(stateSelect().value).toBe('NSW');
    expect(screen.getByLabelText('Delivery Postcode').value).toBe('2795');
    expect(screen.queryByRole('listbox', { name: 'Suburbs matching' })).not.toBeInTheDocument();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  test('keyboard: ArrowDown + Enter picks from the suburb list', async () => {
    renderPage();
    const sub = await screen.findByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Culb' } });
    await screen.findByRole('listbox', { name: 'Suburbs matching' });
    fireEvent.keyDown(sub, { key: 'ArrowDown' });
    fireEvent.keyDown(sub, { key: 'Enter' });
    expect(sub.value).toBe('Culburra Beach');
    expect(screen.getByLabelText('Delivery Postcode').value).toBe('2540');
  });

  test('a misspelt suburb not in the list is kept as typed, with a warning (free text still allowed)', async () => {
    renderPage();
    const sub = await screen.findByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Bathhurst' } });
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => String(u).includes('q=Bathhurst'))).toBe(true));
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument(); // review M5: not while the list is open / mid-word
    fireEvent.blur(sub);
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    expect(sub.value).toBe('Bathhurst');
  });

  test('when the postcode list is unavailable there is no warning and typing works as before', async () => {
    zonesOk = false;
    renderPage();
    const sub = await screen.findByLabelText('Delivery Suburb');
    fireEvent.change(sub, { target: { value: 'Altona North' } });
    await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => String(u).includes('q=Altona'))).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    expect(sub.value).toBe('Altona North');
  });

  const selectWith = (text) => screen.getAllByRole('combobox').find((el) => el.tagName === 'SELECT' && within(el).queryByText(text));
  const fillRequired = async () => {
    fireEvent.change(await screen.findByPlaceholderText('Invoice ID *'), { target: { value: 'INV-P41' } });
    const cust = screen.getByPlaceholderText('Search customer... *');
    fireEvent.focus(cust);
    fireEvent.change(cust, { target: { value: 'Jo' } });
    fireEvent.mouseDown(await screen.findByText('7 - Jo Citizen'));
    fireEvent.change(selectWith('Select Salesperson *'), { target: { value: 'GS' } });
    const lead = selectWith('Lead Time *');
    fireEvent.change(lead, { target: { value: lead.options[1].value } });
    fireEvent.change(screen.getByPlaceholderText('Outstanding Balance ($) *'), { target: { value: '0' } });
  };
  const postedWorkorder = () => {
    const call = global.fetch.mock.calls.find(([u, o]) => String(u) === '/api/workorder' && o?.method === 'POST');
    return call ? JSON.parse(call[1].body) : null;
  };

  test('submit: a picked place sends delivery_postcode with suburb + state', async () => {
    renderPage();
    await fillRequired();
    const sub = screen.getByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Bathu' } });
    fireEvent.mouseDown(within(await screen.findByRole('listbox', { name: 'Suburbs matching' })).getByRole('option', { name: 'Bathurst NSW 2795' }));
    fireEvent.submit(sub.closest('form'));
    await waitFor(() => expect(postedWorkorder()).not.toBeNull());
    expect(postedWorkorder()).toEqual(expect.objectContaining({ delivery_suburb: 'Bathurst', delivery_state: 'NSW', delivery_postcode: '2795' }));
  });

  const pickBathurst = async () => {
    const sub = screen.getByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Bathu' } });
    fireEvent.mouseDown(within(await screen.findByRole('listbox', { name: 'Suburbs matching' })).getByRole('option', { name: 'Bathurst NSW 2795' }));
    return sub;
  };
  const submit = async () => {
    fireEvent.submit(screen.getByLabelText('Delivery Suburb').closest('form'));
    await waitFor(() => expect(postedWorkorder()).not.toBeNull());
    return postedWorkorder();
  };

  test('review I1: pick, then retype the suburb by hand → the old postcode is NOT saved', async () => {
    renderPage();
    await fillRequired();
    const sub = await pickBathurst();
    fireEvent.change(sub, { target: { value: 'Orange' } });
    expect(await submit()).toEqual(expect.objectContaining({ delivery_suburb: 'Orange', delivery_postcode: null }));
  });

  test('review I1: pick, then change the state → the postcode is NOT saved', async () => {
    renderPage();
    await fillRequired();
    await pickBathurst();
    fireEvent.change(stateSelect(), { target: { value: 'VIC' } });
    expect(await submit()).toEqual(expect.objectContaining({ delivery_suburb: 'Bathurst', delivery_state: 'VIC', delivery_postcode: null }));
  });

  test('review I2: pick, then retype the postcode without picking → no postcode saved', async () => {
    renderPage();
    await fillRequired();
    await pickBathurst();
    fireEvent.change(screen.getByLabelText('Delivery Postcode'), { target: { value: '3025' } });
    expect(await submit()).toEqual(expect.objectContaining({ delivery_suburb: 'Bathurst', delivery_postcode: null }));
  });

  test('submit: free text with no full postcode sends delivery_postcode null (still saves)', async () => {
    renderPage();
    await fillRequired();
    fireEvent.change(screen.getByLabelText('Delivery Suburb'), { target: { value: 'Bathhurst' } });
    fireEvent.change(stateSelect(), { target: { value: 'NSW' } });
    fireEvent.change(screen.getByLabelText('Delivery Postcode'), { target: { value: '27' } });
    fireEvent.submit(screen.getByLabelText('Delivery Suburb').closest('form'));
    await waitFor(() => expect(postedWorkorder()).not.toBeNull());
    expect(postedWorkorder()).toEqual(expect.objectContaining({ delivery_suburb: 'Bathhurst', delivery_postcode: null }));
  });
});
