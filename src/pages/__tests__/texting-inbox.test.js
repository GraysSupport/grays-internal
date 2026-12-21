import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import TextingPage, { activityLine, mergeTimeline } from '../texting';

// S3 (owner, interactive 21 Dec 2026): work a texting conversation as a team — Open / Mine / Closed
// tabs, assign, close / reopen, link to a customer, and who-did-what lines in the thread.

function login(roles, id = 'GS') {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: 'Nick', access: roles[0], roles }));
}

const STATUS = { mock: false, signingKeySet: true, allowedNumbers: ['•••• •678'], gateway: { last_seen_at: new Date().toISOString() } };
const CONVO = { id: 1, phone: '+61412345678', status: 'open', assigned_to: null, assigned_name: null, customer_id: null, customer_name: null, opted_out_at: null };
const LIST = { view: 'open', inboxReady: true, counts: { open: 3, mine: 1, closed: 2 }, conversations: [{ ...CONVO, unread_count: 0, last_body: 'Hello Grays', last_direction: 'in' }] };

function installFetch({ inboxReady = true, convo = CONVO, events = [] } = {}) {
  const state = { convo: { ...convo }, events: [...events] };
  const mock = jest.fn(async (url, init = {}) => {
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    const body = init.body ? JSON.parse(init.body) : {};
    if (url.includes('resource=status')) return reply(200, STATUS);
    if (url.includes('resource=conversations')) {
      return inboxReady ? reply(200, { ...LIST, conversations: [{ ...LIST.conversations[0], ...state.convo }] })
        : reply(200, { inboxReady: false, counts: null, view: 'all', conversations: [{ id: 1, phone: '+61412345678', unread_count: 0 }] });
    }
    if (url.includes('resource=messages')) {
      return reply(200, {
        conversation: inboxReady ? state.convo : { id: 1, phone: '+61412345678' },
        inboxReady,
        events: state.events,
        messages: [{ id: 1, direction: 'in', body: 'Hello Grays', status: 'received', created_at: '2026-12-21T00:00:00Z' }],
      });
    }
    if (url.includes('resource=staff')) return reply(200, { staff: [{ id: 'GS', name: 'Nick' }, { id: 'GA', name: 'Vincent' }] });
    if (url.includes('resource=customer-search')) {
      return url.includes('q=') ? reply(200, { by: 'search', matches: [{ id: 8, name: 'Sam Lee', phone: '03 9000 0000' }] })
        : reply(200, { by: 'phone', matches: [{ id: 7, name: 'Jo Bloggs', phone: '0412 345 678' }] });
    }
    if (url.includes('resource=assign')) { state.convo = { ...state.convo, assigned_to: body.user_id, assigned_name: body.user_id === 'GA' ? 'Vincent' : null }; return reply(200, { conversation: state.convo }); }
    if (url.includes('resource=close')) { state.convo = { ...state.convo, status: 'closed' }; state.events.push({ id: 9, kind: 'closed', by_name: 'Nick', created_at: '2026-12-21T00:05:00Z' }); return reply(200, { conversation: state.convo }); }
    if (url.includes('resource=reopen')) { state.convo = { ...state.convo, status: 'open' }; return reply(200, { conversation: state.convo }); }
    if (url.includes('resource=link-customer')) { state.convo = { ...state.convo, customer_id: body.customer_id, customer_name: body.customer_id ? 'Jo Bloggs' : null }; return reply(200, { conversation: state.convo }); }
    return reply(404, {});
  });
  global.fetch = mock;
  return mock;
}

const renderPage = () => render(<MemoryRouter><TextingPage /></MemoryRouter>);
const posted = (f, resource) => f.mock.calls.filter(([u, i]) => u.includes(`resource=${resource}`) && i?.method === 'POST').map(([, i]) => JSON.parse(i.body));

