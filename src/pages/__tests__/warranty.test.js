import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import toast from 'react-hot-toast';
import WarrantyListPage from '../warranty';
import NewTicketPage from '../warranty/new';
import TicketPage from '../warranty/[id]';
import WarrantyForWorkorder from '../../components/WarrantyForWorkorder';
import { deliveredText, eventText } from '../../utils/warranty';
import { addFiles, uploads } from '../../utils/warrantyUploads';
import { buildNavItems } from '../../utils/nav';

// W1 (owner, 23 Dec 2026) — warranty and service tickets.
jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn(), loading: jest.fn(), dismiss: jest.fn() } }));

function login(roles, id = 'GM') {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: 'Gray', access: roles[0], roles }));
}
const PEOPLE = [{ id: 'GM', name: 'Gray' }, { id: 'KM', name: 'Kim' }];
const ORDER = {
  workorder_id: 41, invoice_id: '1041', status: 'Completed', date_created: '2026-10-01', salesperson: 'BR', customer_name: 'Iron Gym', customer_phone: '0400', customer_email: null, customer_address: '1 Rd',
  deliveries: [{ delivery_date: '2026-10-20', status: 'Delivery Completed' }],
  items: [
    { workorder_items_id: 1, sku: 'TREAD', name: 'Treadmill', condition: 'Reco', quantity: 2, serial_number: null, lots: [{ lot_number: 'L00042', serial_number: 'SN9' }], open_tickets: [{ ticket_id: 3, number: 'WT-0003' }] },
    { workorder_items_id: 2, sku: 'BIKE', name: 'Bike', condition: 'New', quantity: 1, serial_number: null, lots: [], open_tickets: [] },
  ],
};
const TICKET = {
  ticket_id: 7, number: 'WT-0007', title: 'Belt slips', description: 'Slips at speed', status: 'In progress', priority: 'High', coverage: 'Not decided', coverage_reason: null, resolution: null,
  workorder_id: 41, invoice: '1041', contact_name: 'Iron Gym', contact_phone: '0400', contact_email: null, site_address: null, assigned_to: 'GM', assigned_name: 'Gray', created_by: 'KM', created_name: 'Kim', created_at: '2026-12-20T01:00:00Z', sale_date: '2026-10-01', salesperson: 'BR', deliveries: [],
  items: [{ id: 11, sku: 'TREAD', name: 'Treadmill', condition: 'Reco', quantity: 1, serial_number: null, lot_numbers: ['L00042'] }],
  events: [{ id: 1, kind: 'created', user_id: 'KM', user_name: 'Kim', created_at: '2026-12-20T01:00:00Z' }],
};
let calls;
function api(answers = {}) {
  calls = [];
  global.fetch = jest.fn(async (url, opts = {}) => {
    const q = new URL(url, 'http://x').searchParams;
    const resource = q.get('resource');
    const key = `${opts.method || 'GET'} ${resource}`;
    calls.push({ key, q, body: typeof opts.body === 'string' ? JSON.parse(opts.body) : undefined });
    const defaults = { 'GET people': { ready: true, people: PEOPLE }, 'GET order': { ready: true, order: ORDER }, 'GET ticket': { ready: true, ticket: TICKET }, 'GET counts': { ready: true, mine: 1, mine_urgent: 0, unassigned: 2, urgent: 0, open: 3 } };
    const a = answers[key] ?? defaults[key] ?? {};
    const [status, json] = Array.isArray(a) ? a : [200, a];
    return { ok: status < 300, status, json: async () => json };
  });
}
const at = (path) => render(
  <MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/warranty" element={<WarrantyListPage />} /><Route path="/warranty/new" element={<NewTicketPage />} /><Route path="/warranty/:id" element={<TicketPage />} />
  </Routes></MemoryRouter>
);
const last = (key) => calls.filter((c) => c.key === key).pop();
beforeEach(() => { localStorage.clear(); jest.clearAllMocks(); login(['admin']); });

