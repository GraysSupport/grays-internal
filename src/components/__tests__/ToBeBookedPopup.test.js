import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ToBeBookedPopup from '../ToBeBookedPopup';
import { getRoles } from '../../utils/auth';
import { popupSignature, formatPlace, canShowToBeBookedPopup } from '../../utils/toBeBookedPopup';

// P43 (owner, 11 Dec 2026): completing a workorder puts its delivery in a one-time
// "Recently completed — to be booked" popup for superadmin + logistics; opening a row clears it
// for that user only.

jest.mock('../../utils/auth', () => {
  const actual = jest.requireActual('../../utils/auth');
  return { ...actual, getRoles: jest.fn(() => ['logistics']) };
});

const rows = [
  { delivery_id: 7, workorder_id: 70, invoice_id: 'INV-70', customer_name: 'Alex Smith', delivery_suburb: 'Bathurst', delivery_state: 'NSW', delivery_type: 'Delivery', completed_at: '2026-12-14T01:00:00Z', items: [{ product_name: 'Life Fitness Treadmill', quantity: 1 }, { product_name: 'Bench', quantity: 2 }] },
  { delivery_id: 8, workorder_id: 80, invoice_id: 'INV-80', customer_name: 'Jo Lee', delivery_suburb: null, delivery_state: 'VIC', delivery_type: 'Customer Collect', completed_at: '2026-12-14T02:00:00Z', items: [] },
];

function mockFetch(list, { ok = true } = {}) {
  global.fetch = jest.fn(async (url, opts) => {
    if (opts?.method === 'POST') return { ok: true, status: 200, json: async () => ({ ok: true, marked: 1 }) };
    return { ok, status: ok ? 200 : 403, json: async () => ({ available: true, rows: list }) };
  });
}

beforeEach(() => { sessionStorage.clear(); getRoles.mockReturnValue(['logistics']); });

test('pops up with each completed workorder waiting to be booked', async () => {
  mockFetch(rows);
  render(<ToBeBookedPopup onOpen={() => {}} />);
  expect(await screen.findByRole('dialog', { name: /recently completed — to be booked/i })).toBeInTheDocument();
  expect(screen.getByText('INV-70')).toBeInTheDocument();
  expect(screen.getByText('Alex Smith')).toBeInTheDocument();
  expect(screen.getByText('Bathurst, NSW')).toBeInTheDocument();
  expect(screen.getByText(/1 × Life Fitness Treadmill, 2 × Bench/)).toBeInTheDocument();
  expect(screen.getByText('(Customer Collect)')).toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('resource=to-be-booked-popup'), expect.anything());
});

test('nothing to show → no popup', async () => {
  mockFetch([]);
  render(<ToBeBookedPopup onOpen={() => {}} />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('server refuses → no popup, no error', async () => {
  mockFetch(rows, { ok: false });
  render(<ToBeBookedPopup onOpen={() => {}} />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('sales / workshop logins never even ask the server', async () => {
  for (const roles of [['sales'], ['workshop'], ['staff'], ['admin']]) {
    getRoles.mockReturnValue(roles);
    mockFetch(rows);
    const { unmount } = render(<ToBeBookedPopup onOpen={() => {}} />);
    await new Promise((r) => setTimeout(r, 0));
    expect(global.fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    unmount();
  }
});

test('superadmin sees it too', () => {
  expect(canShowToBeBookedPopup(['superadmin'])).toBe(true);
  expect(canShowToBeBookedPopup(['Logistics'])).toBe(true);
  expect(canShowToBeBookedPopup(['sales'])).toBe(false);
});

test('Open marks that delivery seen and opens its workorder', async () => {
  mockFetch(rows);
  const onOpen = jest.fn();
  render(<ToBeBookedPopup onOpen={onOpen} />);
  await screen.findByText('INV-70');
  fireEvent.click(screen.getByRole('button', { name: /open INV-70/i }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ delivery_id: 7, workorder_id: 70 }));
  const post = global.fetch.mock.calls.find(([, o]) => o?.method === 'POST');
  expect(post[0]).toContain('resource=to-be-booked-popup');
  expect(JSON.parse(post[1].body)).toEqual({ delivery_id: 7 });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('Close hides it for the session until something new arrives', async () => {
  mockFetch(rows);
  const { unmount } = render(<ToBeBookedPopup onOpen={() => {}} />);
  await screen.findByText('INV-70');
  fireEvent.click(screen.getByRole('button', { name: /^close$/i }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  unmount();

  // Same list on the next page → stays closed.
  const again = render(<ToBeBookedPopup onOpen={() => {}} />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  again.unmount();

  // A newly completed workorder → pops up again.
  mockFetch([...rows, { ...rows[0], delivery_id: 9, invoice_id: 'INV-90' }]);
  render(<ToBeBookedPopup onOpen={() => {}} />);
  expect(await screen.findByText('INV-90')).toBeInTheDocument();
});

test('Close: a delivery LEAVING the list does not re-open it', async () => {
  mockFetch(rows);
  const { unmount } = render(<ToBeBookedPopup onOpen={() => {}} />);
  await screen.findByText('INV-70');
  fireEvent.click(screen.getByRole('button', { name: /^close$/i }));
  unmount();
  mockFetch([rows[1]]); // INV-70 was opened / booked elsewhere
  render(<ToBeBookedPopup onOpen={() => {}} />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('suppressed (booking-text panel open) → waits', async () => {
  mockFetch(rows);
  render(<ToBeBookedPopup onOpen={() => {}} suppressed />);
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('helpers', () => {
  expect(popupSignature([{ delivery_id: 9 }, { delivery_id: 2 }])).toBe('2,9');
  expect(formatPlace({ delivery_suburb: null, delivery_state: 'VIC' })).toBe('VIC');
  expect(formatPlace({})).toBe('—');
});
