// P37b — Delivery Quote calculator screen. Owner, 11 Dec 2026: its own side-panel item (not a Delivery
// Operations tab), and the postcode / suburb and product searches are type-ahead dropdowns.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DeliveryQuotePage, { formatAud } from '../delivery_quote';
import DeliveryTabs from '../../components/DeliveryTabs';
import { buildNavItems } from '../../utils/nav';
import { suburbOptions, isSearchable } from '../../hooks/usePlaceSearch';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const loginAs = (id, roles) => {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: id, access: roles[0], roles }));
};

const CATEGORIES = [
  { key: 'treadmills', label: 'Treadmills', group: 'Large cardio', factor: 1 },
  { key: 'benches', label: 'Benches', group: 'Benches & small', factor: 0.7 },
];
const PRODUCTS = [
  { sku: 'LIF-95T', brand: 'Life Fitness', name: '95T Treadmill', stock: 3, price: 6995 },
  { sku: 'TG-RUN', brand: 'Technogym', name: 'Run Excite', stock: 1, price: 3995 },
];
const MELB = { postcode: '3025', state: 'VIC', zone_key: 'melbourne-metro', zone_name: 'Melbourne Metro', mode: 'fixed', localities: 'Altona East, Altona Gate, Altona North' };
const QUOTE = {
  quote: { mode: 'fixed', total: 309, guide: null, base: 309, flags: [], message: '',
    lines: [{ label: 'LIF-95T — 95T Treadmill', category: 'treadmills', category_label: 'Treadmills', factor: 1, share: 1, amount: 309 }] },
  zone: { key: 'melbourne-metro', name: 'Melbourne Metro', mode: 'fixed' }, postcode: '3025', state: 'VIC',
  text: 'Delivery to 3025, Melbourne Metro for 1 item: $309 (GST inclusive). Preparation starts from first payment; delivery is booked once it is complete and the balance is paid. Questions? Call 1300 769 556.',
  version: { id: 1, label: 'v1' },
};

let calls; let zones;
beforeEach(() => {
  loginAs('BR', ['sales']);
  calls = [];
  zones = { ok: true, body: { matches: [MELB] } };
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = String(url);
    calls.push({ u, opts });
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (u.includes('resource=categories')) return json({ version: { id: 1, label: 'v1' }, categories: CATEGORIES });
    if (u.includes('resource=zones')) return zones.ok ? json(zones.body) : json({ error: 'needs database update 0021' }, 409);
    if (u.includes('resource=quote')) return json(QUOTE);
    if (u.includes('/api/products')) return json(PRODUCTS);
    return json([]);
  });
  Object.assign(navigator, { clipboard: { writeText: jest.fn(async () => {}) } });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderPage = () => render(<MemoryRouter><DeliveryQuotePage /></MemoryRouter>);

async function typePlace(text) {
  const input = await screen.findByLabelText('Postcode or suburb');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  return input;
}
async function pickPlace(text, option) {
  await typePlace(text);
  fireEvent.mouseDown(await screen.findByRole('option', { name: option }));
}
async function addProduct(text, option) {
  const input = screen.getByLabelText('Add a product');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  fireEvent.mouseDown(await screen.findByRole('option', { name: option }));
}

describe('helpers', () => {
  test('formatAud: whole dollars without cents', () => {
    expect(formatAud(1219)).toBe('$1,219');
    expect(formatAud(12.5)).toBe('$12.50');
  });
  test('search starts at 3 digits or 3 letters', () => {
    expect(isSearchable('30')).toBe(false);
    expect(isSearchable('302')).toBe(true);
    expect(isSearchable('3025')).toBe(true);
    expect(isSearchable('al')).toBe(false);
    expect(isSearchable('alt')).toBe(true);
  });
  test('suburbOptions: a postcode lists all its suburbs; a word lists only the matching ones', () => {
    expect(suburbOptions([MELB], '3025').map((o) => o.suburb)).toEqual(['Altona East', 'Altona Gate', 'Altona North']);
    expect(suburbOptions([MELB], 'north').map((o) => `${o.suburb} ${o.state} ${o.postcode} ${o.zone_name}`)).toEqual(['Altona North VIC 3025 Melbourne Metro']);
    expect(suburbOptions([{ ...MELB, localities: 'ALTONA NORTH' }], '3025')[0].suburb).toBe('Altona North');
  });
});

