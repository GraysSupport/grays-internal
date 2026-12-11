// P37c — Delivery rates admin page (superadmin only; edits save a draft; approve makes it live).
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DeliveryRatesPage from '../delivery_operations/quote-rates';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const loginAs = (id, roles) => {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: id, access: roles[0], roles }));
};
const V1 = {
  id: 1, label: 'v1', status: 'active', jobs_used: 481, tiers: { 2: 0.6, 3: 0.3, 4: 0.3, max_items: 4 },
  zones: [
    { key: 'melbourne-metro', name: 'Melbourne Metro', mode: 'fixed', base_price: 309, guide_figure: null, sample_jobs: 114 },
    { key: 'northern-territory', name: 'Northern Territory', mode: 'quote', base_price: null, guide_figure: null, sample_jobs: 0 },
  ],
  factors: [{ key: 'treadmills', label: 'Treadmills', factor: 1 }, { key: 'benches', label: 'Benches', factor: 0.7 }],
};
const V2 = { ...V1, id: 2, label: 'v2', status: 'draft', created_by: 'GS', notes: 'Melb up', zones: [{ ...V1.zones[0], base_price: 329 }, V1.zones[1]] };

let calls; let versions;
beforeEach(() => {
  loginAs('GS', ['superadmin']);
  calls = []; versions = [V1];
  global.fetch = jest.fn(async (url, opts = {}) => {
    calls.push({ u: String(url), opts });
    const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (opts.method === 'POST') {
      const b = JSON.parse(opts.body);
      if (b.action === 'draft') { versions = [V2, V1]; return json({ id: 2, label: 'v2', status: 'draft' }, 201); }
      if (b.action === 'approve') { versions = [{ ...V2, status: 'active' }, { ...V1, status: 'retired' }]; return json({ id: 2, status: 'active' }); }
      if (b.action === 'discard') { versions = [V1]; return json({ id: 2, discarded: true }); }
    }
    return json({ versions });
  });
  window.confirm = jest.fn(() => true);
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderPage = () => render(<MemoryRouter><DeliveryRatesPage /></MemoryRouter>);

test('shows the live version: zone prices, sample sizes, factors and tiers', async () => {
  renderPage();
  expect(await screen.findByRole('heading', { name: /Live: v1/ })).toBeInTheDocument();
  const zones = screen.getByRole('table', { name: 'Zones v1' });
  expect(within(zones).getByText('$309')).toBeInTheDocument();
  expect(within(zones).getByText('114')).toBeInTheDocument();
  expect(screen.getByText('×0.70')).toBeInTheDocument();
  expect(screen.getByText(/item 2 60%/)).toBeInTheDocument();
  expect(screen.getByText(/5\+ items: quote on request/)).toBeInTheDocument();
});

test('editing saves a DRAFT with only the changed values; live prices are untouched', async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit as a new draft' }));
  fireEvent.change(screen.getByLabelText('Base Melbourne Metro'), { target: { value: '329' } });
  fireEvent.change(screen.getByLabelText('Why (note for the approver)'), { target: { value: 'Melb up' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save as draft' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Saved as draft v2. Live prices have not changed');
  const body = JSON.parse(calls.find((c) => c.opts.method === 'POST').opts.body);
  expect(body).toEqual({ action: 'draft', notes: 'Melb up', zones: [{ key: 'melbourne-metro', mode: 'fixed', base_price: '329', guide_figure: null }], factors: [] });
  expect(await screen.findByRole('region', { name: 'Draft v2' })).toBeInTheDocument();
});

test('tiers can be edited in a draft (only sent when changed)', async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit as a new draft' }));
  fireEvent.change(screen.getByLabelText('Tier item 2'), { target: { value: '0.5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save as draft' }));
  await screen.findByRole('status');
  const body = JSON.parse(calls.find((c) => c.opts.method === 'POST').opts.body);
  expect(body.tiers).toEqual({ 2: 0.5, 3: 0.3, 4: 0.3, max_items: 4 });
  expect(body.zones).toEqual([]);
});

test('approving a draft asks first, then makes it live', async () => {
  versions = [V2, V1];
  renderPage();
  const draft = await screen.findByRole('region', { name: 'Draft v2' });
  fireEvent.click(within(draft).getByRole('button', { name: 'Approve and make live' }));
  expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/Make v2 the live delivery rates/));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('v2 is now the live rate version'));
  expect(JSON.parse(calls.find((c) => c.opts.method === 'POST').opts.body)).toEqual({ action: 'approve', id: 2 });
});

test('cancelling the confirm sends nothing', async () => {
  versions = [V2, V1];
  window.confirm = jest.fn(() => false);
  renderPage();
  const draft = await screen.findByRole('region', { name: 'Draft v2' });
  fireEvent.click(within(draft).getByRole('button', { name: 'Discard draft' }));
  expect(calls.some((c) => c.opts.method === 'POST')).toBe(false);
});

test('a non-superadmin sees a refusal and no rates are requested', async () => {
  loginAs('LG', ['logistics']);
  renderPage();
  expect(await screen.findByText('Only a superadmin can view and change delivery rates.')).toBeInTheDocument();
  expect(calls).toHaveLength(0);
});
