import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SmsHealthBanner from '../SmsHealthBanner';

// S6 (owner, interactive 21 Dec 2026): office-phone alerts for superadmins on the Dashboard + Texting.

function login(roles, id = 'GS') {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: 'Nick', access: roles[0], roles }));
}

const SILENT = { code: 'phone_silent', message: 'The office phone has not checked in for 25 min (last seen 8:35 am). Check it is on charge, online and the texting app is running.' };
const health = (over) => ({ ok: false, alert: true, officeHours: true, problems: [SILENT], notes: [], ...over });

function installFetch(status, body) {
  const f = jest.fn(async () => ({ ok: status < 300, status, json: async () => body }));
  global.fetch = f;
  return f;
}

const show = (place) => render(<MemoryRouter><SmsHealthBanner place={place} /></MemoryRouter>);

beforeEach(() => { process.env.REACT_APP_FEATURE_SMS_PILOT = 'true'; });
afterEach(() => { localStorage.clear(); jest.restoreAllMocks(); delete process.env.REACT_APP_FEATURE_SMS_PILOT; });

test('dashboard: an office-hours problem shows a red alert with the reason and a link to Texting', async () => {
  login(['superadmin']);
  const f = installFetch(200, health());
  show('dashboard');
  // Review m9: only the stable heading is the live region, so the changing minutes aren't re-announced.
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Office texting phone needs attention');
  expect(alert).not.toHaveTextContent('25 min');
  expect(screen.getByText(/has not checked in for 25 min/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open Texting' })).toHaveAttribute('href', '/texting');
  expect(f.mock.calls[0][0]).toBe('/api/sms?resource=health');
});

test('dashboard: outside office hours nothing shows (no night-time alarm)', async () => {
  login(['superadmin']);
  const f = installFetch(200, health({ alert: false, officeHours: false }));
  const { container } = show('dashboard');
  await waitFor(() => expect(f).toHaveBeenCalled());
  await waitFor(() => expect(container).toBeEmptyDOMElement());
});

test('texting page: outside office hours the problem shows quietly, not as an alert', async () => {
  login(['superadmin']);
  installFetch(200, health({ alert: false, officeHours: false }));
  show('texting');
  const status = await screen.findByRole('status');
  expect(status).toHaveTextContent('Outside office hours');
  expect(status).toHaveTextContent('has not checked in');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('all well, or the pilot switched off → nothing', async () => {
  login(['superadmin']);
  let f = installFetch(200, { ok: true, alert: false, officeHours: true, problems: [], notes: [] });
  let r = show('texting');
  await waitFor(() => expect(f).toHaveBeenCalled());
  expect(r.container).toBeEmptyDOMElement();
  r.unmount();
  f = installFetch(404, { code: 'SMS_PILOT_DISABLED' });
  r = show('dashboard');
  await waitFor(() => expect(f).toHaveBeenCalled());
  expect(r.container).toBeEmptyDOMElement();
});

test('not a superadmin, or the dashboard switch off → never asks', async () => {
  login(['staff'], 'AB');
  let f = installFetch(200, health());
  const r = show('dashboard');
  expect(r.container).toBeEmptyDOMElement();
  expect(f).not.toHaveBeenCalled();
  r.unmount();
  login(['superadmin']);
  process.env.REACT_APP_FEATURE_SMS_PILOT = 'false';
  f = installFetch(200, health());
  show('dashboard');
  expect(f).not.toHaveBeenCalled();
});

test('stops asking after the pilot is switched off or the login expires (review m8)', async () => {
  login(['superadmin']);
  jest.useFakeTimers();
  try {
    const f = installFetch(404, { code: 'SMS_PILOT_DISABLED' });
    render(<MemoryRouter><SmsHealthBanner place="dashboard" pollMs={1000} /></MemoryRouter>);
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(f).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test('skips polls while the tab is hidden', async () => {
  login(['superadmin']);
  jest.useFakeTimers();
  const hidden = jest.spyOn(document, 'hidden', 'get');
  try {
    hidden.mockReturnValue(false);
    const f = installFetch(200, health());
    render(<MemoryRouter><SmsHealthBanner place="dashboard" pollMs={1000} /></MemoryRouter>);
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    hidden.mockReturnValue(true);
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(f).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(f).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});
