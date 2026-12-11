// lib/smsGateway.js — adapter for the office Android gateway phone (S1/S2 pilot, 11 Dec 2026).
//
// The phone runs "SMS Gateway for Android" (capcom6, open source) in CLOUD mode: the app keeps a
// connection to api.sms-gate.app, we call that API to send, and it POSTs webhooks to us for
// received texts and delivery status. Docs: https://docs.sms-gate.app/ (read 11 Dec 2026).
//
//   send      POST {base}/messages   Basic auth   {"id","textMessage":{"text"},"phoneNumbers":[E.164],"withDeliveryReport":true}
//   webhooks  POST {base}/webhooks   {"url","event"} — one registration per event; GET lists, DELETE /webhooks/{id}
//   signing   X-Signature = hex HMAC-SHA256(key, rawBody + X-Timestamp); key set in the app
//             (Settings → Webhooks → Signing Key)
//
// Mock-first (Golden Rule 6): SMS_GATEWAY_MOCK=true (or no credentials) never calls the network.
// No secrets in code: SMS_GATEWAY_USERNAME / SMS_GATEWAY_PASSWORD / SMS_GATEWAY_SIGNING_KEY are
// Vercel env vars (Preview scope during the pilot).

import crypto from 'node:crypto';

export const DEFAULT_BASE_URL = 'https://api.sms-gate.app/3rdparty/v1';
export const WEBHOOK_EVENTS = ['sms:received', 'sms:sent', 'sms:delivered', 'sms:failed', 'system:ping'];
// The gateway retries a failed webhook with backoff for up to ~2 days, and the docs don't say
// whether a retry is re-signed. A 5-minute window would turn a short outage into lost texts, so the
// window covers the retry period; replays of an already-processed envelope are stopped by the
// envelope-id dedupe (sms_webhook_events) instead.
export const SIGNATURE_MAX_AGE_SECONDS = 3 * 24 * 3600;
export const GATEWAY_TIMEOUT_MS = 10000;

export function gatewayConfig(env = process.env) {
  const username = String(env.SMS_GATEWAY_USERNAME || '').trim();
  const password = String(env.SMS_GATEWAY_PASSWORD || '').trim();
  const forcedMock = String(env.SMS_GATEWAY_MOCK || '').trim().toLowerCase() === 'true';
  return {
    baseUrl: String(env.SMS_GATEWAY_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    username,
    password,
    signingKey: String(env.SMS_GATEWAY_SIGNING_KEY || '').trim(),
    mock: forcedMock || !username || !password,
  };
}

/**
 * Australian-friendly phone normaliser → E.164 (+61…), or null if it isn't a usable number.
 * Accepts 0412 345 678, 412345678, 61412345678, +61 412 345 678, and other +E.164 numbers.
 */
export function normalisePhone(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  const plus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  if (!digits) return null;
  let e164;
  if (plus) e164 = `+${digits}`;
  else if (digits.startsWith('61') && digits.length === 11) e164 = `+${digits}`;
  else if (digits.startsWith('0') && digits.length === 10) e164 = `+61${digits.slice(1)}`;
  else if (digits.length === 9 && /^[2-478]/.test(digits)) e164 = `+61${digits}`;
  else return null;
  return /^\+[1-9]\d{7,14}$/.test(e164) ? e164 : null;
}

/** Verify a webhook. { ok: true } or { ok: false, reason }. Constant-time compare. */
export function verifySignature({ rawBody, signature, timestamp, key, now = Date.now() }) {
  if (!key) return { ok: false, reason: 'no-key' };
  if (!signature || !timestamp) return { ok: false, reason: 'missing' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'bad-timestamp' };
  if (Math.abs(Math.floor(now / 1000) - ts) > SIGNATURE_MAX_AGE_SECONDS) return { ok: false, reason: 'stale' };
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  const expected = crypto.createHmac('sha256', key).update(body + String(timestamp)).digest('hex');
  const given = String(signature).trim().toLowerCase();
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'mismatch' };
  return { ok: true };
}

/** Sign like the gateway does — used by the smoke tests and the mock. */
export function signBody(rawBody, timestamp, key) {
  return crypto.createHmac('sha256', key).update(String(rawBody) + String(timestamp)).digest('hex');
}

function authHeader(cfg) {
  return `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64')}`;
}

async function call(cfg, fetchImpl, method, path, body) {
  const res = await fetchImpl(`${cfg.baseUrl}${path}`, {
    method,
    headers: { Authorization: authHeader(cfg), 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const msg = data?.message || data?.error || `HTTP ${res.status}`;
    const err = new Error(`SMS gateway ${method} ${path} failed: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * Send one text. `id` is OUR message id — the gateway echoes it back as payload.messageId on the
 * sms:sent / sms:delivered / sms:failed webhooks, which is how statuses find their row.
 */
export async function sendText({ id, to, text }, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const cfg = gatewayConfig(env);
  if (cfg.mock) return { id, state: 'Pending', mock: true };
  const data = await call(cfg, fetchImpl, 'POST', '/messages', {
    id,
    textMessage: { text },
    phoneNumbers: [to],
    withDeliveryReport: true,
  });
  return { id: data?.id || id, state: data?.state || 'Pending', mock: false };
}

export async function listWebhooks({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const cfg = gatewayConfig(env);
  if (cfg.mock) return [];
  const data = await call(cfg, fetchImpl, 'GET', '/webhooks');
  return Array.isArray(data) ? data : [];
}

/**
 * Point every WEBHOOK_EVENTS event at `url`. Idempotent: events already registered to exactly this
 * URL are left alone; registrations for the same event at another URL (an older Preview) are
 * removed, so texts never go to two places.
 */
export async function registerWebhooks(url, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const cfg = gatewayConfig(env);
  if (cfg.mock) return { mock: true, registered: [], kept: [], removed: [] };
  const existing = await listWebhooks({ env, fetchImpl });
  const registered = [];
  const kept = [];
  const removed = [];
  for (const event of WEBHOOK_EVENTS) {
    const forEvent = existing.filter((w) => w.event === event);
    for (const w of forEvent) {
      if (w.url === url) continue;
      if (w.id) {
        await call(cfg, fetchImpl, 'DELETE', `/webhooks/${encodeURIComponent(w.id)}`);
        removed.push(event);
      }
    }
    if (forEvent.some((w) => w.url === url)) { kept.push(event); continue; }
    await call(cfg, fetchImpl, 'POST', '/webhooks', { url, event });
    registered.push(event);
  }
  return { mock: false, registered, kept, removed };
}
