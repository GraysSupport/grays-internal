// lib/smsHealth.js — S6 (owner, interactive 21 Dec 2026: "S6 phone alerts"): is the office texting
// phone working? Worked out live from what the pilot already stores (sms_gateway_status, sms_messages);
// no migration, nothing sent from here.
//
//   phone_silent     no check-in for more than SILENT_MINUTES (the phone's Ping should be every 5 min)
//   never_seen       the phone has never checked in
//   sends_failing    FAIL_ALERT_COUNT+ outbound texts failed in the last FAIL_WINDOW_MINUTES
//   queue_backed_up  outbound texts still queued / with the phone after STUCK_MINUTES (under a day old)
//   not_receiving    no webhook signing key, so incoming texts are refused
//
// It is an ALERT only in office hours (Mon–Fri 8:30–17:00 Melbourne — plan open question 3, assumed).
// Shown to superadmins on the Dashboard + Texting page (src/components/SmsHealthBanner.js), and
// answered to an uptime monitor at GET /api/sms-health?key=SMS_HEALTH_KEY (200 fine / 503 problem),
// which is what emails people: the portal's Microsoft login cannot send mail (Sites.Selected only),
// and Vercel Hobby crons run at most once a day.

import { timingSafeEqual } from 'node:crypto';
import { gatewayConfig } from './smsGateway.js';

export const SILENT_MINUTES = 10;
export const FAIL_WINDOW_MINUTES = 30;
export const FAIL_ALERT_COUNT = 2;
export const STUCK_MINUTES = 10;
export const OFFICE = { days: [1, 2, 3, 4, 5], start: 8 * 60 + 30, end: 17 * 60 }; // minutes after midnight
const TZ = 'Australia/Melbourne';
const WEEKDAY = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

// Victorian public holidays (Melbourne metro), 25 Dec 2026 – 28 Dec 2027 — not office hours.
// Grand Final Friday 2027 isn't set yet: add it (and any office closure days) with
// SMS_HEALTH_QUIET_DATES. Extend this list each December (review I3, 21 Dec 2026).
export const VIC_PUBLIC_HOLIDAYS = [
  '2026-12-25', '2026-12-28', // Christmas; Boxing Day (Sat 26th) moved to Monday
  '2027-01-01', '2027-01-26', '2027-03-08', // New Year's Day; Australia Day; Labour Day
  '2027-03-26', '2027-03-29', // Good Friday; Easter Monday
  '2027-06-14', '2027-11-02', // King's Birthday; Melbourne Cup
  '2027-12-27', '2027-12-28', // Christmas (Sat 25th) and Boxing Day (Sun 26th) moved to Mon / Tue
];

