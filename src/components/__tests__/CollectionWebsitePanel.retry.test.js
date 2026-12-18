import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import CollectionWebsitePanel from '../CollectionWebsitePanel';

// P60 (owner, 18 Dec 2026: "I can't seem to see the retry button for the items that are on
// waiting"). Waiting / failed lines count as sent, so they can't be ticked, and the only retry was
// the main button — which says "Send all remaining" while any other line is still unsent (Eltham
// #124: 13 waiting + 13 unsent). Now: a "Retry waiting" button whenever something can be retried,
// and a Retry link on each waiting / failed line. Retrying never queues unsent lines.

const base = { found: true, ready: true, enabled: true, available: true, dryRun: false, status: 'Completed', notOnWebsite: 2, dryRunLines: { rows: 0, units: 0 } };
const ITEMS = [
  { collection_items_id: 1, sku: 'TEC-BN002', name: 'Bench', quantity: 3, applied: 3, remaining: 0, state: 'ok', rowStatus: 'pending', canRetry: true, note: 'Waiting to send — press Apply again or wait for the daily retry', tone: 'muted', sentBy: [] },
  { collection_items_id: 2, sku: 'TEC-PS01', name: 'Chest Press', quantity: 1, applied: 0, remaining: 1, state: 'ok', rowStatus: null, canRetry: false, note: null, tone: 'muted', sentBy: [] },
  { collection_items_id: 3, sku: '2812', name: 'Chin Dip', quantity: 1, applied: 1, remaining: 0, state: 'ok', rowStatus: 'needs_human', canRetry: false, note: "Needs you: The website didn't confirm the change", tone: 'warn', sentBy: [] },
  { collection_items_id: 4, sku: '9831', name: 'Leg Ext', quantity: 1, applied: 1, remaining: 0, state: 'ok', rowStatus: 'failed', canRetry: true, note: 'Failed: website error', tone: 'warn', sentBy: [] },
];

function mockApi(data, post = { ok: true, queued: 0, summary: { sent: 2 } }) {
  const calls = [];
  global.fetch = jest.fn(async (url, init) => {
    calls.push({ url: String(url), init });
    if (init?.method === 'POST') return { ok: true, status: 200, json: async () => post };
    return { ok: true, status: 200, json: async () => data };
  });
  return calls;
}
const posts = (calls) => calls.filter((c) => c.init?.method === 'POST');
async function openPanel() {
  fireEvent.click(await screen.findByRole('button', { name: /apply stock to website/i }));
}

afterEach(() => { jest.restoreAllMocks(); });

test('waiting lines + unsent lines → a Retry waiting button appears next to Send all remaining', async () => {
  mockApi({ ...base, items: ITEMS, retryable: 2 });
  render(<CollectionWebsitePanel collectionId="124" />);
  await openPanel();
  expect(screen.getByRole('button', { name: /send all remaining/i })).toBeEnabled();
  expect(screen.getByRole('button', { name: /retry waiting \(2\)/i })).toBeEnabled();
});

test('Retry waiting sends retry-only (never queues the unsent lines)', async () => {
  const calls = mockApi({ ...base, items: ITEMS, retryable: 2 });
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  render(<CollectionWebsitePanel collectionId="124" />);
  await openPanel();
  fireEvent.click(screen.getByRole('button', { name: /retry waiting/i }));
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/retry/i));
  await waitFor(() => expect(posts(calls)).toHaveLength(1));
  expect(posts(calls)[0].url).toContain('resource=website-apply&id=124');
  expect(JSON.parse(posts(calls)[0].init.body)).toEqual({ retry: true });
});

test('each waiting / failed line has its own Retry; needs-you and unsent lines do not', async () => {
  const calls = mockApi({ ...base, items: ITEMS, retryable: 2 });
  jest.spyOn(window, 'confirm').mockReturnValue(true);
  render(<CollectionWebsitePanel collectionId="124" />);
  await openPanel();
  const row = (sku) => screen.getByText(sku).closest('tr');
  expect(within(row('TEC-BN002')).getByRole('button', { name: /retry/i })).toBeInTheDocument();
  expect(within(row('9831')).getByRole('button', { name: /retry/i })).toBeInTheDocument();
  expect(within(row('TEC-PS01')).queryByRole('button', { name: /retry/i })).toBeNull();
  expect(within(row('2812')).queryByRole('button', { name: /retry/i })).toBeNull();
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(within(row('TEC-BN002')).getByRole('button', { name: /retry/i }));
  // review m1: says plainly it retries the whole collection, not just this line
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/all 2 waiting or failed website updates on this collection, not just this line/i));
  await waitFor(() => expect(posts(calls)).toHaveLength(1));
  expect(JSON.parse(posts(calls)[0].init.body)).toEqual({ retry: true });
});

test('nothing to retry → no Retry button anywhere; the main button keeps its normal label', async () => {
  mockApi({ ...base, items: [ITEMS[1]], retryable: 0 });
  render(<CollectionWebsitePanel collectionId="124" />);
  await openPanel();
  expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  expect(screen.getByRole('button', { name: /send all remaining/i })).toBeEnabled();
});

test('only waiting lines left → Send all remaining is disabled, Retry waiting is the way', async () => {
  mockApi({ ...base, items: [ITEMS[0]], retryable: 1 });
  render(<CollectionWebsitePanel collectionId="124" />);
  await openPanel();
  expect(screen.getByRole('button', { name: /send all remaining/i })).toBeDisabled();
  expect(screen.getByRole('button', { name: /retry waiting \(1\)/i })).toBeEnabled();
});
