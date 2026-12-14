// P18 (owner approved 14 Dec 2026): a "Website drift" tile on the superadmin dashboard — "N differences
// (checked <when>)" from the STORED weekly report (GET /api/website-stock?resource=report, which the
// server already limits to superadmins), linking to Products → Website drift. Read-only; hidden when
// no report exists, when the server refuses, and for every other login (never even requested).
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import Dashboard from '../dashboard';
import { driftTileSummary } from '../../utils/websiteStockColumn';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const REPORT = {
  createdAt: '2026-12-14T20:00:30Z', status: 'ok', error: null,
  checkedAt: '2026-12-14T20:00:00Z', source: 'live',
  counts: { checked: 965, mismatches: 3, notOnWebsite: 2, unknown: 0 },
  rows: [{ sku: 'A' }, { sku: 'B' }, { sku: 'C' }, { sku: 'D' }, { sku: 'E' }],
  errors: [],
};

function mockFetch({ report = [200, { report: REPORT }] } = {}) {
  return jest.fn(async (url) => {
    const u = String(url);
    if (u.includes('/api/website-stock')) {
      const [status, json] = report;
      return { ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json) };
    }
    return { ok: true, status: 200, json: async () => [], text: async () => '[]' };
  });
}
const reportCalls = () => global.fetch.mock.calls.filter(([u]) => String(u).includes('/api/website-stock'));

function renderAs(user) {
  localStorage.setItem('user', JSON.stringify(user));
  return render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/products" element={<div data-testid="products-page" />} />
      </Routes>
    </MemoryRouter>,
  );
}
const SUPERADMIN = { id: 'NK', name: 'Nick', access: 'superadmin', roles: ['superadmin'] };
const GM = { id: 'GA', name: 'GM', access: 'admin', roles: ['admin'] };
const STAFF = { id: 'ST', name: 'Staff', access: 'staff', roles: ['staff'] };
const TECH = { id: 'TC', name: 'Tech', access: 'technician', roles: ['technician'] };

afterEach(() => { localStorage.clear(); jest.resetAllMocks(); });

describe('driftTileSummary', () => {
  test('counts the differences (different + not on website) and says when it was checked', () => {
    const s = driftTileSummary(REPORT);
    expect(s.count).toBe(5);
    expect(s.text).toBe('5 differences');
    expect(s.when).toMatch(/Tue,? 15 Dec/); // 20:00 UTC Mon = 07:00 Tue in Melbourne (AEDT)
    expect(s.partial).toBe(false);
  });
  test('one difference / none / partial check', () => {
    expect(driftTileSummary({ ...REPORT, counts: { mismatches: 1, notOnWebsite: 0 } }).text).toBe('1 difference');
    expect(driftTileSummary({ ...REPORT, counts: { mismatches: 0, notOnWebsite: 0 } }).text).toBe('No differences');
    expect(driftTileSummary({ ...REPORT, status: 'partial' }).partial).toBe(true);
  });
  test('falls back to the rows when counts are missing; no report → null', () => {
    expect(driftTileSummary({ ...REPORT, counts: undefined }).count).toBe(5);
    expect(driftTileSummary(null)).toBeNull();
    expect(driftTileSummary(undefined)).toBeNull();
  });
});

describe('Dashboard tile', () => {
  test('superadmin sees "Website drift: 5 differences (checked …)" and it opens Products → Website drift', async () => {
    global.fetch = mockFetch();
    renderAs(SUPERADMIN);
    const heading = await screen.findByRole('heading', { name: 'Website drift', level: 3 });
    const tile = heading.closest('[data-testid="drift-tile"]');
    expect(tile).toHaveTextContent('5 differences');
    expect(tile).toHaveTextContent(/checked Tue,? 15 Dec/);
    expect(reportCalls().map(([u]) => String(u))).toEqual(['/api/website-stock?resource=report']);
    expect(reportCalls().every(([, o]) => !o || !o.method || o.method === 'GET')).toBe(true);
    await userEvent.click(screen.getByRole('link', { name: /website drift/i }));
    expect(await screen.findByTestId('products-page')).toBeInTheDocument();
  });

  test('a partial report says so', async () => {
    global.fetch = mockFetch({ report: [200, { report: { ...REPORT, status: 'partial' } }] });
    renderAs(SUPERADMIN);
    const heading = await screen.findByRole('heading', { name: 'Website drift', level: 3 });
    expect(heading.closest('[data-testid="drift-tile"]')).toHaveTextContent(/partial/i);
  });

  test('no stored report → no tile', async () => {
    global.fetch = mockFetch({ report: [200, { report: null }] });
    renderAs(SUPERADMIN);
    await waitFor(() => expect(reportCalls().length).toBe(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('heading', { name: 'Website drift' })).not.toBeInTheDocument();
  });

  test('server refuses (403) → no tile, no error', async () => {
    global.fetch = mockFetch({ report: [403, { error: 'The drift report is for superadmins' }] });
    renderAs(SUPERADMIN);
    await waitFor(() => expect(reportCalls().length).toBe(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('heading', { name: 'Website drift' })).not.toBeInTheDocument();
  });

  test.each([['the GM (admin)', GM], ['staff', STAFF], ['a technician', TECH]])('%s never requests the report and sees no tile', async (_n, who) => {
    global.fetch = mockFetch();
    renderAs(who);
    await screen.findByText(/Hello/); // the page has rendered (a technician gets the workshop home, which loads nothing)
    await new Promise((r) => setTimeout(r, 0));
    expect(reportCalls().length).toBe(0);
    expect(screen.queryByRole('heading', { name: 'Website drift' })).not.toBeInTheDocument();
  });
});
