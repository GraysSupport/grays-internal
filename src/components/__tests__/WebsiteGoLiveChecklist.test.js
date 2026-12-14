import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import WebsiteGoLiveChecklist from '../WebsiteGoLiveChecklist';

// P27 (owner approved 8 Dec 2026): read-only go-live checklist on the superadmin Website drift tab.

const items = [
  { key: 'migrations', label: 'Database updates 0014–0018 applied', state: 'ok', detail: 'All applied' },
  { key: 'cron', label: 'Scheduled jobs secret set (daily retries + Monday report)', state: 'warn', detail: 'CRON_SECRET is not set in this environment' },
  { key: 'drift_report', label: 'Latest Monday drift report read every product', state: 'unknown', detail: "Couldn't check this from the database" },
  { key: 'dry_run', label: 'Dry run', state: 'info', detail: 'Dry run is on — nothing is written to the website' },
];

function mock(body, ok = true) {
  const calls = [];
  global.fetch = jest.fn(async (url, init) => { calls.push({ url: String(url), init }); return { ok, status: ok ? 200 : 403, json: async () => body }; });
  return calls;
}

test('lists every item with its state and the summary', async () => {
  mock({ items, ready: false, live: false });
  render(<WebsiteGoLiveChecklist />);
  expect(await screen.findByText(/website sync go-live checklist/i)).toBeInTheDocument();
  expect(screen.getByText(/not ready to go live yet/i)).toBeInTheDocument();
  expect(screen.getByText('Database updates 0014–0018 applied')).toBeInTheDocument();
  expect(screen.getByText(/CRON_SECRET is not set/)).toBeInTheDocument();
  expect(screen.getByText('Needs attention:')).toBeInTheDocument();
  expect(screen.getByText("Couldn't check:")).toBeInTheDocument();
});

test('read-only: only GETs the checklist, and "Check again" re-reads it', async () => {
  const calls = mock({ items, ready: true, live: false });
  render(<WebsiteGoLiveChecklist />);
  await screen.findByText(/ready to switch dry run off/i);
  fireEvent.click(screen.getByRole('button', { name: /check again/i }));
  await waitFor(() => expect(calls.length).toBe(2));
  expect(calls.every((c) => c.url === '/api/website-stock?resource=golive' && (!c.init || !c.init.method || c.init.method === 'GET'))).toBe(true);
});

test('not a superadmin (server refuses) → nothing shown', async () => {
  const calls = mock({ error: 'The drift report is for superadmins' }, false);
  const { container } = render(<WebsiteGoLiveChecklist />);
  await waitFor(() => expect(calls.length).toBe(1));
  expect(container).toBeEmptyDOMElement();
});

test('review m3: a server error is said, not hidden', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }));
  render(<WebsiteGoLiveChecklist />);
  expect(await screen.findByText(/couldn't load the website go-live checklist/i)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
});

test('review I3: the footer names the environment the env checks read', async () => {
  mock({ items, ready: true, live: true, environment: 'Production' });
  render(<WebsiteGoLiveChecklist />);
  expect(await screen.findByText(/checks are for Production only/i)).toBeInTheDocument();
});
