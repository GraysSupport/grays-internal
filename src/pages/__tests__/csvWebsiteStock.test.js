// P17 (owner approved 14 Dec 2026): Products → Export CSV gains a "Website stock" column for the viewers
// who see that column on screen (superadmin + GM — the server decides, G25c); everyone else's CSV is
// unchanged. The CSV text matches the on-screen cell exactly, including "not on website". Read-only.
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ProductsPage from '../products';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn() },
}));

const PRODUCTS = [
  { sku: 'TEC-TR600', name: 'Technogym Treadmill', brand: 'Technogym', stock: 5, price: '1795' },
  { sku: 'LFT-TRSE3HD', name: 'Life Fitness', brand: 'LF', stock: 6, price: '2495' },
  { sku: 'G25-NOWEB', name: 'Not on site', brand: 'GEN', stock: 2, price: '100' },
  { sku: 'G25-DRAFT', name: 'Draft on site', brand: 'GEN', stock: 2, price: '100' },
  { sku: 'G25-NONE', name: 'No website row', brand: 'GEN', stock: 1, price: '100' },
  { sku: 'G25-ERR', name: 'Unreadable', brand: 'GEN', stock: 1, price: '100' },
];
const COLUMN = {
  available: true, source: 'live', checkedAt: '2026-11-19T00:00:00Z', errors: [],
  items: {
    'TEC-TR600': { website: 4, state: 'mismatch' },
    'LFT-TRSE3HD': { website: 6, state: 'match' },
    'G25-NOWEB': { website: null, state: 'not_on_website' },
    'G25-DRAFT': { website: 2, state: 'match', published: false },
    'G25-ERR': { website: null, state: 'unknown' },
  },
};

function login(id, roles) {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: id, access: roles[0], roles }));
}
function installFetch(column = [200, COLUMN]) {
  const reply = ([status, json]) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
  global.fetch = jest.fn(async (url) => {
    const u = String(url);
    if (u.includes('/api/website-stock?resource=column')) return reply(column);
    if (u.includes('/api/website-stock')) return reply([200, { report: null }]);
    return reply([200, PRODUCTS]);
  });
}

let blobs;
let RealBlob;
const realFetch = global.fetch;
beforeEach(() => {
  localStorage.clear();
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}); // review m4: no jsdom navigation noise
  blobs = [];
  RealBlob = global.Blob;
  global.Blob = class { constructor(parts) { blobs.push(parts.join('')); } };
  global.URL.createObjectURL = jest.fn(() => 'blob:x');
  global.URL.revokeObjectURL = jest.fn();
});
afterEach(() => { global.Blob = RealBlob; global.fetch = realFetch; jest.restoreAllMocks(); });

const renderPage = () => render(
  <MemoryRouter initialEntries={['/products']}>
    <Routes><Route path="/products" element={<ProductsPage />} /></Routes>
  </MemoryRouter>,
);
const parse = (csv) => csv.replace(/^﻿/, '').split('\r\n').map((l) => l.slice(1, -1).split('","'));
async function exportCsv({ waitForColumn, search }) {
  renderPage();
  await screen.findByText('TEC-TR600');
  // Review m2: wait for the column request to have been made and settled before exporting.
  await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => String(u).includes('resource=column'))).toBe(true));
  await act(async () => {});
  if (waitForColumn) await screen.findByRole('columnheader', { name: 'Website stock' });
  if (search) fireEvent.change(screen.getByPlaceholderText('Search by SKU, name, or brand'), { target: { value: search } });
  const callsBefore = global.fetch.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: /export csv/i }));
  expect(global.fetch.mock.calls.length).toBe(callsBefore); // review m3: export never calls the website (or anything)
  const rows = parse(blobs.join(''));
  const head = rows[0];
  const bySku = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]));
  return { head, bySku };
}

test('superadmin: CSV has a "Website stock" column matching the screen, incl. "not on website"', async () => {
  login('GS', ['superadmin']);
  installFetch();
  const { head, bySku } = await exportCsv({ waitForColumn: true });
  const i = head.indexOf('Website stock');
  expect(i).toBeGreaterThan(-1);
  expect(bySku['TEC-TR600'][i]).toBe('4');
  expect(bySku['LFT-TRSE3HD'][i]).toBe('6');
  expect(bySku['G25-NOWEB'][i]).toBe('not on website');
  expect(bySku['G25-DRAFT'][i]).toBe('2 (not published)');
  expect(bySku['G25-NONE'][i]).toBe('—');
  expect(bySku['G25-ERR'][i]).toBe("couldn't read");
  // …and each value is exactly what the table shows in that row
  const cells = (sku) => Array.from(screen.getByText(sku).closest('tr').querySelectorAll('td')).map((td) => td.textContent);
  const col = Array.from(screen.getAllByRole('columnheader')).findIndex((h) => h.textContent === 'Website stock');
  for (const sku of Object.keys(bySku)) expect(bySku[sku][i]).toBe(cells(sku)[col]);
});

test('GM (admin) who sees the column gets it in the CSV too', async () => {
  login('GA', ['admin']);
  installFetch();
  const { head, bySku } = await exportCsv({ waitForColumn: true });
  const i = head.indexOf('Website stock');
  expect(head).not.toContain('Cost'); // GM sees no cost, so the column sits at a different index
  expect(bySku['G25-NOWEB'][i]).toBe('not on website');
  expect(bySku['TEC-TR600'][i]).toBe('4');
});

test('a filtered list exports only the matching rows, with their website stock', async () => {
  login('GS', ['superadmin']);
  installFetch();
  const { head, bySku } = await exportCsv({ waitForColumn: true, search: 'G25-NOWEB' });
  expect(Object.keys(bySku)).toEqual(['G25-NOWEB']);
  expect(bySku['G25-NOWEB'][head.indexOf('Website stock')]).toBe('not on website');
});

test('a login the server refuses (403) gets the CSV unchanged — no Website stock column', async () => {
  login('SF', ['staff']);
  installFetch([403, { error: 'Not allowed' }]);
  const { head } = await exportCsv({ waitForColumn: false });
  expect(head).not.toContain('Website stock');
  expect(head.slice(0, 5)).toEqual(['SKU', 'Name', 'Brand', 'Stock', 'Price']);
});

test('website not set up (available: false) → CSV unchanged', async () => {
  login('GS', ['superadmin']);
  installFetch([200, { available: false, reason: 'not set up' }]);
  const { head } = await exportCsv({ waitForColumn: false });
  expect(head).not.toContain('Website stock');
});
