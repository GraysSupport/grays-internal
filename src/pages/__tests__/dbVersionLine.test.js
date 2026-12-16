// P51 (owner approved 16 Dec 2026): Settings shows the superadmin "Database version NNNN · code expects NNNN",
// red when the code expects a database update that hasn't been applied. Other roles never see it (and the
// server answers them 403 anyway).
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Settings from '../settings';

jest.mock('react-hot-toast', () => {
  const t = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), loading: jest.fn(() => 'id'), dismiss: jest.fn() });
  return { __esModule: true, default: t, toast: t, Toaster: () => null };
});

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function login(roles) {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'GS', roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'GS', name: 'GS', email: 'gs@example.com', access: roles[0], roles }));
}
let reply;
beforeEach(() => {
  localStorage.clear();
  reply = [200, { database: '0027', code_expects: '0027', behind: false, missing: [], extra: [] }];
  const H = { get: () => 'application/json' };
  global.fetch = jest.fn(async (url) => {
    const [status, body] = String(url).includes('resource=db-version') ? reply : [200, {}];
    return { ok: status < 300, status, headers: H, json: async () => body, text: async () => JSON.stringify(body) };
  });
});
const open = () => render(<MemoryRouter><Settings /></MemoryRouter>);

test('superadmin: database and code versions, up to date', async () => {
  login(['superadmin']);
  open();
  expect(await screen.findByTestId('db-version-line')).toHaveTextContent('Database version 0027 · code expects 0027');
  expect(screen.getByText('Up to date.')).toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith('/api/system?resource=db-version', expect.objectContaining({ headers: expect.objectContaining({ Authorization: expect.stringMatching(/^Bearer /) }) }));
});

test('code ahead of the database → red warning naming the missing update', async () => {
  reply = [200, { database: '0027', code_expects: '0028', behind: true, missing: ['0028_something'], extra: [] }];
  login(['superadmin']);
  open();
  expect(await screen.findByTestId('db-version-line')).toHaveTextContent('Database version 0027 · code expects 0028');
  const warn = screen.getByRole('alert');
  expect(warn).toHaveTextContent(/hasn't been applied: 0028_something/);
  expect(warn.className).toMatch(/red/);
});

test('a database migration outside this build (e.g. the texting pilot) is listed, not an error', async () => {
  reply = [200, { database: '0027', code_expects: '0027', behind: false, missing: [], extra: ['0022_sms_pilot'] }];
  login(['superadmin']);
  open();
  expect(await screen.findByText(/not part of this build: 0022_sms_pilot/)).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('older updates missing from the migration list are an amber note, not red', async () => {
  reply = [200, { database: '0027', code_expects: '0027', behind: false, missing: [], unrecorded: ['0002_lead_lost_reason'], extra: [] }];
  login(['superadmin']);
  open();
  expect(await screen.findByText(/no entry in the database's migration list.*0002_lead_lost_reason/)).toBeInTheDocument();
  expect(screen.getByText('Up to date.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('a failed check says so', async () => {
  reply = [500, { error: 'Server error' }];
  login(['superadmin']);
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't read the database version/i);
});

test('other roles never see it or ask for it', async () => {
  login(['admin', 'staff']);
  open();
  await screen.findByText('User Settings');
  expect(screen.queryByText('System')).not.toBeInTheDocument();
  expect(global.fetch.mock.calls.some(([u]) => String(u).includes('db-version'))).toBe(false);
});