test('postcode dropdown shows suburbs with their zone; product dropdown like create-workorder; quote + copy text', async () => {
  renderPage();
  await typePlace('3025');
  const list = await screen.findByRole('listbox', { name: 'Matching places' });
  expect(within(list).getAllByRole('option')).toHaveLength(3);
  expect(within(list).getAllByText('Melbourne Metro')).toHaveLength(3);
  fireEvent.mouseDown(within(list).getByRole('option', { name: /Altona North VIC 3025/ }));
  expect(await screen.findByTestId('dq-picked')).toHaveTextContent('Altona North 3025 VIC — Melbourne Metro');
  expect(screen.getByLabelText('Postcode or suburb').value).toBe('Altona North VIC 3025');

  const product = screen.getByLabelText('Add a product');
  fireEvent.focus(product);
  expect(within(await screen.findByRole('listbox', { name: 'Matching products' })).getAllByRole('option')).toHaveLength(2);
  fireEvent.change(product, { target: { value: '95t' } });
  fireEvent.mouseDown(await screen.findByRole('option', { name: /LIF-95T — 95T Treadmill/ }));
  expect(within(screen.getByRole('list', { name: 'Items to deliver' })).getByText('LIF-95T — 95T Treadmill')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Get quote' }));
  expect(await screen.findByTestId('dq-total')).toHaveTextContent('$309');
  expect(screen.getByTestId('dq-total')).toHaveTextContent('GST inclusive');
  const post = calls.find((c) => c.u.includes('resource=quote'));
  expect(JSON.parse(post.opts.body)).toEqual(expect.objectContaining({ postcode: '3025', state: 'VIC', installation: false, items: [expect.objectContaining({ sku: 'LIF-95T', qty: 1 })] }));

  fireEvent.click(screen.getByRole('button', { name: 'Copy quote text' }));
  await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('1300 769 556')));
  expect(navigator.clipboard.writeText.mock.calls[0][0]).toMatch(/from first payment/);
});

test('review I1: keyboard — arrows + Enter pick a place and add a product; Escape closes', async () => {
  renderPage();
  const input = await typePlace('3025');
  await screen.findByRole('listbox', { name: 'Matching places' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  expect(input).toHaveAttribute('aria-activedescendant', 'dq-place-opt-1');
  expect(screen.getByRole('option', { name: /Altona Gate/ })).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByTestId('dq-picked')).toHaveTextContent('Altona Gate 3025 VIC');

  const product = screen.getByLabelText('Add a product');
  fireEvent.focus(product);
  await screen.findByRole('listbox', { name: 'Matching products' });
  fireEvent.keyDown(product, { key: 'Escape' });
  expect(screen.queryByRole('listbox', { name: 'Matching products' })).not.toBeInTheDocument();
  fireEvent.change(product, { target: { value: 'run' } });
  fireEvent.keyDown(product, { key: 'ArrowDown' });
  fireEvent.keyDown(product, { key: 'Enter' });
  expect(within(screen.getByRole('list', { name: 'Items to deliver' })).getByText('TG-RUN — Run Excite')).toBeInTheDocument();
});

test('a slow answer for an old search never replaces the answer for the newer one', async () => {
  const pending = [];
  global.fetch.mockImplementation(async (url) => {
    const u = String(url);
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.includes('resource=categories')) return json({ categories: CATEGORIES });
    if (u.includes('resource=zones')) return new Promise((resolve) => pending.push({ u, resolve }));
    return json(PRODUCTS);
  });
  renderPage();
  const input = await typePlace('3025');
  await waitFor(() => expect(pending).toHaveLength(1));
  fireEvent.change(input, { target: { value: '2000' } });
  await waitFor(() => expect(pending).toHaveLength(2));
  pending[1].resolve({ ok: true, status: 200, json: async () => ({ matches: [{ postcode: '2000', state: 'NSW', zone_name: 'Sydney Metro', mode: 'fixed', localities: 'Sydney' }] }) });
  expect(await screen.findByRole('option', { name: /Sydney NSW 2000/ })).toBeInTheDocument();
  pending[0].resolve({ ok: true, status: 200, json: async () => ({ matches: [MELB] }) });
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole('option', { name: /Altona/ })).not.toBeInTheDocument();
});

test('typing a suburb name suggests only the matching suburbs', async () => {
  renderPage();
  await typePlace('altona nor');
  const list = await screen.findByRole('listbox', { name: 'Matching places' });
  expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringMatching(/^Altona North VIC 3025/)]);
  expect(calls.some((c) => c.u.includes('resource=zones&q=altona%20nor'))).toBe(true);
});

test('an unknown postcode can still be picked (quote on request)', async () => {
  zones = { ok: true, body: { matches: [] } };
  renderPage();
  await pickPlace('9999', /9999 — not in a delivery zone/);
  expect(await screen.findByTestId('dq-picked')).toHaveTextContent('9999 — not in a delivery zone (quote on request)');
});

test('fewer than 3 characters: no search, a hint instead', async () => {
  renderPage();
  await typePlace('30');
  expect(await screen.findByText(/Keep typing/)).toBeInTheDocument();
  expect(calls.some((c) => c.u.includes('resource=zones'))).toBe(false);
});

