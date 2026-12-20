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

/** { weekday 1=Mon…7=Sun, minutes after midnight } in Melbourne (handles daylight saving). */
export function melbourneClock(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-AU', { timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date).map((p) => [p.type, p.value]),
  );
  return { weekday: WEEKDAY[parts.weekday] || 0, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

export function isOfficeHours(date = new Date()) {
  const { weekday, minutes } = melbourneClock(date);
  return OFFICE.days.includes(weekday) && minutes >= OFFICE.start && minutes < OFFICE.end;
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
export function assessHealth({ now = new Date(), row, cfg = {} }) {
  const problems = [];
  const notes = [];
  const lastSeenAt = row?.last_seen_at || null;
  if (!lastSeenAt) {
    problems.push({ code: 'never_seen', message: 'The office phone has not checked in yet. Check it is on, online and the texting app is running.' });
  } else {
    const mins = Math.floor((now.getTime() - new Date(lastSeenAt).getTime()) / 60000);
    if (mins > SILENT_MINUTES) {
      problems.push({ code: 'phone_silent', message: `The office phone has not checked in for ${duration(mins)} (last seen ${melbourneTime(lastSeenAt)}). Check it is on charge, online and the texting app is running.` });
    }
  }
  const failed = Number(row?.failed_recent || 0);
  if (failed >= FAIL_ALERT_COUNT) {
    problems.push({ code: 'sends_failing', message: `${failed} texts failed in the last ${FAIL_WINDOW_MINUTES} minutes.` });
  }
  const stuck = Number(row?.stuck || 0);
  if (stuck > 0) {
    problems.push({ code: 'queue_backed_up', message: `${stuck} ${plural(stuck, 'text has', 'texts have')} been waiting over ${STUCK_MINUTES} minutes to send.` });
  }
  if (cfg.signingKeySet === false) {
    problems.push({ code: 'not_receiving', message: 'The webhook signing key is not set, so incoming texts are refused.' });
  }
  if (cfg.mock) notes.push('Mock mode: the gateway login is not set, so nothing really sends.');
  const officeHours = isOfficeHours(now);
  return {
    ok: problems.length === 0,
    alert: problems.length > 0 && officeHours,
    officeHours,
    lastSeenAt,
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
  return assessHealth({ now, row, cfg: { mock: cfg.mock, signingKeySet: Boolean(cfg.signingKey) } });
}

function sameKey(given, expected) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * GET /api/sms-health?key=… (or header X-Health-Key) — for an uptime monitor. Off unless both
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
    return res.status(503).json({ ok: false, officeHours: isOfficeHours(now), problems: ['database_error'] });
  }
  const always = String(req.query?.always || '') === '1';
  const codes = h.problems.map((p) => p.code);
  const alarm = codes.length > 0 && (h.officeHours || always);
  return res.status(alarm ? 503 : 200).json({ ok: !alarm, quiet: codes.length > 0 && !alarm, officeHours: h.officeHours, problems: codes });
}