async function openConversation() {
  await userEvent.click(await screen.findByRole('button', { name: /\+61412345678/ }));
  return screen.findByRole('region', { name: 'Conversation' });
}

afterEach(() => { localStorage.clear(); jest.restoreAllMocks(); });

test('activityLine + mergeTimeline', () => {
  expect(activityLine({ kind: 'assigned', detail: 'Vincent', by_name: 'Nick' })).toBe('Nick assigned this to Vincent');
  expect(activityLine({ kind: 'reopened', by_name: null, detail: 'customer replied' })).toBe('Reopened: customer replied');
  expect(activityLine({ kind: 'customer_unlinked', detail: 'Jo', by_name: 'Nick' })).toBe('Nick unlinked customer Jo');
  const t = mergeTimeline(
    [{ id: 1, created_at: '2026-12-21T00:00:00Z' }, { id: 2, created_at: '2026-12-21T00:10:00Z' }],
    [{ id: 5, kind: 'closed', created_at: '2026-12-21T00:05:00Z' }],
  );
  expect(t.map((x) => `${x.type}${x.item.id}`)).toEqual(['message1', 'event5', 'message2']);
});

test('Open / Mine / Closed tabs with counts; switching asks for that view', async () => {
  login(['superadmin']);
  const f = installFetch();
  renderPage();
  const open = await screen.findByRole('button', { name: 'Open (3)' });
  expect(open).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: 'Mine (1)' })).toHaveAttribute('aria-pressed', 'false');
  await userEvent.click(screen.getByRole('button', { name: 'Closed (2)' }));
  await waitFor(() => expect(f.mock.calls.some(([u]) => u.includes('resource=conversations&view=closed'))).toBe(true));
  expect(screen.getByRole('button', { name: 'Closed (2)' })).toHaveAttribute('aria-pressed', 'true');
});

test('assign the conversation to someone', async () => {
  login(['superadmin']);
  const f = installFetch();
  renderPage();
  const header = await openConversation();
  const select = await within(header).findByLabelText('Assigned to');
  await waitFor(() => expect(within(select).getByRole('option', { name: 'Vincent' })).toBeInTheDocument());
  await userEvent.selectOptions(select, 'GA');
  await waitFor(() => expect(posted(f, 'assign')).toEqual([{ conversation_id: 1, user_id: 'GA' }]));
  await waitFor(() => expect(select).toHaveValue('GA'));
  await userEvent.selectOptions(select, '');
  await waitFor(() => expect(posted(f, 'assign').at(-1)).toEqual({ conversation_id: 1, user_id: null }));
});

test('close shows the activity line and swaps to Reopen', async () => {
  login(['superadmin']);
  const f = installFetch();
  renderPage();
  const header = await openConversation();
  await userEvent.click(within(header).getByRole('button', { name: 'Close conversation' }));
  await waitFor(() => expect(posted(f, 'close')).toEqual([{ conversation_id: 1 }]));
  expect(await screen.findByText(/Nick closed this/)).toBeInTheDocument();
  await userEvent.click(await within(header).findByRole('button', { name: 'Reopen' }));
  await waitFor(() => expect(posted(f, 'reopen')).toEqual([{ conversation_id: 1 }]));
});

test('link a customer from the phone matches, then search, then unlink', async () => {
  login(['superadmin']);
  const f = installFetch();
  renderPage();
  const header = await openConversation();
  await userEvent.click(within(header).getByRole('button', { name: 'Link customer' }));
  const panel = await screen.findByRole('group', { name: 'Link a customer' });
  expect(within(panel).getByText(/same phone number/i)).toBeInTheDocument();
  await userEvent.click(await within(panel).findByRole('button', { name: /Link Jo Bloggs/ }));
  await waitFor(() => expect(posted(f, 'link-customer')).toEqual([{ conversation_id: 1, customer_id: 7 }]));
  const link = await within(header).findByRole('link', { name: 'Jo Bloggs' });
  expect(link).toHaveAttribute('href', '/customers/7');
  await userEvent.click(within(header).getByRole('button', { name: 'Unlink' }));
  await waitFor(() => expect(posted(f, 'link-customer').at(-1)).toEqual({ conversation_id: 1, customer_id: null }));
});

