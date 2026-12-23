// P45 (owner approved 16 Dec 2026): the last 14 blue primary buttons (`bg-blue-500`, white on it fails AA at
// 3.68:1) are Brand Red #B50B1D — the only primary colour — with the same darker hover as P40 (#8f0917).
// Leads' All / My toggle: the selected one is a Brand Red fill, the other a Brand Red outline (flagged
// default). One test per page touched; behaviour is otherwise unchanged (Podium stays hidden).
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import LandingPage from '../landingpage';
import Register from '../register';
import Settings from '../settings';
import CustomersPage from '../customers/index';
import EditCustomerPage from '../customers/edit';
import CreateCustomerModal from '../../components/CreateCustomerModal';
import WaitlistPage from '../waitlist/index';
import CreateWaitlistPage from '../waitlist/create';
import CreateWorkorderPage from '../create_workorder';
import Leads from '../leads';
import CollectionDetailPage from '../delivery_operations/collections/[id]';

jest.mock('react-hot-toast', () => {
  const t = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), loading: jest.fn(() => 'id'), dismiss: jest.fn() });
  return { __esModule: true, default: t, toast: t, Toaster: () => null };
});

const RED = 'bg-[#B50B1D]';
const HOVER = 'hover:bg-[#8f0917]';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function login(roles = ['superadmin'], id = 'GS') {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: id, access: roles[0], roles }));
}
beforeEach(() => {
  localStorage.clear();
  const H = { get: () => 'application/json' };
  global.fetch = jest.fn(async (url) => {
    const u = String(url);
    const body = u.startsWith('/api/customers?id=') ? { id: 7, name: 'Jo', email: 'jo@example.com' } : [];
    return { ok: true, status: 200, headers: H, json: async () => body, text: async () => JSON.stringify(body) };
  });
});
const inRouter = (el, path = '/', route = '/') => render(
  <MemoryRouter initialEntries={[path]}><Routes><Route path={route} element={el} /><Route path="*" element={<div />} /></Routes></MemoryRouter>,
);
const expectRed = (el) => {
  expect(el.className).toContain(RED);
  expect(el.className).toContain(HOVER);
  expect(el.className).not.toMatch(/\bbg-blue-500\b/);
};

test('login page: Login', async () => {
  inRouter(<LandingPage />);
  expectRed(await screen.findByRole('button', { name: /^login$/i }));
});

test('register page: Register', async () => {
  login();
  inRouter(<Register />);
  // The tab strip also has a "Register" tab; the primary button is the form's submit.
  const buttons = await screen.findAllByRole('button', { name: /^register$/i });
  const submit = buttons.find((b) => b.getAttribute('type') === 'submit');
  expectRed(submit);
});

test('settings: Change Password (and the hidden Podium connect button is red too)', async () => {
  login();
  inRouter(<Settings />);
  expectRed(await screen.findByRole('button', { name: /change password/i }));
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'settings.js'), 'utf8');
  expect(src).not.toMatch(/\bbg-blue-500\b/);
  expect((src.match(/bg-\[#B50B1D\]/g) || []).length).toBeGreaterThanOrEqual(2);
});

// P54 (owner approved 23 Dec 2026): the last darker-blue buttons outside the hidden Podium inbox.
test('collection page: Add Item', async () => {
  login();
  const collection = { id: 134, name: 'Test Gym', status: 'Confirmed', collection_date: '2027-01-11', inventory_applied_at: null };
  global.fetch = jest.fn(async (url) => ({
    ok: true, status: 200, headers: { get: () => 'application/json' },
    json: async () => (String(url).includes('/api/collections?id=134') ? { collection, items: [], extraction_factors: {} } : []),
  }));
  inRouter(<CollectionDetailPage />, '/collections/134', '/collections/:id');
  const add = await screen.findByRole('button', { name: /add item/i });
  expectRed(add);
  expect(add.className).not.toMatch(/blue/);
});

test('settings: Reconnect Podium account is a Brand Red outline when Podium is switched on, absent when it is off', async () => {
  const before = process.env.REACT_APP_FEATURE_PODIUM;
  login();
  global.fetch = jest.fn(async () => ({
    ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ connected: true, scopes: [] }),
  }));
  try {
    delete process.env.REACT_APP_FEATURE_PODIUM;
    const off = inRouter(<Settings />);
    await screen.findByRole('button', { name: /change password/i });
    expect(screen.queryByRole('button', { name: /reconnect podium/i })).toBeNull();
    off.unmount();
    process.env.REACT_APP_FEATURE_PODIUM = 'true';
    inRouter(<Settings />);
    const btn = await screen.findByRole('button', { name: /reconnect podium/i });
    const classes = new Set(btn.className.split(/\s+/));
    expect(classes.has('border-[#B50B1D]')).toBe(true);
    expect(classes.has('text-[#B50B1D]')).toBe(true);
    expect(btn.className).not.toMatch(/blue/);
  } finally {
    if (before === undefined) delete process.env.REACT_APP_FEATURE_PODIUM;
    else process.env.REACT_APP_FEATURE_PODIUM = before;
  }
});

test('customers list: + Add Customer', async () => {
  login(['staff'], 'SF');
  inRouter(<CustomersPage />);
  expectRed(await screen.findByRole('button', { name: /\+ add customer/i }));
});

test('edit customer: Save Changes', async () => {
  login(['staff'], 'SF');
  inRouter(<EditCustomerPage />, '/customers/7/edit', '/customers/:id/edit');
  expectRed(await screen.findByRole('button', { name: /save changes/i }));
});

test('create customer popup: Create Customer', async () => {
  render(<CreateCustomerModal onClose={jest.fn()} />);
  expectRed(await screen.findByRole('button', { name: /create customer/i }));
});

test('waitlist list: + Add Entry', async () => {
  login(['staff'], 'SF');
  inRouter(<WaitlistPage />);
  expectRed(await screen.findByRole('link', { name: /\+ add entry/i }));
});

test('waitlist create: Save', async () => {
  login(['staff'], 'SF');
  inRouter(<CreateWaitlistPage />);
  expectRed(await screen.findByRole('button', { name: /^save$/i }));
});

test('create workorder: Save Workorder', async () => {
  login();
  inRouter(<CreateWorkorderPage />);
  expectRed(await screen.findByRole('button', { name: /save workorder/i }));
});

test('leads: toggles show the selected one as a Brand Red fill, the other as an outline; + New lead and Create lead are red', async () => {
  login();
  inRouter(<Leads />);
  const all = await screen.findByRole('button', { name: /all leads/i });
  const mine = screen.getByRole('button', { name: /my leads/i });
  const selected = all.getAttribute('aria-pressed') === 'true' ? all : mine;
  const other = selected === all ? mine : all;
  expect(selected.className).toContain(RED);
  expect(selected.className).toContain('text-white');
  expect(other.className).toContain('text-[#B50B1D]');
  expect(other.className).toContain('bg-white');
  expect(other.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(other);
  expect(other.className).toContain(RED);
  expect(other.getAttribute('aria-pressed')).toBe('true');
  const newLead = screen.getByRole('button', { name: /\+ new lead/i });
  expectRed(newLead);
  await act(async () => { fireEvent.click(newLead); });
  expectRed(await screen.findByRole('button', { name: /create lead/i }));
});
