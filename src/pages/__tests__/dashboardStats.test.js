// G19 (owner, 29 Oct 2026) — "when logged in as technicians or workshop or any other roles aside
// from superadmin, admin, logistics and sales, the statistics in the home page doesn't seem to be
// showing any numbers from the workorders, stock etc. Fix this as a priority."
//
// THE BUG: G17 made the dashboard skip ALL its data loads for a workshop login (technician /
// workshop role / the WK kiosk), but still drew the "Delivery & Operations" panel — so every card
// read 0. And the five loads were one Promise.all: one refused or failing endpoint blanked the
// numbers from the other four as well.
//
// WHAT THESE TESTS PIN:
//  - workshop logins see real job + stock counts (not zeros);
//  - they still never load or see the waitlist (customer email + phone — G17 stays intact), and
//    their workorder / delivery loads identify the caller so the server redacts money + contact;
//  - one failing endpoint only hides its own cards, and says so instead of showing a fake 0.

import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from '../dashboard';

const PAST = '2020-01-15';
const FUTURE = '2099-01-15';
const todayISO = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const DATA = {
  products: [
    { sku: 'A', name: 'Treadmill', stock: 2, price: 1795 },
    { sku: 'B', name: 'Rower', stock: 0, price: 995 },
    { sku: 'C', name: 'Bench', stock: 5, price: 295 },
  ],
  waitlist: [{ product_sku: 'B', customer_id: 7, stock: 0, coming_in_date: FUTURE }],
  workorder: [
    { workorder_id: 1, status: 'Work Ordered', estimated_completion: PAST, important_flag: true, date_created: new Date().toISOString() },
    { workorder_id: 2, status: 'Work Ordered', estimated_completion: FUTURE, important_flag: false, date_created: new Date().toISOString() },
    { workorder_id: 3, status: 'Completed', estimated_completion: PAST, important_flag: true, date_created: new Date().toISOString() },
    // G23: a cancelled workorder counts nowhere (not active, not past target, not important).
    { workorder_id: 4, status: 'Cancelled', estimated_completion: PAST, important_flag: true, date_created: new Date().toISOString() },
  ],
  delivery: [
    { delivery_id: 1, delivery_status: 'To Be Booked', delivery_state: 'VIC' },
    { delivery_id: 2, delivery_status: 'To Be Booked', delivery_state: 'NSW' },
    { delivery_id: 3, delivery_status: 'Booked for Delivery', delivery_date: todayISO(), removalist_id: 3 },
  ],
  collections: [{ collection_id: 1, collection_date: todayISO(), status: 'Booked' }],
};

const KEYS = ['products', 'waitlist', 'workorder', 'delivery', 'collections'];
const keyOf = (url) => KEYS.find((k) => String(url).includes(`/api/${k}`));

/** fetch mock: every endpoint answers with DATA, except the ones listed in `fail` (HTTP 500). */
function mockFetch({ fail = [] } = {}) {
  return jest.fn(async (url) => {
    const key = keyOf(url);
    if (fail.includes(key)) {
      return { ok: false, status: 500, json: async () => ({ error: 'boom' }), text: async () => 'boom' };
    }
    const body = key ? DATA[key] : {};
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  });
}

function renderAs(user) {
  localStorage.setItem('user', JSON.stringify(user));
  return render(
    <MemoryRouter>
      <Dashboard />
    </MemoryRouter>,
  );
}

/** The number shown on an analytics card, by its heading. */
const card = (label) => screen.getByRole('heading', { name: label, level: 3 }).parentElement;
const cardValue = (label) => card(label).querySelector('p').textContent;
const fetchedKeys = () => global.fetch.mock.calls.map(([url]) => keyOf(url));
const callFor = (key) => global.fetch.mock.calls.find(([url]) => keyOf(url) === key);

const TECHNICIAN = { id: 'TC', name: 'Tech', access: 'technician', roles: ['technician'] };
const WORKSHOP = { id: 'WS', name: 'Workshop', access: 'staff', roles: ['workshop'] };
const WK = { id: 'WK', name: 'Workshop kiosk', access: 'admin', roles: ['admin'] };
const STAFF = { id: 'ST', name: 'Staff', access: 'staff', roles: ['staff'] };
const SUPERADMIN = { id: 'NK', name: 'Nick', access: 'superadmin', roles: ['superadmin'] };

beforeEach(() => {
  global.fetch = mockFetch();
});

afterEach(() => {
  localStorage.clear();
  jest.resetAllMocks();
});