test('customer search box queries by name', async () => {
  login(['superadmin']);
  const f = installFetch();
  renderPage();
  const header = await openConversation();
  await userEvent.click(within(header).getByRole('button', { name: 'Link customer' }));
  const panel = await screen.findByRole('group', { name: 'Link a customer' });
  await userEvent.type(within(panel).getByLabelText('Search customers'), 'sam');
  expect(await within(panel).findByRole('button', { name: /Link Sam Lee/ })).toBeInTheDocument();
  expect(f.mock.calls.some(([u]) => u.includes('resource=customer-search&conversation=1&q=sam'))).toBe(true);
});

test('a linked customer shows on the list item', async () => {
  login(['superadmin']);
  installFetch({ convo: { ...CONVO, customer_id: 7, customer_name: 'Jo Bloggs', assigned_to: 'GA', assigned_name: 'Vincent' } });
  renderPage();
  const item = await screen.findByRole('button', { name: /Jo Bloggs/ });
  expect(item).toHaveTextContent('+61412345678');
  expect(item).toHaveTextContent('Vincent');
});

test('before migration 0028: pilot layout, no tabs or team controls', async () => {
  login(['superadmin']);
  installFetch({ inboxReady: false });
  renderPage();
  const header = await openConversation();
  await screen.findByText('Hello Grays');
  expect(screen.queryByRole('button', { name: /^Open \(/ })).not.toBeInTheDocument();
  expect(within(header).queryByLabelText('Assigned to')).not.toBeInTheDocument();
  expect(within(header).queryByRole('button', { name: 'Close conversation' })).not.toBeInTheDocument();
});

test('switching conversation never shows the previous one\'s customer matches (review: wrong-customer link)', async () => {
  login(['superadmin']);
  let releaseB;
  const gateB = new Promise((r) => { releaseB = r; });
  const two = [{ ...CONVO, unread_count: 0, last_body: 'A' }, { ...CONVO, id: 2, phone: '+61400000002', unread_count: 0, last_body: 'B' }];
  global.fetch = jest.fn(async (url) => {
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (url.includes('resource=status')) return reply(200, STATUS);
    if (url.includes('resource=conversations')) return reply(200, { ...LIST, conversations: two });
    if (url.includes('resource=staff')) return reply(200, { staff: [] });
    if (url.includes('resource=messages')) {
      const id = Number(new URL(url, 'http://x').searchParams.get('conversation'));
      return reply(200, { inboxReady: true, events: [], messages: [], conversation: two.find((c) => c.id === id) });
    }
    if (url.includes('resource=customer-search&conversation=1')) return reply(200, { by: 'phone', matches: [{ id: 7, name: 'Jo Bloggs' }] });
    if (url.includes('resource=customer-search&conversation=2')) { await gateB; return reply(200, { by: 'phone', matches: [{ id: 9, name: 'Bea Two' }] }); }
    return reply(404, {});
  });
  renderPage();
  let header = await openConversation();
  await userEvent.click(within(header).getByRole('button', { name: 'Link customer' }));
  expect(await screen.findByRole('button', { name: 'Link Jo Bloggs' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: /\+61400000002/ }));
  header = await screen.findByRole('region', { name: 'Conversation' });
  await within(header).findByText(/\+61400000002/);
  await userEvent.click(within(header).getByRole('button', { name: 'Link customer' }));
  await screen.findByRole('group', { name: 'Link a customer' });
  expect(screen.queryByRole('button', { name: 'Link Jo Bloggs' })).not.toBeInTheDocument();
  releaseB();
  expect(await screen.findByRole('button', { name: 'Link Bea Two' })).toBeInTheDocument();
});
