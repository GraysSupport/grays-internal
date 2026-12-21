import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import TextingPage, { lastSeenLabel, STATUS_LABELS } from '../texting';

// S1/S2 texting pilot (owner, 11 Dec 2026) — superadmin only, two-way texts via the office phone.

function login(roles, id = 'GS') {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: 'Nick', access: roles[0], roles }));
}

const STATUS = { mock: false, signingKeySet: true, allowedNumbers: ['•••• •678'], gateway: { last_seen_at: new Date().toISOString() } };
const CONVOS = [{ id: 1, phone: '+61412345678', unread_count: 2, last_body: 'Hello Grays', last_direction: 'in' }];
const THREAD = {
  conversation: { id: 1, phone: '+61412345678', opted_out_at: null },
  messages: [
    { id: 1, direction: 'in', body: 'Hello Grays', status: 'received', created_at: '2026-12-11T00:00:00Z' },
    { id: 2, direction: 'out', body: 'Hi there', status: 'delivered', created_at: '2026-12-11T00:01:00Z' },
  ],
};

function installFetch(over = {}) {
  const mock = jest.fn(async (url, init = {}) => {
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.includes('resource=status')) return over.status ? reply(...over.status) : reply(200, STATUS);
    if (url.includes('resource=conversations')) return reply(200, { conversations: CONVOS });
    if (url.includes('resource=messages')) return reply(200, THREAD);
    if (url.includes('resource=send')) return over.send ? reply(...over.send) : reply(200, { conversation_id: 1, message: { id: 3, direction: 'out', body: JSON.parse(init.body).text, status: 'pending' } });
    return reply(404, {});
  });
  global.fetch = mock;
  return mock;
}

const renderPage = () => render(<MemoryRouter><TextingPage /></MemoryRouter>);

afterEach(() => { localStorage.clear(); jest.restoreAllMocks(); });

test('lastSeenLabel', () => {
  const now = Date.parse('2026-12-11T00:10:00Z');
  expect(lastSeenLabel(null, now)).toBe('Office phone not heard from yet');
  expect(lastSeenLabel('2026-12-11T00:09:40Z', now)).toBe('Office phone online (just now)');
  expect(lastSeenLabel('2026-12-11T00:05:00Z', now)).toBe('Office phone last seen 5 min ago');
  expect(STATUS_LABELS.delivered).toBe('Delivered');
});

test('non-superadmin sees nothing and calls no API', () => {
  login(['staff'], 'AB');
  const f = installFetch();
  renderPage();
  expect(screen.getByText('Superadmin only.')).toBeInTheDocument();
  expect(f).not.toHaveBeenCalled();
});

test('pilot switched off shows a plain message', async () => {
  login(['superadmin']);
  installFetch({ status: [404, { code: 'SMS_PILOT_DISABLED' }] });
  renderPage();
  expect(await screen.findByText('The texting pilot is turned off on this site.')).toBeInTheDocument();
});

test('open a conversation and reply', async () => {
  login(['superadmin']);
  const f = installFetch();
  renderPage();
  await userEvent.click(await screen.findByRole('button', { name: /\+61412345678/ }));
  expect(await screen.findByText('Hi there')).toBeInTheDocument();
  expect(screen.getByText(/Delivered/)).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText('Message'), 'On its way');
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => {
    const call = f.mock.calls.find(([u]) => u.includes('resource=send'));
    expect(call).toBeTruthy();
    expect(JSON.parse(call[1].body)).toEqual({ conversation_id: 1, text: 'On its way' });
  });
});

test('a refused send shows the server reason', async () => {
  login(['superadmin']);
  installFetch({ send: [403, { error: 'During the pilot you can only text the numbers on the pilot list' }] });
  renderPage();
  await userEvent.click(await screen.findByRole('button', { name: 'New text' }));
  await userEvent.type(screen.getByPlaceholderText('Mobile number on the pilot list'), '0400000000');
  await userEvent.type(screen.getByLabelText('Message'), 'hi');
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('only text the numbers on the pilot list');
});

test('Enter sends once, even when pressed twice while sending', async () => {
  login(['superadmin']);
  let release;
  const gate = new Promise((r) => { release = r; });
  const f = installFetch();
  const base = f.getMockImplementation();
  f.mockImplementation(async (url, init) => {
    if (url.includes('resource=send')) await gate;
    return base(url, init);
  });
  renderPage();
  await userEvent.click(await screen.findByRole('button', { name: /\+61412345678/ }));
  await screen.findByText('Hi there');
  const box = screen.getByLabelText('Message');
  await userEvent.type(box, 'Once only');
  await userEvent.type(box, '{Enter}');
  await userEvent.type(box, '{Enter}');
  release();
  await waitFor(() => expect(f.mock.calls.filter(([u]) => u.includes('resource=send'))).toHaveLength(1));
});

// Owner, 21 Dec 2026: new texts must not make the page taller — the thread scrolls inside its own panel.
test('the thread scrolls inside its own panel; the page itself is never scrolled', async () => {
  login(['superadmin']);
  installFetch();
  const intoView = jest.fn();
  Element.prototype.scrollIntoView = intoView;
  const winScroll = jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const height = jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
  try {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /\+61412345678/ }));
    await screen.findByText('Hi there');
    const log = screen.getByRole('log', { name: 'Texts' });
    // Fixed-height pane with its own scroll bar (min-h-0 lets a flex child shrink and scroll).
    expect(log).toHaveClass('overflow-y-auto', 'min-h-0', 'flex-1');
    const pane = screen.getByRole('region', { name: 'Messages' });
    expect(pane).toHaveClass('min-h-0');
    expect(pane.className).toMatch(/\bh-\[/); // a definite height on small screens too
    // Opening a conversation jumps to the newest text inside the pane, not the page.
    await waitFor(() => expect(log.scrollTop).toBe(900));
    expect(intoView).not.toHaveBeenCalled();
    expect(winScroll).not.toHaveBeenCalled();
  } finally {
    height.mockRestore();
    winScroll.mockRestore();
    delete Element.prototype.scrollIntoView;
  }
});

test('the page is one screen tall on desktop: the conversation grid fills it instead of growing', () => {
  login(['superadmin']);
  installFetch();
  renderPage();
  const grid = screen.getByRole('region', { name: 'Messages' }).parentElement;
  // An explicit min-height (not the flex default 'auto' = content height) is what stops it growing.
  expect(grid).toHaveClass('md:flex-1', 'md:min-h-[22rem]', 'md:grid-rows-[minmax(0,1fr)]');
  expect(screen.getByRole('complementary', { name: 'Conversations' })).toHaveClass('overflow-y-auto');
});
