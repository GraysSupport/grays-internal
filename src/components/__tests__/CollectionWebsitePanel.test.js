import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CollectionWebsitePanel from '../CollectionWebsitePanel';

// P22 (owner approved 8 Dec 2026): superadmin-only, one-off "Send dry-run lines live" on a
// collection's Website stock panel. The server decides who may (canSendDryRunLive) and refuses
// while the website is still in dry run; the button follows it.

const base = { found: true, ready: true, enabled: true, available: true, dryRun: false, status: 'Completed', items: [], notOnWebsite: 0, retryable: 0 };

function mockApi(data, post = { ok: true, lines: 2, units: 3, summary: { sent: 2 } }) {
  const calls = [];
  global.fetch = jest.fn(async (url, init) => {
    calls.push({ url: String(url), init });
    if (init?.method === 'POST') return { ok: true, status: 200, json: async () => post };
    return { ok: true, status: 200, json: async () => data };
  });
  return calls;
}

afterEach(() => { jest.restoreAllMocks(); });

test('superadmin with dry-run lines after go-live → the button sends once confirmed', async () => {
  const calls = mockApi({ ...base, canSendDryRunLive: true, dryRunLines: { rows: 2, units: 3 } });
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  render(<CollectionWebsitePanel collectionId="30" />);
  const btn = await screen.findByRole('button', { name: /send dry-run lines live/i });
  expect(screen.getByText(/2 lines \(3 units\) recorded during the dry run/i)).toBeInTheDocument();
  expect(btn).toBeEnabled();
  fireEvent.click(btn);
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/by hand[\s\S]*twice/i));
  await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
  const post = calls.find((c) => c.init?.method === 'POST');
  expect(post.url).toContain('resource=website-dryrun-live&id=30');
  expect(JSON.parse(post.init.body)).toEqual({ confirm: true });
});

test('cancelling the confirm sends nothing', async () => {
  const calls = mockApi({ ...base, canSendDryRunLive: true, dryRunLines: { rows: 1, units: 1 } });
  jest.spyOn(window, 'confirm').mockReturnValue(false);
  render(<CollectionWebsitePanel collectionId="30" />);
  fireEvent.click(await screen.findByRole('button', { name: /send dry-run lines live/i }));
  expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
});

test('still in dry run → shown but disabled, with the reason', async () => {
  mockApi({ ...base, dryRun: true, canSendDryRunLive: true, dryRunLines: { rows: 2, units: 3 } });
  render(<CollectionWebsitePanel collectionId="30" />);
  const btn = await screen.findByRole('button', { name: /send dry-run lines live/i });
  expect(btn).toBeDisabled();
  expect(btn).toHaveAttribute('title', expect.stringMatching(/dry run is switched off/i));
});

test('not a superadmin (e.g. the marketing lead) → no button', async () => {
  mockApi({ ...base, canSendDryRunLive: false, dryRunLines: { rows: 2, units: 3 } });
  render(<CollectionWebsitePanel collectionId="30" />);
  await screen.findByRole('button', { name: /apply stock to website/i });
  expect(screen.queryByRole('button', { name: /send dry-run lines live/i })).not.toBeInTheDocument();
});

test('no dry-run lines → no button', async () => {
  mockApi({ ...base, canSendDryRunLive: true, dryRunLines: { rows: 0, units: 0 } });
  render(<CollectionWebsitePanel collectionId="30" />);
  await screen.findByRole('button', { name: /apply stock to website/i });
  expect(screen.queryByRole('button', { name: /send dry-run lines live/i })).not.toBeInTheDocument();
});

test('review #7: a refused send shows the server error and lists the SKUs in the confirm', async () => {
  const toast = require('react-hot-toast').default;
  const err = jest.spyOn(toast, 'error');
  const calls = [];
  global.fetch = jest.fn(async (url, init) => {
    calls.push({ url: String(url), init });
    if (init?.method === 'POST') return { ok: false, status: 409, json: async () => ({ error: 'The website is still in dry run — this is for after go-live' }) };
    return { ok: true, status: 200, json: async () => ({ ...base, canSendDryRunLive: true, dryRunLines: { rows: 1, units: 2, skus: ['LFT-BN1'] } }) };
  });
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  render(<CollectionWebsitePanel collectionId="30" />);
  fireEvent.click(await screen.findByRole('button', { name: /send dry-run lines live/i }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('SKUs: LFT-BN1'));
  await waitFor(() => expect(err).toHaveBeenCalledWith(expect.stringMatching(/still in dry run/i), expect.anything()));
});