describe('ticket list', () => {
  const row = { ticket_id: 7, number: 'WT-0007', title: 'Belt slips', items_text: '1 × Treadmill', priority: 'Urgent', status: 'New', contact_name: 'Iron Gym', invoice: '1041', assigned_name: null, created_at: '2026-12-20T01:00:00Z' };
  test('opens on my tickets; other lists and search ask the server', async () => {
    api({ 'GET list': { ready: true, tickets: [row] } });
    at('/warranty');
    const tr = (await screen.findByText('Belt slips')).closest('tr');
    expect(tr).toHaveTextContent(/WT-0007.*Urgent.*1 × Treadmill.*Iron Gym.*Invoice 1041.*New.*Nobody yet/);
    expect(last('GET list').q.get('view')).toBe('mine');
    fireEvent.click(screen.getByRole('button', { name: 'Unassigned (2)' }));
    await waitFor(() => expect(last('GET list').q.get('view')).toBe('unassigned'));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search all tickets' }), { target: { value: 'SN9' } });
    await waitFor(() => expect(last('GET list').q.get('q')).toBe('SN9'));
  });
  test('email status is for superadmins', async () => {
    api({ 'GET list': { ready: true, tickets: [] }, 'GET email': { ready: true, off_because: 'MS_ALERT_MAILBOX is not set' } });
    const { unmount } = at('/warranty');
    await screen.findByText('No open tickets are assigned to you.');
    expect(last('GET email')).toBeUndefined();
    unmount();
    login(['superadmin'], 'GS');
    at('/warranty');
    expect(await screen.findByText(/Email alerts to staff: off\. MS_ALERT_MAILBOX is not set\./)).toBeInTheDocument();
  });
  test('workshop logins are blocked and nothing is fetched', () => {
    login(['technician'], 'TE');
    api();
    at('/warranty');
    expect(screen.getByText(/not available to workshop logins/)).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });
});