test('a refused or failed place search says so instead of showing suggestions', async () => {
  zones = { ok: false };
  renderPage();
  await typePlace('3025');
  expect(await screen.findByText(/Place search isn't available right now/)).toBeInTheDocument();
  expect(screen.queryByRole('listbox', { name: 'Matching places' })).not.toBeInTheDocument();
});

test('other item by size category + installation are sent', async () => {
  renderPage();
  await pickPlace('3025', /Altona North VIC 3025/);
  fireEvent.change(screen.getByLabelText('…or an other item by size'), { target: { value: 'benches' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
  fireEvent.change(screen.getByLabelText('Quantity for Other item — Benches'), { target: { value: '2' } });
  fireEvent.click(screen.getByLabelText('Installation needed'));
  fireEvent.click(screen.getByRole('button', { name: 'Get quote' }));
  await screen.findByTestId('dq-total');
  const body = JSON.parse(calls.find((c) => c.u.includes('resource=quote')).opts.body);
  expect(body.installation).toBe(true);
  expect(body.items).toEqual([expect.objectContaining({ category: 'benches', qty: 2 })]);
});

test('a blank or 0 quantity disables Get quote; typing a new place clears the old pick', async () => {
  renderPage();
  await pickPlace('3025', /Altona North VIC 3025/);
  await addProduct('run', /TG-RUN — Run Excite/);
  expect(screen.getByRole('button', { name: 'Get quote' })).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Quantity for TG-RUN — Run Excite'), { target: { value: '0' } });
  expect(screen.getByRole('button', { name: 'Get quote' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Quantity for TG-RUN — Run Excite'), { target: { value: '2' } });
  expect(screen.getByRole('button', { name: 'Get quote' })).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Postcode or suburb'), { target: { value: '2000' } });
  expect(screen.queryByTestId('dq-picked')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Get quote' })).toBeDisabled();
});

test('a quote-on-request result says so and shows the guide', async () => {
  zones = { ok: true, body: { matches: [{ postcode: '4870', state: 'QLD', zone_name: 'North & Far North QLD', mode: 'quote', localities: 'Cairns' }] } };
  global.fetch.mockImplementation(async (url) => {
    const u = String(url);
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.includes('resource=categories')) return json({ categories: CATEGORIES });
    if (u.includes('resource=zones')) return json(zones.body);
    if (u.includes('resource=quote')) return json({ ...QUOTE, quote: { ...QUOTE.quote, mode: 'quote', total: null, guide: 1949, message: 'Quote on request (guide $1,949, logistics to confirm).' }, zone: { name: 'North & Far North QLD', mode: 'quote' }, text: 'Delivery to 4870: quote on request. Questions? Call 1300 769 556.' });
    return json(PRODUCTS);
  });
  renderPage();
  await pickPlace('4870', /Cairns QLD 4870/);
  fireEvent.change(screen.getByLabelText('…or an other item by size'), { target: { value: 'treadmills' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
  fireEvent.click(screen.getByRole('button', { name: 'Get quote' }));
  expect(await screen.findByTestId('dq-total')).toHaveTextContent('Quote on request');
  expect(screen.getByText('Guide $1,949 — logistics to confirm')).toBeInTheDocument();
});

test('Get quote stays disabled until a place and an item are chosen', async () => {
  renderPage();
  expect(await screen.findByRole('button', { name: 'Get quote' })).toBeDisabled();
});

test('a workshop login sees the "not for you" message and calls no API', async () => {
  loginAs('ED', ['technician']);
  renderPage();
  expect(await screen.findByText(/for office, sales and logistics logins/)).toBeInTheDocument();
  expect(calls.filter((c) => c.u.includes('delivery-quote'))).toHaveLength(0);
});

test('owner 11 Dec 2026: "Delivery Quote" is a home side-panel item, not a Delivery Operations tab', () => {
  const sales = buildNavItems({ user: { id: 'BR', access: 'sales' }, roles: ['sales'] });
  expect(sales.find((i) => i.key === 'delivery-quote')).toEqual({ key: 'delivery-quote', label: 'Delivery Quote', to: '/delivery-quote' });
  const keys = sales.map((i) => i.key);
  expect(keys.indexOf('delivery-quote')).toBe(keys.indexOf('delivery') + 1);
  expect(buildNavItems({ user: { id: 'ED', access: 'technician' }, roles: ['technician'] }).some((i) => i.key === 'delivery-quote')).toBe(false);
  expect(buildNavItems({ user: { id: 'WK', access: 'admin' }, roles: ['admin'] }).some((i) => i.key === 'delivery-quote')).toBe(false);
  render(<MemoryRouter><DeliveryTabs /></MemoryRouter>);
  expect(screen.queryByRole('link', { name: 'Quote calculator' })).not.toBeInTheDocument();
});
