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
