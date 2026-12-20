// P18 (owner approved 14 Dec 2026): a "Website drift" tile on the superadmin dashboard — "N differences
// (checked <when>)" from the STORED weekly report (GET /api/website-stock?resource=report, which the
// server already limits to superadmins), linking to Products → Website drift. Read-only; hidden when
// no report exists, when the server refuses or fails, and for every other login (never even requested).
// Review I1/I3/M4: never a false all-clear — unread products, an old report and sample data say so.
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

const NOW = new Date('2026-12-15T03:00:00Z');
const REPORT = {
  createdAt: '2026-12-14T20:00:30Z', status: 'ok', error: null,
  checkedAt: '2026-12-14T20:00:00Z', source: 'live',
  counts: { checked: 965, mismatches: 3, notOnWebsite: 2, unknown: 0 },
  rows: [{ sku: 'A' }, { sku: 'B' }, { sku: 'C' }, { sku: 'D' }, { sku: 'E' }],
  errors: [],
};
// For the rendered page (real clock): a report from an hour ago.
const recent = () => ({ ...REPORT, checkedAt: new Date(Date.now() - 3600e3).toISOString(), createdAt: new Date(Date.now() - 3590e3).toISOString() });

function mockFetch({ report = [200, { report: recent() }], reject = false } = {}) {
  return jest.fn(async (url) => {
    const u = String(url);
    if (u.includes('/api/website-stock')) {
      if (reject) throw new TypeError('Failed to fetch');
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
  test('counts the differences (different + not on website) and says when it was checked (Melbourne)', () => {
    const s = driftTileSummary(REPORT, NOW);
    expect(s.count).toBe(5);
    expect(s.text).toBe('5 differences');
    expect(s.when).toMatch(/Tue,? 15 Dec/); // 20:00 UTC Mon = 07:00 Tue in Melbourne (AEDT)
    expect(s.notes).toEqual([]);
    expect(s.warn).toBe(true);
  });
  test('one difference / none', () => {
    expect(driftTileSummary({ ...REPORT, counts: { checked: 965, mismatches: 1, notOnWebsite: 0, unknown: 0 } }, NOW).text).toBe('1 difference');
    const none = driftTileSummary({ ...REPORT, counts: { checked: 965, mismatches: 0, notOnWebsite: 0, unknown: 0 } }, NOW);
    expect(none.text).toBe('No differences');
    expect(none.warn).toBe(false);
  });
  test('review I1: the website could not be read at all → never "No differences"', () => {
    const s = driftTileSummary({ ...REPORT, status: 'partial', counts: { checked: 965, mismatches: 0, notOnWebsite: 0, unknown: 965 } }, NOW);
    expect(s.text).toBe("Couldn't read the website");
    expect(s.warn).toBe(true);
  });
  test('review I1: some products unread (even with status ok) → "No differences in X of Y" + a partial note', () => {
    const s = driftTileSummary({ ...REPORT, status: 'ok', counts: { checked: 965, mismatches: 0, notOnWebsite: 0, unknown: 200 } }, NOW);
    expect(s.text).toBe('No differences in 765 of 965 products');
    expect(s.notes).toContain('Partial check — 200 products could not be read');
    expect(s.warn).toBe(true);
    expect(driftTileSummary({ ...REPORT, status: 'partial' }, NOW).notes[0]).toMatch(/partial check/i);
  });
  test('review I3: a report more than 8 days old says it is out of date and shows the year', () => {
    const s = driftTileSummary({ ...REPORT, checkedAt: '2026-11-30T20:00:00Z' }, NOW);
    expect(s.notes).toContain('Out of date — the weekly check may not be running');
    expect(s.when).toMatch(/2026/);
    expect(s.warn).toBe(true);
  });
  test('review M4: sample (mock) data is labelled', () => {
    expect(driftTileSummary({ ...REPORT, source: 'mock' }, NOW).notes).toContain('Sample website data (no website connection here)');
  });
  test('review M8: a bad date still keeps the notes; counts missing → rows; no report → null', () => {
    const s = driftTileSummary({ ...REPORT, status: 'partial', checkedAt: 'nonsense', createdAt: null }, NOW);
    expect(s.when).toBe('');
    expect(s.notes[0]).toMatch(/partial check/i);
    expect(driftTileSummary({ ...REPORT, counts: undefined }, NOW).count).toBe(5);
    expect(driftTileSummary(null)).toBeNull();
    expect(driftTileSummary(undefined)).toBeNull();
  });
  test('review I2: the accessible label carries everything shown', () => {
    const s = driftTileSummary({ ...REPORT, status: 'partial', counts: { ...REPORT.counts, unknown: 3 }, source: 'mock' }, NOW);
    expect(s.label).toMatch(/^Website drift: 5 differences\. checked .*Partial check — 3 products could not be read\. Sample website data/);
  });
});

describe('Dashboard tile', () => {
  test('superadmin sees "Website drift: 5 differences (checked …)" and it opens Products → Website drift', async () => {
    global.fetch = mockFetch();
    renderAs(SUPERADMIN);
    const heading = await screen.findByRole('heading', { name: 'Website drift', level: 3 });
    const tile = heading.closest('[data-testid="drift-tile"]');
    expect(tile).toHaveTextContent('5 differences');
    expect(tile).toHaveTextContent(/checked /);
    expect(reportCalls().map(([u]) => String(u))).toEqual(['/api/website-stock?resource=report&summary=1']); // P50: counts only
    expect(reportCalls().every(([, o]) => !o || !o.method || o.method === 'GET')).toBe(true);
    await userEvent.click(screen.getByRole('link', { name: /website drift/i }));
    expect(await screen.findByTestId('products-page')).toBeInTheDocument();
  });

  test('a report that could not read the website says so on the tile (and in its label)', async () => {
    global.fetch = mockFetch({ report: [200, { report: { ...recent(), status: 'partial', counts: { checked: 965, mismatches: 0, notOnWebsite: 0, unknown: 965 }, rows: [] } }] });
    renderAs(SUPERADMIN);
    const heading = await screen.findByRole('heading', { name: 'Website drift', level: 3 });
    expect(heading.closest('[data-testid="drift-tile"]')).toHaveTextContent("Couldn't read the website");
    expect(screen.getByRole('link', { name: /couldn't read the website/i })).toBeInTheDocument();
  });

  test.each([
    ['no stored report', { report: [200, { report: null }] }],
    ['the server refuses (403)', { report: [403, { error: 'The drift report is for superadmins' }] }],
    ['the request fails', { reject: true }],
  ])('%s → no tile, no error', async (_n, opts) => {
    global.fetch = mockFetch(opts);
    renderAs(SUPERADMIN);
    await waitFor(() => expect(reportCalls().length).toBe(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('heading', { name: 'Website drift' })).not.toBeInTheDocument();
  });

  test('leaving the page before the report arrives does not update it (no act warning / crash)', async () => {
    let resolve;
    global.fetch = jest.fn((url) => (String(url).includes('/api/website-stock')
      ? new Promise((r) => { resolve = r; })
      : Promise.resolve({ ok: true, status: 200, json: async () => [] })));
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = renderAs(SUPERADMIN);
    await waitFor(() => expect(resolve).toBeDefined());
    unmount();
    resolve({ ok: true, status: 200, json: async () => ({ report: recent() }) });
    await new Promise((r) => setTimeout(r, 0));
    expect(errors.mock.calls.some((c) => /unmounted|not wrapped in act/i.test(String(c[0])))).toBe(false);
  });

  test.each([['the GM (admin)', GM], ['staff', STAFF], ['a technician', TECH]])('%s never requests the report and sees no tile', async (_n, who) => {
    global.fetch = mockFetch();
    renderAs(who);
    // Review m9: wait for the signed-in name (the user is read in an effect), then for any loads to settle.
    await screen.findByText(new RegExp(`Hello, ${who.name}`));
    await new Promise((r) => setTimeout(r, 0));
    expect(reportCalls().length).toBe(0);
    expect(screen.queryByRole('heading', { name: 'Website drift' })).not.toBeInTheDocument();
  });
});
