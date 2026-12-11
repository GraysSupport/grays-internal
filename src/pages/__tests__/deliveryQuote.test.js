// P37b — Delivery Operations → Quote calculator screen.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DeliveryQuotePage, { formatAud } from '../delivery_operations/quote';
import DeliveryTabs from '../../components/DeliveryTabs';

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
const PRODUCTS = [{ sku: 'LIF-95T', brand: 'Life Fitness', name: '95T Treadmill', stock: 3, price: 6995 }];
const QUOTE = {
  quote: { mode: 'fixed', total: 309, guide: null, base: 309, flags: [], message: '',
    lines: [{ label: 'LIF-95T — 95T Treadmill', category: 'treadmills', category_label: 'Treadmills', factor: 1, share: 1, amount: 309 }] },
  zone: { key: 'melbourne-metro', name: 'Melbourne Metro', mode: 'fixed' }, postcode: '3025', state: 'VIC',
  text: 'Delivery to 3025, Melbourne Metro for 1 item: $309 (GST inclusive). Preparation starts from first payment; delivery is booked once it is complete and the balance is paid. Questions? Call 1300 769 556.',
  version: { id: 1, label: 'v1' },
};

let calls;
beforeEach(() => {
  loginAs('BR', ['sales']);
  calls = [];
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = String(url);
    calls.push({ u, opts });
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (u.includes('resource=categories')) return json({ version: { id: 1, label: 'v1' }, categories: CATEGORIES });
    if (u.includes('resource=zones')) return json({ matches: [{ postcode: '3025', state: 'VIC', zone_key: 'melbourne-metro', zone_name: 'Melbourne Metro', mode: 'fixed', localities: 'Altona North' }] });
    if (u.includes('resource=quote')) return json(QUOTE);
    if (u.includes('/api/products')) return json(PRODUCTS);
    return json([]);
  });
  Object.assign(navigator, { clipboard: { writeText: jest.fn(async () => {}) } });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderPage = () => render(<MemoryRouter><DeliveryQuotePage /></MemoryRouter>);

test('formatAud: whole dollars without cents', () => {
  expect(formatAud(1219)).toBe('$1,219');
  expect(formatAud(12.5)).toBe('$12.50');
});

