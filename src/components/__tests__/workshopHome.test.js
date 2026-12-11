// Workshop phone home (owner, 11 Dec 2026): workshop logins get quick links instead of dashboard
// numbers; one box searches a lot (L…) or an invoice (digits); a lot not yet on a workorder is
// assigned to a workorder item on the same page, then its dispatch evidence opens.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from '../../pages/dashboard';
import WorkshopHome, { workshopLinks } from '../WorkshopHome';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));
// The real panel talks to /api/evidence; here it only needs to show which item it opened for.
jest.mock('../DispatchEvidencePanel', () => ({
  __esModule: true,
  default: ({ workorderId, itemId, onBusyChange }) => (
    <div data-testid="evidence-panel">evidence WO {workorderId} item {itemId}
      <button type="button" onClick={() => onBusyChange?.(true)}>start upload</button>
    </div>
  ),
  DispatchEvidenceButton: ({ workorderId, label }) => <button type="button">{label} WO {workorderId}</button>,
}));
jest.mock('../CameraBarcodeScanner', () => ({
  __esModule: true,
  default: ({ onResult }) => <button type="button" onClick={() => onResult('L00012')}>fake scan</button>,
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const login = (user) => {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: user.id, access: user.access, roles: user.roles })}.sig`);
  localStorage.setItem('user', JSON.stringify(user));
};
const TECH = { id: 'TC', name: 'Tom', access: 'technician', roles: ['technician'] };

const UNASSIGNED = {
  kind: 'lot', assigned: false, can_assign: true,
  lot: { lot_id: 1, lot_number: 'L00012', product_sku: 'LIF-95T', status: 'In Stock', product_name: '95T Treadmill' },
  open_items: [
    { workorder_items_id: 777, workorder_id: 800, quantity: 1, item_status: 'Not in Workshop', product_name: '95T Treadmill', invoice_id: '19600' },
    { workorder_items_id: 778, workorder_id: 801, quantity: 2, item_status: 'In Workshop', product_name: '95T Treadmill', invoice_id: '19601' },
  ],
};
const ASSIGNED = {
  kind: 'lot', assigned: true, can_assign: false,
  lot: { lot_id: 1, lot_number: 'L00012', product_sku: 'LIF-95T', status: 'Assigned', product_name: '95T Treadmill', workorder_items_id: 777, workorder_id: 800, invoice_id: '19600', item_status: 'Not in Workshop' },
  open_items: [],
};
const INVOICE = {
  kind: 'invoice', invoice: '19545',
  workorders: [{ workorder_id: 731, invoice_id: '19545', workorder_status: 'Work Ordered', items: [
    { workorder_items_id: 501, product_name: '95T Treadmill', quantity: 1, item_status: 'In Workshop', lots: ['L00013'] },
    { workorder_items_id: 502, product_name: 'Bench', quantity: 1, item_status: 'Completed', lots: [] },
  ] }],
};

let lotState;
beforeEach(() => {
  lotState = UNASSIGNED;
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('resource=workshop-find')) {
      const q = decodeURIComponent(u.split('q=')[1]);
      if (/^\d+$/.test(q)) return { ok: true, status: 200, json: async () => INVOICE };
      return { ok: true, status: 200, json: async () => lotState };
    }
    if (u.includes('action=assign')) { lotState = ASSIGNED; return { ok: true, status: 200, json: async () => ({ success: true }) }; }
    return { ok: true, status: 200, json: async () => [] };
  });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const renderHome = () => render(<MemoryRouter><WorkshopHome user={TECH} navItems={[{ key: 'tech-checklist' }]} onLogout={jest.fn()} /></MemoryRouter>);
const box = () => screen.getByLabelText('Lot number or invoice number');
const searchFor = (v) => { fireEvent.change(box(), { target: { value: v } }); fireEvent.submit(box().closest('form')); };
const findCalls = () => global.fetch.mock.calls.filter(([u]) => String(u).includes('workshop-find'));

test('workshop logins land on quick links, and the dashboard numbers are not loaded', async () => {
  login(TECH);
  render(<MemoryRouter><Dashboard /></MemoryRouter>);
  expect(await screen.findByTestId('workshop-home')).toBeTruthy();
  const links = within(screen.getByRole('navigation', { name: 'Quick links' }));
  expect(links.getByRole('link', { name: /Current workorders/ }).getAttribute('href')).toBe('/delivery_operations');
  expect(links.getByRole('link', { name: /Tech checklist/ })).toBeTruthy();
  expect(links.getByRole('button', { name: /Log out/ })).toBeTruthy();
  expect(screen.queryByText('Dashboard Analytics')).toBeNull();
  expect(global.fetch.mock.calls.some(([u]) => ['/api/products', '/api/workorder', '/api/delivery'].includes(String(u)))).toBe(false);
});

test('office logins still get the dashboard numbers', async () => {
  login({ id: 'GS', name: 'Nick', access: 'superadmin', roles: ['superadmin'] });
  render(<MemoryRouter><Dashboard /></MemoryRouter>);
  expect(await screen.findByText('Dashboard Analytics')).toBeTruthy();
  expect(screen.queryByTestId('workshop-home')).toBeNull();
});

test('the WK kiosk gets the workshop jobs link instead of the ops pages', () => {
  const keys = workshopLinks({ user: { id: 'WK' }, navItems: [] }).map((l) => l.key);
  expect(keys).toContain('workshop');
  expect(keys).not.toContain('schedule');
  expect(keys).not.toContain('current');
});

test('the box tells lot from invoice, and refuses anything else without calling the server', async () => {
  login(TECH);
  renderHome();
  fireEvent.change(box(), { target: { value: '19545' } });
  expect(screen.getByText('Invoice number 19545')).toBeTruthy();
  fireEvent.change(box(), { target: { value: 'l0012' } });
  expect(screen.getByText('Lot number L0012')).toBeTruthy();
  searchFor('ABC');
  expect(await screen.findByRole('alert')).toHaveTextContent(/all digits/);
  expect(findCalls()).toHaveLength(0);
});

test('invoice search lists the items with their lots and an evidence button per workorder', async () => {
  login(TECH);
  renderHome();
  searchFor('19545');
  expect(await screen.findByText('Invoice 19545')).toBeTruthy();
  expect(screen.getByText('L00013')).toBeTruthy();
  expect(screen.getByText('No lot assigned')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add dispatch evidence WO 731' })).toBeTruthy();
});

test('scan an unassigned lot → pick its workorder item → assign → its evidence opens', async () => {
  login(TECH);
  renderHome();
  fireEvent.click(screen.getByRole('button', { name: /Scan lot number/ }));
  fireEvent.click(screen.getByRole('button', { name: 'fake scan' }));
  expect(await screen.findByText(/isn't on a workorder yet\. Pick the workorder item/)).toBeTruthy();
  expect(String(findCalls()[0][0])).toContain('q=L00012');
  const assignBtn = screen.getByRole('button', { name: 'Pick an item above' });
  expect(assignBtn).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /Invoice 19601/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Assign L00012 to invoice 19601' }));
  await waitFor(() => expect(global.fetch.mock.calls.some(([u]) => String(u).includes('action=assign'))).toBe(true));
  const [, opts] = global.fetch.mock.calls.find(([u]) => String(u).includes('action=assign'));
  expect(JSON.parse(opts.body)).toEqual({ lot_id: 1, workorder_items_id: 778 });
  expect(opts.headers.Authorization).toMatch(/^Bearer /);
  expect(await screen.findByTestId('evidence-panel')).toHaveTextContent('evidence WO 800 item 777');
});

test('an assigned lot opens its item evidence straight away', async () => {
  lotState = ASSIGNED;
  login(TECH);
  renderHome();
  searchFor('L12');
  expect(await screen.findByTestId('evidence-panel')).toHaveTextContent('evidence WO 800 item 777');
  expect(screen.getByText(/On invoice/)).toHaveTextContent('On invoice 19600 · WO 800');
});

test('no open workorder for the product → tells the user to ask the office', async () => {
  lotState = { ...UNASSIGNED, open_items: [] };
  login(TECH);
  renderHome();
  searchFor('L00012');
  expect(await screen.findByText(/Ask the office to add it to the workorder first/)).toBeTruthy();
});

test('a wrong-model refusal from the server is explained', async () => {
  login(TECH);
  global.fetch.mockImplementation(async (url) => {
    const u = String(url);
    if (u.includes('action=assign')) return { ok: false, status: 409, json: async () => ({ error: 'WRONG_MODEL', lot_sku: 'LIF-95T', item_sku: 'LIF-97T' }) };
    return { ok: true, status: 200, json: async () => UNASSIGNED };
  });
  renderHome();
  searchFor('L00012');
  fireEvent.click(await screen.findByRole('button', { name: /Invoice 19600/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Assign L00012 to invoice 19600' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Wrong model: the lot is LIF-95T, the item is LIF-97T.');
});

test('a slow earlier search never replaces a newer one', async () => {
  login(TECH);
  let releaseInvoice;
  global.fetch = jest.fn((url) => {
    const u = String(url);
    if (u.includes('q=19545')) return new Promise((r) => { releaseInvoice = () => r({ ok: true, status: 200, json: async () => INVOICE }); });
    return Promise.resolve({ ok: true, status: 200, json: async () => ASSIGNED });
  });
  renderHome();
  searchFor('19545');
  searchFor('L00012');
  expect(await screen.findByTestId('evidence-panel')).toBeTruthy();
  releaseInvoice();
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.queryByText('Invoice 19545')).toBeNull();
  expect(screen.getByTestId('evidence-panel')).toBeTruthy();
});

test('a new search while uploads run asks first, and staying keeps the uploads', async () => {
  lotState = ASSIGNED;
  login(TECH);
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  renderHome();
  searchFor('L00012');
  fireEvent.click(await screen.findByRole('button', { name: 'start upload' }));
  const before = findCalls().length;
  searchFor('19545');
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Uploads are still running/));
  expect(findCalls()).toHaveLength(before);
  expect(screen.getByTestId('evidence-panel')).toBeTruthy();
  confirm.mockRestore();
});