describe('new ticket', () => {
  test('from a workorder: details pulled in, only ticked items sent, duplicate ticket warned', async () => {
    api({ 'POST ticket': [201, { ticket_id: 7, ticket: { ...TICKET } }] });
    at('/warranty/new?workorder=41');
    fireEvent.click(await screen.findByRole('checkbox', { name: /Treadmill/ }));
    expect(screen.getByText(/Sold 1 Oct 2026 by BR\. Delivered 20 Oct 2026\./)).toBeInTheDocument();
    expect(screen.getByText(/Already on an open ticket/)).toHaveTextContent('WT-0003');
    expect(screen.getByLabelText('Name *')).toHaveValue('Iron Gym');
    expect(screen.getByLabelText('How many')).toHaveValue(1);
    fireEvent.change(screen.getByLabelText('Serial number (if known)'), { target: { value: 'SN9' } });
    fireEvent.change(screen.getByLabelText('Short title *'), { target: { value: 'Belt slips' } });
    fireEvent.change(screen.getByLabelText('Description *'), { target: { value: 'At speed' } });
    fireEvent.change(screen.getByLabelText('Importance'), { target: { value: 'Urgent' } });
    fireEvent.change(await screen.findByLabelText('Assign to'), { target: { value: 'KM' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create ticket' }));
    await waitFor(() => expect(last('POST ticket')).toBeTruthy());
    expect(last('POST ticket').body).toMatchObject({ workorder_id: 41, title: 'Belt slips', description: 'At speed', priority: 'Urgent', assigned_to: 'KM', contact_name: 'Iron Gym', order_items: [{ workorder_items_id: 1, quantity: 1, serial_number: 'SN9' }] });
    expect(last('POST ticket').body.create_key).toBeTruthy();
    expect(last('POST ticket').body.typed_items).toBeUndefined();
    expect(await screen.findByRole('heading', { name: 'Belt slips' })).toBeInTheDocument();
  });
  test('an order that is not in the portal can be typed in; a refusal keeps everything typed', async () => {
    api({ 'POST ticket': [400, { error: 'Describe the issue' }] });
    at('/warranty/new');
    fireEvent.click(await screen.findByRole('button', { name: /isn’t in the portal/ }));
    fireEvent.change(screen.getByLabelText('Equipment *'), { target: { value: 'Old rower' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create ticket' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Describe the issue');
    expect(last('POST ticket').body.typed_items).toEqual([{ name: 'Old rower', quantity: 1, serial_number: '' }]);
    expect(screen.getByLabelText('Equipment *')).toHaveValue('Old rower');
  });
});

describe('ticket page', () => {
  test('importance is saved on purpose, with what it was, and a half-typed outcome survives', async () => {
    let finish;
    api();
    at('/warranty/7');
    fireEvent.change(await screen.findByLabelText('Importance'), { target: { value: 'Urgent' } });
    expect(last('PATCH ticket')).toBeUndefined(); // arrowing through a list never saves by itself
    const plain = global.fetch;
    global.fetch = jest.fn((url, opts) => (opts?.method === 'PATCH' ? new Promise((r) => { finish = () => r({ ok: true, status: 200, json: async () => ({ ticket: { ...TICKET, priority: 'Urgent' } }) }); calls.push({ key: 'PATCH ticket', body: JSON.parse(opts.body) }); }) : plain(url, opts)));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    fireEvent.change(screen.getByLabelText('What was the outcome?'), { target: { value: 'Belt repl' } }); // typed while saving
    finish();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(last('PATCH ticket').body).toEqual({ changes: { priority: 'Urgent' }, expected: { priority: 'High' } });
    expect(screen.getByLabelText('What was the outcome?')).toHaveValue('Belt repl');
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
  });
  test('someone else changed the same field: theirs is shown, mine is kept, and saving again replaces it knowingly', async () => {
    api({ 'PATCH ticket': [409, { error: 'Someone else has just changed this ticket (Description). Check it, then save again', clash: ['description'], ticket: { ...TICKET, description: 'Kim wrote this', resolution: 'Kim’s outcome' } }] });
    at('/warranty/7');
    fireEvent.change(await screen.findByLabelText('What was the outcome?'), { target: { value: 'My outcome' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'My version' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Someone else/), expect.anything()));
    expect(last('PATCH ticket').body).toEqual({ changes: { description: 'My version' }, expected: { description: 'Slips at speed' } });
    expect(screen.getByLabelText(/^Description/)).toHaveValue('My version');
    expect(screen.getByText('Now saved as: Kim wrote this. Saving replaces it.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await waitFor(() => expect(last('PATCH ticket').body.expected).toEqual({ description: 'Kim wrote this' }));
    // The outcome clash was not mentioned, so saving it must still say what I saw, and be refused.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save outcome for now' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save outcome for now' }));
    await waitFor(() => expect(last('PATCH ticket').body).toEqual({ changes: { resolution: 'My outcome' }, expected: { resolution: '' } }));
  });
  test('resolved by someone else meanwhile: their outcome is shown, mine is marked not saved', async () => {
    api({ 'PATCH ticket': [409, { error: 'Someone else', clash: ['resolution'], ticket: { ...TICKET, status: 'Resolved', resolution: 'Kim fixed it', resolved_by: 'KM', resolved_at: '2026-12-22T01:00:00Z' } }] });
    at('/warranty/7');
    fireEvent.change(await screen.findByLabelText('What was the outcome?'), { target: { value: 'My outcome' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save outcome for now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/was not saved:.*My outcome/);
    expect(screen.getByRole('textbox', { name: /What was the outcome/ })).toHaveValue('Kim fixed it');
  });
  test('resolving waits for other unsaved changes', async () => {
    api();
    at('/warranty/7');
    fireEvent.change(await screen.findByLabelText('Assigned to'), { target: { value: 'KM' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark as resolved' }));
    expect(toast.error).toHaveBeenCalledWith('Save or undo your other changes on this ticket first', expect.anything());
    expect(last('PATCH ticket')).toBeUndefined();
  });
  test('resolving sends the decision and outcome together; a refusal says what is missing', async () => {
    api({ 'PATCH ticket': [422, { error: 'Before resolving: make the warranty decision', missing: ['coverage'] }] });
    at('/warranty/7');
    fireEvent.change(await screen.findByLabelText('What was the outcome?'), { target: { value: 'Belt replaced' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark as resolved' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Before resolving: make the warranty decision', expect.anything()));
    fireEvent.change(screen.getByLabelText('Decision'), { target: { value: 'Covered' } });
    fireEvent.change(screen.getByLabelText('Reason *'), { target: { value: 'Belt fault' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark as resolved' }));
    await waitFor(() => expect(last('PATCH ticket').body.changes).toEqual({ status: 'Resolved', resolution: 'Belt replaced', coverage: 'Covered', coverage_reason: 'Belt fault' }));
  });
  test('a call is added to the history; serial numbers save on their own', async () => {
    api({ 'POST note': [201, { ticket: { ...TICKET, events: [{ id: 2, kind: 'call', body: 'Sending photos', user_name: 'Gray', created_at: '2026-12-21T01:00:00Z' }, ...TICKET.events] } }], 'PATCH ticket': { ticket: TICKET } });
    at('/warranty/7');
    fireEvent.change(await screen.findByLabelText('Type'), { target: { value: 'call' } });
    fireEvent.change(screen.getByLabelText('Add to the history'), { target: { value: 'Sending photos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to history' }));
    const history = within(screen.getByRole('region', { name: 'History' }));
    expect(await history.findByText('Sending photos')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Serial number'), { target: { value: 'SN9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save serial numbers' }));
    await waitFor(() => expect(last('PATCH ticket').body).toEqual({ changes: {}, expected: {}, items: [{ id: 11, serial_number: 'SN9', expected: '' }] }));
  });
  test('a resolved ticket is locked until it is reopened with a reason', async () => {
    api({ 'GET ticket': { ready: true, ticket: { ...TICKET, status: 'Resolved', coverage: 'Covered', coverage_reason: 'x', resolution: 'Fixed', resolved_by: 'KM', resolved_at: '2026-12-22T01:00:00Z' } }, 'PATCH ticket': { ticket: TICKET } });
    at('/warranty/7');
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen ticket' }));
    expect(screen.queryByRole('button', { name: 'Edit details' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('What was the outcome?')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Why is it being reopened?'), { target: { value: 'Slipping again' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(last('PATCH ticket').body.changes).toEqual({ status: 'In progress', reopen_reason: 'Slipping again' }));
  });
});

describe('photos, videos and documents', () => {
  const PENDING = 'grays.warrantyFiles.pending';
  const SESSION = { upload_url: 'https://upload/1', chunk_bytes: 10485760, expires_at: '2999-01-01T00:00:00Z', file_name: '2026-12-23 10-00-00 belt (a1b2c3).jpg' };
  const PHOTO = { id: 1, file_name: 'belt.jpg', size_bytes: 1000, document: false, uploaded_by: 'KM', uploaded_by_name: 'Kim', uploaded_at: '2026-12-23T01:00:00Z', thumbnail_url: 'https://thumb/1' };
  const PDF = { id: 2, file_name: 'receipt.pdf', size_bytes: 2048, document: true, uploaded_by: 'KM', uploaded_by_name: 'Kim', uploaded_at: '2026-12-23T01:00:00Z' };
  const file = (name, size = 4) => { const f = new File(['data'], name); if (size !== 4) Object.defineProperty(f, 'size', { value: size }); return f; };
  const sent = { 'POST upload-session': SESSION, 'PUT null': [201, { id: 'D1' }], 'POST complete': { recorded: true } };
  const pick = (...files) => fireEvent.change(screen.getByLabelText('Add photos, videos or documents'), { target: { files } });
  const leaving = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  afterEach(() => expect(uploads().filter((j) => ['queued', 'uploading', 'recording'].includes(j.status)).map((j) => j.file.name)).toEqual([]));

  test('several at once: sent straight to SharePoint, recorded, and the list and history refreshed; bad types say why', async () => {
    api(sent);
    at('/warranty/7');
    await screen.findByText(/Nothing added yet/);
    pick(file('belt.jpg'), file('page.svg'), file('receipt.pdf'));
    expect(leaving()).toBe(true);
    expect(await screen.findByText(/This type of file can’t be added/)).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.key === 'POST complete')).toHaveLength(2));
    expect(calls.filter((c) => c.key === 'POST upload-session').map((c) => [c.q.get('id'), c.body.file_name])).toEqual([['7', 'belt.jpg'], ['7', 'receipt.pdf']]);
    expect(last('POST complete').body).toEqual({ drive_item_id: 'D1' });
    expect(global.fetch.mock.calls.find(([u]) => u === SESSION.upload_url)[1].headers.Authorization).toBeUndefined();
    await waitFor(() => expect(calls.filter((c) => c.key === 'GET ticket')).toHaveLength(3));
    await waitFor(() => expect(leaving()).toBe(false));
    expect(localStorage.getItem(PENDING)).toBe('[]');
    fireEvent.click(screen.getByRole('button', { name: 'Remove page.svg' }));
    expect(screen.queryByText(/page\.svg/)).not.toBeInTheDocument();
  });
  test('new ticket: saved first, then its files go to it; a failure keeps the ticket and can be retried', async () => {
    const answers = { ...sent, 'POST ticket': [201, { ticket_id: 7, ticket: TICKET }], 'POST upload-session': [502, { error: 'SharePoint isn’t answering' }] };
    api(answers);
    render(<StrictMode><MemoryRouter initialEntries={['/warranty/new']}><Routes><Route path="/warranty/new" element={<NewTicketPage />} /><Route path="/warranty/:id" element={<TicketPage />} /></Routes></MemoryRouter></StrictMode>);
    pick(file('belt.jpg'), file('virus.exe'));
    expect(screen.getByText(/It won’t be added/)).toBeInTheDocument();
    expect(calls.some((c) => /upload/.test(c.key))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Create ticket' }));
    expect(await screen.findByRole('heading', { name: 'Belt slips' })).toBeInTheDocument();
    expect(await screen.findByText('SharePoint isn’t answering')).toBeInTheDocument();
    expect(calls.findIndex((c) => c.key === 'POST ticket')).toBeLessThan(calls.findIndex((c) => c.key === 'POST upload-session'));
    expect(calls.filter((c) => c.key === 'POST upload-session')).toHaveLength(1);
    answers['POST upload-session'] = SESSION;
    fireEvent.click(screen.getByRole('button', { name: 'Retry belt.jpg' }));
    await waitFor(() => expect(last('POST complete')).toBeTruthy());
    await waitFor(() => expect(screen.queryByText('SharePoint isn’t answering')).not.toBeInTheDocument());
  });
  test('uploaded but not recorded: retry only records it, and it can’t be dropped from the list', async () => {
    const answers = { ...sent, 'POST complete': [500, { error: 'Something went wrong' }] };
    api(answers);
    at('/warranty/7');
    await screen.findByText(/Nothing added yet/);
    pick(file('belt.jpg'));
    const retry = await screen.findByRole('button', { name: 'Retry belt.jpg' });
    expect(screen.queryByRole('button', { name: 'Remove belt.jpg' })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(PENDING))).toMatchObject([{ user_id: 'GM', ticket_id: 7, file_name: SESSION.file_name, size: 4 }]);
    answers['POST complete'] = { recorded: true };
    fireEvent.click(retry);
    await waitFor(() => expect(localStorage.getItem(PENDING)).toBe('[]'));
    expect(calls.filter((c) => c.key === 'PUT null')).toHaveLength(1);
    await screen.findByText(/Nothing added yet/);
  });
  test('left over from last time: recorded on the next visit, only for the person who uploaded it', async () => {
    const entry = (user_id, file_name) => ({ user_id, ticket_id: 7, file_name, size: 4, saved_at: Date.now() });
    localStorage.setItem(PENDING, JSON.stringify([entry('GM', 'mine.jpg'), entry('KM', 'kims.jpg'), { ...entry('GM', 'old.jpg'), saved_at: 1 }]));
    api(sent);
    at('/warranty/7');
    await waitFor(() => expect(JSON.parse(localStorage.getItem(PENDING)).map((p) => p.file_name)).toEqual(['kims.jpg']));
    expect(calls.filter((c) => c.key === 'POST complete').map((c) => c.body)).toEqual([{ file_name: 'mine.jpg', size: 4 }]);
    await waitFor(() => expect(calls.filter((c) => c.key === 'GET ticket')).toHaveLength(2));
  });
  test('left over but not in SharePoint: kept for an hour in case another tab is still sending it, then forgotten', async () => {
    const entry = (file_name, minutes) => ({ user_id: 'GM', ticket_id: 7, file_name, size: 4, saved_at: Date.now() - minutes * 60000 });
    localStorage.setItem(PENDING, JSON.stringify([entry('new.jpg', 1), entry('old.jpg', 90)]));
    api({ 'POST complete': [400, { error: 'That file did not reach SharePoint' }] });
    at('/warranty/7');
    await waitFor(() => expect(calls.filter((c) => c.key === 'POST complete')).toHaveLength(2));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(PENDING)).map((p) => p.file_name)).toEqual(['new.jpg']));
  });
  test('the last reply was lost and the link is gone: recorded by name, never sent twice', async () => {
    api(sent);
    at('/warranty/7');
    await screen.findByText(/Nothing added yet/);
    const plain = global.fetch;
    let puts = 0;
    global.fetch = jest.fn((url, o) => {
      if (url !== SESSION.upload_url) return plain(url, o);
      if (o.method === 'PUT') { puts += 1; return Promise.reject(new TypeError('Failed to fetch')); }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
    });
    pick(file('belt.jpg'));
    await waitFor(() => expect(last('POST complete')?.body).toEqual({ file_name: SESSION.file_name, size: 4 }));
    expect(puts).toBe(1);
    await waitFor(() => expect(uploads().some((j) => j.ticketId === 7 && j.status !== 'error')).toBe(false));
  });
  test('someone else signs in on the same tab: the file is not recorded under their name', async () => {
    let finish;
    api({ ...sent, 'GET ticket': { ready: true, ticket: { ...TICKET, ticket_id: 8 } } }); // its own ticket: this upload stays unfinished
    at('/warranty/8');
    await screen.findByText(/Nothing added yet/);
    const plain = global.fetch;
    global.fetch = jest.fn((url, o) => (o?.method === 'PUT' ? new Promise((r) => { finish = () => r({ ok: true, status: 201, json: async () => ({ id: 'D1' }) }); }) : plain(url, o)));
    pick(file('belt.jpg'));
    await waitFor(() => expect(finish).toBeTruthy());
    login(['staff'], 'KM');
    await act(async () => { finish(); });
    await waitFor(() => expect(uploads().find((j) => j.file.name === 'belt.jpg').error).toMatch(/signed out/));
    expect(last('POST complete')).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(PENDING))[0].user_id).toBe('GM');
  });
  test('cancelling stops the upload; one that fails while its page is closed is announced', async () => {
    api(sent);
    const { unmount } = at('/warranty/7');
    await screen.findByText(/Nothing added yet/);
    const plain = global.fetch;
    const big = { ...SESSION, chunk_bytes: 2 };
    global.fetch = jest.fn((url, o) => {
      if (o?.method === 'PUT') return new Promise((_, no) => { o.signal.addEventListener('abort', () => no(new Error('aborted'))); });
      if (/upload-session/.test(url)) return Promise.resolve({ ok: true, status: 200, json: async () => big });
      return plain(url, o);
    });
    pick(file('wrong.jpg'));
    await waitFor(() => expect(global.fetch.mock.calls.some(([, o]) => o?.method === 'PUT')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel wrong.jpg' }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(SESSION.upload_url, { method: 'DELETE' }));
    expect(uploads().some((j) => j.file.name === 'wrong.jpg')).toBe(false);
    unmount();
    global.fetch = plain;
    api({ 'POST upload-session': [502, { error: 'down' }] });
    addFiles(7, [file('away.jpg')]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/away\.jpg wasn’t added/), expect.anything()));
  });
  test('photos open in the viewer, documents in a new tab; only a superadmin sees Delete', async () => {
    login(['superadmin'], 'GS');
    api({ 'GET files': { ready: true, off_because: '', can_delete: true, files: [PHOTO, PDF] }, 'GET file-link': { kind: 'document', url: 'https://dl/2' }, 'DELETE file': { deleted: true } });
    const tab = { location: { assign: jest.fn() }, close: jest.fn(), opener: window };
    window.open = jest.fn(() => tab);
    window.confirm = jest.fn(() => true);
    at('/warranty/7');
    fireEvent.click(await screen.findByRole('button', { name: /^receipt\.pdf/ }));
    await waitFor(() => expect(tab.location.assign).toHaveBeenCalledWith('https://dl/2'));
    expect([tab.opener, last('GET file-link').q.get('id'), last('GET file-link').q.get('file')]).toEqual([null, '7', '2']);
    fireEvent.click(screen.getByRole('button', { name: 'View belt.jpg' }));
    expect(await screen.findByRole('dialog', { name: 'belt.jpg' })).toHaveTextContent('1 of 1'); // the document is not in it
    fireEvent.click(screen.getByRole('button', { name: 'Close photo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete belt.jpg' }));
    await waitFor(() => expect(last('DELETE file').q.get('file')).toBe('1'));
    expect(window.confirm).toHaveBeenCalled();
    await waitFor(() => expect(calls.filter((c) => c.key === 'GET ticket')).toHaveLength(2));
  });
  test('not ready or not connected: says so, and the ticket still works', async () => {
    api({ 'GET files': { ready: true, off_because: 'SharePoint isn’t connected to the portal, so files can’t be added', files: [PHOTO], can_delete: false } });
    const { unmount } = at('/warranty/7');
    expect(await screen.findByText(/SharePoint isn’t connected/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Add photos, videos or documents')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as resolved' })).toBeEnabled();
    unmount();
    at('/warranty/new');
    expect(await screen.findByText(/You can still create the ticket/)).toBeInTheDocument();
  });
});

test('workorder page: tickets and a Raise button, hidden until the server is ready', async () => {
  api({ 'GET for-workorder': { ready: false } });
  const { container, unmount } = render(<MemoryRouter><WarrantyForWorkorder workorderId={41} /></MemoryRouter>);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(container).toBeEmptyDOMElement();
  unmount();
  api({ 'GET for-workorder': { ready: true, tickets: [{ ticket_id: 7, number: 'WT-0007', title: 'Belt', status: 'New' }] } });
  render(<MemoryRouter><WarrantyForWorkorder workorderId={41} /></MemoryRouter>);
  expect(await screen.findByRole('link', { name: 'WT-0007' })).toHaveAttribute('href', '/warranty/7');
  expect(screen.getByRole('link', { name: 'Raise a ticket' })).toHaveAttribute('href', '/warranty/new?workorder=41');
});

test('menu item: office logins only, and only when ready', () => {
  const has = (user, roles, warranty) => buildNavItems({ user, roles, warranty }).some((i) => i.key === 'warranty');
  const ready = { ready: true, mine: 2, mine_urgent: 1 };
  expect([has({ id: 'GM' }, ['admin'], ready), has({ id: 'GM' }, ['admin'], null), has({ id: 'TE' }, ['technician'], ready), has({ id: 'WK' }, ['admin'], ready)]).toEqual([true, false, false, false]);
  expect(buildNavItems({ user: { id: 'GM' }, roles: ['admin'], warranty: ready }).find((i) => i.key === 'warranty')).toMatchObject({ count: 2, alert: true });
});

test('wording', () => {
  expect(deliveredText([])).toBe('Not delivered yet');
  expect(deliveredText([{ status: 'Delivery Completed', delivery_date: '2026-10-20' }, { status: 'Delivery Completed', delivery_date: '2026-11-02' }, { status: 'To Be Booked' }])).toBe('Delivered 20 Oct 2026 and 2 Nov 2026');
  expect(eventText({ kind: 'assigned', new_value: 'KM' }, () => 'Kim').title).toBe('Assigned to Kim');
  expect([eventText({ kind: 'file', new_value: 'a.pdf' }).title, eventText({ kind: 'file', old_value: 'a.pdf' }).title]).toEqual(['File added: a.pdf', 'File deleted: a.pdf']);
  expect(eventText({ kind: 'priority', old_value: 'Normal', new_value: 'Urgent' }).title).toBe('Importance: Normal → Urgent');
});