// Workshop phone home (owner, 11 Dec 2026): workshop logins no longer get the dashboard numbers —
// they land on quick links + the dispatch-evidence search (components/WorkshopHome.js). This
// replaces G19's "workshop logins see real numbers"; G17 still holds (nothing with customer
// contact or money is loaded at all now).
describe.each([
  ['a technician', TECHNICIAN],
  ['the workshop role', WORKSHOP],
  ['the WK kiosk (an admin login, restricted by id)', WK],
])('Workshop phone home — %s gets quick links, not numbers', (_name, who) => {
  test('the quick-link home is shown and no dashboard card is', async () => {
    renderAs(who);
    expect(await screen.findByTestId('workshop-home')).toBeInTheDocument();
    expect(screen.queryByText('Dashboard Analytics')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Active Workorders', level: 3 })).not.toBeInTheDocument();
  });

  test('none of the dashboard data is loaded (waitlist, workorders, deliveries, stock, collections)', async () => {
    renderAs(who);
    await screen.findByTestId('workshop-home');
    for (const key of ['waitlist', 'workorder', 'delivery', 'products', 'collections']) {
      expect(fetchedKeys()).not.toContain(key);
    }
  });

  test('quick links only go to pages this login can open', async () => {
    renderAs(who);
    const nav = within(await screen.findByRole('navigation', { name: 'Quick links' }));
    const hrefs = nav.getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(hrefs.some((h) => /products|waitlist|customers|collections/.test(h))).toBe(false);
    // The kiosk's ops entry is /workshop (G17/G24); technicians + the workshop role get Current
    // Workorders and the view-only Schedule.
    if (who.id === 'WK') expect(hrefs).toContain('/workshop');
    else expect(hrefs).toEqual(expect.arrayContaining(['/delivery_operations', '/delivery_operations/schedule']));
  });
});
describe('G19 — a technician who also holds an office role is an office login', () => {
  test('technician + staff gets the full dashboard, waitlist included', async () => {
    renderAs({ id: 'TS', name: 'Tech Staff', access: 'technician', roles: ['technician', 'staff'] });
    await waitFor(() => expect(cardValue('Total Waitlist Entries')).toBe('1'));
    expect(fetchedKeys()).toContain('waitlist');
    expect(card('Total Products')).toHaveClass('cursor-pointer');
  });
});

describe('G19 — office logins are unchanged', () => {
  test('a superadmin still gets every card, waitlist included, all linked', async () => {
    renderAs(SUPERADMIN);
    await waitFor(() => expect(cardValue('Active Workorders')).toBe('2'));
    expect(cardValue('Total Waitlist Entries')).toBe('1');
    expect(cardValue('Total Products')).toBe('3');
    for (const label of ['Total Products', 'Total Waitlist Entries', 'Active Workorders', 'Deliveries Today (Booked)', 'Collections This Week']) {
      expect(card(label)).toHaveClass('cursor-pointer');
    }
  });

  test('cards read "…" while loading, not a fake 0', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const real = mockFetch();
    global.fetch = jest.fn(async (url) => { await gate; return real(url); });
    renderAs(SUPERADMIN);
    expect(await screen.findByRole('heading', { name: 'Active Workorders', level: 3 })).toBeInTheDocument();
    expect(cardValue('Active Workorders')).toBe('…');
    release();
    await waitFor(() => expect(cardValue('Active Workorders')).toBe('2'));
  });

  test('a staff login gets the full dashboard', async () => {
    renderAs(STAFF);
    await waitFor(() => expect(cardValue('Total Waitlist Entries')).toBe('1'));
    expect(cardValue('Active Workorders')).toBe('2');
  });
});

describe('G19 — one failing source only hides its own numbers', () => {
  test('a failing waitlist does not blank the workorder and stock cards', async () => {
    global.fetch = mockFetch({ fail: ['waitlist'] });
    renderAs(SUPERADMIN);
    await waitFor(() => expect(cardValue('Total Waitlist Entries')).toMatch(/not available/i));
    expect(cardValue('Active Workorders')).toBe('2');
    expect(cardValue('Total Products')).toBe('3');
  });

  test('a failing workorder load says so instead of showing 0', async () => {
    global.fetch = mockFetch({ fail: ['workorder'] });
    renderAs(STAFF);
    await waitFor(() => expect(cardValue('Active Workorders')).toMatch(/not available/i));
    expect(cardValue('Total Products')).toBe('3');
    expect(cardValue('Deliveries Today (Booked)')).toBe('1');
  });

  test('a failing delivery load says so on the cards AND the chart (no fake "none")', async () => {
    global.fetch = mockFetch({ fail: ['delivery'] });
    renderAs(SUPERADMIN);
    await waitFor(() => expect(cardValue('Deliveries Today (Booked)')).toMatch(/not available/i));
    expect(screen.getByText(/deliveries could not be loaded/i)).toBeInTheDocument();
    expect(screen.queryByText(/No “To Be Booked” deliveries/)).not.toBeInTheDocument();
    expect(cardValue('Active Workorders')).toBe('2');
  });

  test('a failing collections load only hides the collection cards', async () => {
    global.fetch = mockFetch({ fail: ['collections'] });
    renderAs(STAFF);
    await waitFor(() => expect(cardValue('Collections This Week')).toMatch(/not available/i));
    expect(cardValue('Active Workorders')).toBe('2');
  });
});