test('postcode → product → quote: shows the GST-inclusive price, breakdown and copyable text with the phone number', async () => {
  renderPage();
  fireEvent.change(await screen.findByLabelText('Postcode or suburb'), { target: { value: '3025' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  expect(await screen.findByTestId('dq-picked')).toHaveTextContent('3025 VIC — Melbourne Metro');

  fireEvent.change(screen.getByLabelText('Add a product'), { target: { value: '95t' } });
  fireEvent.click(await screen.findByRole('button', { name: 'LIF-95T — 95T Treadmill' }));
  expect(within(screen.getByRole('list', { name: 'Items to deliver' })).getByText('LIF-95T — 95T Treadmill')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Get quote' }));
  expect(await screen.findByTestId('dq-total')).toHaveTextContent('$309');
  expect(screen.getByTestId('dq-total')).toHaveTextContent('GST inclusive');
  expect(screen.getByText('Treadmills')).toBeInTheDocument();

  const post = calls.find((c) => c.u.includes('resource=quote'));
  expect(post.opts.method).toBe('POST');
  expect(JSON.parse(post.opts.body)).toEqual(expect.objectContaining({ postcode: '3025', state: 'VIC', installation: false, items: [expect.objectContaining({ sku: 'LIF-95T', qty: 1 })] }));

  fireEvent.click(screen.getByRole('button', { name: 'Copy quote text' }));
  await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('1300 769 556')));
  expect(navigator.clipboard.writeText.mock.calls[0][0]).toMatch(/from first payment/);
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
});

test('other item by size category + installation are sent', async () => {
  renderPage();
  fireEvent.change(await screen.findByLabelText('Postcode or suburb'), { target: { value: '3025' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  await screen.findByTestId('dq-picked');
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

test('review I1: a suburb search with one match is picked straight away', async () => {
  renderPage();
  fireEvent.change(await screen.findByLabelText('Postcode or suburb'), { target: { value: 'altona north' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  expect(await screen.findByTestId('dq-picked')).toHaveTextContent('3025 VIC — Melbourne Metro');
});

test('review I2: a failed place search shows the server error, not the hint', async () => {
  const ok = global.fetch.getMockImplementation();
  global.fetch.mockImplementation(async (url, opts) => (String(url).includes('resource=zones')
    ? { ok: false, status: 409, json: async () => ({ error: 'The delivery calculator needs database update 0021, which has not been applied yet' }) }
    : ok(url, opts)));
  renderPage();
  fireEvent.change(await screen.findByLabelText('Postcode or suburb'), { target: { value: '3025' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('database update 0021');
  expect(screen.queryByText(/Search by a 4-digit postcode/)).not.toBeInTheDocument();
});

test('a blank or 0 quantity disables Get quote; typing a new place clears the old pick', async () => {
  renderPage();
  fireEvent.change(await screen.findByLabelText('Postcode or suburb'), { target: { value: '3025' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  await screen.findByTestId('dq-picked');
  fireEvent.change(screen.getByLabelText('…or an other item by size'), { target: { value: 'benches' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
  expect(screen.getByRole('button', { name: 'Get quote' })).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Quantity for Other item — Benches'), { target: { value: '0' } });
  expect(screen.getByRole('button', { name: 'Get quote' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Quantity for Other item — Benches'), { target: { value: '2' } });
  expect(screen.getByRole('button', { name: 'Get quote' })).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Postcode or suburb'), { target: { value: '2000' } });
  expect(screen.queryByTestId('dq-picked')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Get quote' })).toBeDisabled();
});

test('Get quote stays disabled until a place and an item are chosen', async () => {
  renderPage();
  expect(await screen.findByRole('button', { name: 'Get quote' })).toBeDisabled();
});

test('a quote-on-request result says so and shows the guide', async () => {
  global.fetch.mockImplementation(async (url) => {
    const u = String(url);
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.includes('resource=categories')) return json({ categories: CATEGORIES });
    if (u.includes('resource=zones')) return json({ matches: [{ postcode: '4870', state: 'QLD', zone_name: 'North & Far North QLD', mode: 'quote', localities: 'Cairns' }] });
    if (u.includes('resource=quote')) return json({ ...QUOTE, quote: { ...QUOTE.quote, mode: 'quote', total: null, guide: 1949, message: 'Quote on request (guide $1,949, logistics to confirm).' }, zone: { name: 'North & Far North QLD', mode: 'quote' }, text: 'Delivery to 4870: quote on request. Questions? Call 1300 769 556.' });
    return json(PRODUCTS);
  });
  renderPage();
  fireEvent.change(await screen.findByLabelText('Postcode or suburb'), { target: { value: '4870' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  await screen.findByTestId('dq-picked');
  fireEvent.change(screen.getByLabelText('…or an other item by size'), { target: { value: 'treadmills' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
  fireEvent.click(screen.getByRole('button', { name: 'Get quote' }));
  expect(await screen.findByTestId('dq-total')).toHaveTextContent('Quote on request');
  expect(screen.getByText('Guide $1,949 — logistics to confirm')).toBeInTheDocument();
});

test('a workshop login sees the "not for you" message and calls no API', async () => {
  loginAs('ED', ['technician']);
  renderPage();
  expect(await screen.findByText(/for office, sales and logistics logins/)).toBeInTheDocument();
  expect(calls.filter((c) => c.u.includes('delivery-quote'))).toHaveLength(0);
});

test('Delivery Operations tabs show "Quote calculator" to sales but not to a technician', () => {
  const { unmount } = render(<MemoryRouter><DeliveryTabs /></MemoryRouter>);
  expect(screen.getByRole('link', { name: 'Quote calculator' })).toHaveAttribute('href', '/delivery_operations/quote');
  unmount();
  loginAs('ED', ['technician']);
  render(<MemoryRouter><DeliveryTabs /></MemoryRouter>);
  expect(screen.queryByRole('link', { name: 'Quote calculator' })).not.toBeInTheDocument();
});