/** { date 'YYYY-MM-DD', weekday 1=Mon…7=Sun, minutes after midnight } in Melbourne (DST-aware). */
export function melbourneClock(date) {
  // en-US gives stable 'Mon'…'Sun' and numeric parts (review m5: en-AU locale data could change).
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: WEEKDAY[parts.weekday] || 0,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** SMS_HEALTH_QUIET_DATES: comma list of YYYY-MM-DD (Melbourne) with no alerts; junk ignored. */
export function quietDates(env = process.env) {
  return String(env?.SMS_HEALTH_QUIET_DATES || '').split(',').map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
}

export function isOfficeHours(date = new Date(), env = process.env) {
  const { date: day, weekday, minutes } = melbourneClock(date);
  if (VIC_PUBLIC_HOLIDAYS.includes(day) || quietDates(env).includes(day)) return false;
  // An unrecognised weekday counts as a working day: a locale glitch should alarm, not go quiet.
  const workday = weekday === 0 || OFFICE.days.includes(weekday);
  return workday && minutes >= OFFICE.start && minutes < OFFICE.end;
}

function melbourneTime(iso) {
  return new Intl.DateTimeFormat('en-AU', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
}

function duration(mins) {
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * Pure: { ok, alert, officeHours, lastSeenAt, problems: [{code, message}], notes: [], thresholds }.
 * `row` = readHealth()'s row (or null before the pilot tables exist); `cfg` = { mock, signingKeySet }.
 */
export function assessHealth({ now = new Date(), row, cfg = {}, env = process.env }) {
  const problems = [];
  const notes = [];
  const lastSeenAt = row?.last_seen_at || null;
  const pingSeen = row?.last_event === 'system:ping';
  // Review I2: in mock mode no webhooks arrive and sends stay "pending", so the phone and queue
  // checks would alarm for ever — skip them (the mock note says why).
  const silentFor = lastSeenAt ? Math.floor((now.getTime() - new Date(lastSeenAt).getTime()) / 60000) : null;
  if (!cfg.mock && !lastSeenAt) {
    problems.push({ code: 'never_seen', message: 'The office phone has not checked in yet. Check it is on, online and the texting app is running.' });
  } else if (!cfg.mock && silentFor > SILENT_MINUTES) {
    problems.push({ code: 'phone_silent', message: `The office phone has not checked in for ${duration(silentFor)} (last seen ${melbourneTime(lastSeenAt)}). Check it is on charge, online and the texting app is running.` });
  }
  const failed = Number(row?.failed_recent || 0);
  if (failed >= FAIL_ALERT_COUNT) {
    problems.push({ code: 'sends_failing', message: `${failed} texts failed in the last ${FAIL_WINDOW_MINUTES} minutes.` });
  }
  const stuck = cfg.mock ? 0 : Number(row?.stuck || 0);
  if (stuck > 0) {
    problems.push({ code: 'queue_backed_up', message: `${stuck} ${plural(stuck, 'text has', 'texts have')} been waiting over ${STUCK_MINUTES} minutes to send.` });
  }
  if (cfg.signingKeySet === false) {
    problems.push({ code: 'not_receiving', message: 'The webhook signing key is not set, so incoming texts are refused.' });
  }
  if (cfg.mock) notes.push('Mock mode: the gateway login is not set, so nothing really sends and the phone is not checked.');
  // Review I1: the 10-minute rule needs the app's Ping (every 5 min). Say so when it isn't arriving.
  if (!cfg.mock && lastSeenAt && !pingSeen) {
    notes.push("The phone's regular check-in (Ping) has not reached the portal: in the texting app turn on Ping every 5 minutes, then press Connect office phone.");
  }
  const officeHours = isOfficeHours(now, env);
  return {
    ok: problems.length === 0,
    alert: problems.length > 0 && officeHours,
    officeHours,
    lastSeenAt,
    pingSeen,
    problems,
    notes,
    thresholds: { silentMinutes: SILENT_MINUTES, failWindowMinutes: FAIL_WINDOW_MINUTES, failAlertCount: FAIL_ALERT_COUNT, stuckMinutes: STUCK_MINUTES },
  };
}

/** One read-only query. null if the pilot tables don't exist yet (42P01). */
export async function readHealth(client) {
  try {
    const r = await client.query(
      `SELECT (SELECT last_seen_at FROM sms_gateway_status WHERE id = 1) AS last_seen_at,
              (SELECT last_event FROM sms_gateway_status WHERE id = 1) AS last_event,
              (SELECT COUNT(*)::int FROM sms_messages
                WHERE direction = 'out' AND status = 'failed'
                  AND status_at > NOW() - interval '${FAIL_WINDOW_MINUTES} minutes') AS failed_recent,
              (SELECT COUNT(*)::int FROM sms_messages
                WHERE direction = 'out' AND status IN ('queued', 'pending')
                  AND created_at < NOW() - interval '${STUCK_MINUTES} minutes'
                  AND created_at > NOW() - interval '1 day') AS stuck`,
      // (A text stuck for over a day drops out of "stuck"; a dead phone is still caught by phone_silent.)
    );
    return r.rows[0] || null;
  } catch (err) {
    if (err?.code === '42P01') return null;
    throw err;
  }
}

/** The superadmin view (GET /api/sms?resource=health) — the caller has already gated. */
export async function healthFor(client, { env = process.env, now = new Date() } = {}) {
  const cfg = gatewayConfig(env);
  const row = await readHealth(client);
  return assessHealth({ now, row, cfg: { mock: cfg.mock, signingKeySet: Boolean(cfg.signingKey) }, env });
}

function sameKey(given, expected) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * GET /api/sms-health with header X-Health-Key (preferred: a ?key= query string ends up in request
 * logs — use a long random key and rotate it if it leaks) — for an uptime monitor. Off unless both
 * FEATURE_SMS_PILOT=true and SMS_HEALTH_KEY are set. 200 = fine (or outside office hours),
 * 503 = a problem now (or any problem with &always=1). Problem CODES only — no numbers, no text.
 */
export async function handleHealthCheck(req, res, { getClient, env = process.env, now = new Date() } = {}) {
  res.setHeader('Cache-Control', 'no-store');
  const key = String(env.SMS_HEALTH_KEY || '').trim();
  if (String(env.FEATURE_SMS_PILOT || '').trim().toLowerCase() !== 'true' || !key) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (String(req.method || '').toUpperCase() !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  const given = req.headers?.['x-health-key'] || req.query?.key;
  if (!sameKey(given, key)) return res.status(401).json({ error: 'Unauthorized' });

  let h;
  try {
    const client = await getClient();
    try { h = await healthFor(client, { env, now }); } finally { client.release(); }
  } catch (err) {
    console.error('sms health: check failed:', err.message);
    return res.status(503).json({ ok: false, officeHours: isOfficeHours(now, env), problems: ['database_error'] });
  }
  const always = String(req.query?.always || '') === '1';
  const codes = h.problems.map((p) => p.code);
  const alarm = codes.length > 0 && (h.officeHours || always);
  return res.status(alarm ? 503 : 200).json({ ok: !alarm, quiet: codes.length > 0 && !alarm, officeHours: h.officeHours, problems: codes });
}
