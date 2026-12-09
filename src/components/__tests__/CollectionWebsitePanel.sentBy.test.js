import { render, screen, fireEvent } from '@testing-library/react';
import CollectionWebsitePanel from '../CollectionWebsitePanel';

// P21 (owner approved 8 Dec 2026): each line of the collection's Website stock panel shows who
// sent it to the website and when ("Sent 2 by GS, 20 Nov"). Read-only display of stored data.

const data = {
  found: true, ready: true, enabled: true, available: true, dryRun: false, status: 'Completed', notOnWebsite: 0, retryable: 0,
  items: [
    { collection_items_id: 1, sku: 'TEC-TR600', name: 'Run 600', quantity: 3, applied: 3, remaining: 0, state: 'ok', note: 'On the website: 0 → 3', tone: 'ok',
      sentBy: [{ qty: 2, by: 'GS', at: '2026-11-20T03:10:00Z', status: 'sent' }, { qty: 1, by: 'GM', at: '2026-11-22T05:00:00Z', status: 'dry_run' }] },
    { collection_items_id: 2, sku: 'LFT-BN1', name: 'Bench', quantity: 1, applied: 0, remaining: 1, state: 'ok', note: null, tone: 'muted', sentBy: [] },
    { collection_items_id: 4, sku: 'MSK-FA3452', name: 'Rack', quantity: 1, applied: 0, remaining: 0, state: 'skip', note: 'Not synced', tone: 'muted', sentBy: [] },
  ],
};

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => data }));
});

test('each sent line says who sent it and when', async () => {
  render(<CollectionWebsitePanel collectionId="30" />);
  fireEvent.click(await screen.findByRole('button', { name: /apply stock to website/i }));
  // The year appears only when it isn't the current year, so allow it.
  expect(screen.getByText(/^Sent 2 by GS, 20 Nov( 2026)? · 1 by GM, 22 Nov( 2026)? \(dry run\)$/)).toBeInTheDocument();
});

test('a line with nothing sent shows no "Sent …" note', async () => {
  render(<CollectionWebsitePanel collectionId="30" />);
  fireEvent.click(await screen.findByRole('button', { name: /apply stock to website/i }));
  expect(screen.getAllByText(/^Sent /)).toHaveLength(1);
});
