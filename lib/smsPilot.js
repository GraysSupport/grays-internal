// lib/smsPilot.js — S1/S2 texting pilot (owner, 11 Dec 2026): two-way texts through the office
// Android gateway phone, superadmin only, and only to/from SMS_PILOT_ALLOWED_NUMBERS.
//
//   FEATURE_SMS_PILOT=true            turns the API + webhook on (default OFF → 404 / ignored)
//   SMS_PILOT_ALLOWED_NUMBERS         comma list, e.g. "0412 345 678, +61400000000"
//   SMS_GATEWAY_* (lib/smsGateway.js) the phone's cloud credentials + webhook signing key
//
// Pilot guard rails:
//   - Sends go ONLY to allow-listed numbers; texts FROM any other number are acknowledged and
//     dropped (not stored), so no customer data lands here during the pilot.
//   - STOP / UNSUBSCRIBE / CANCEL / END / QUIT / STOPALL opt the number out (sends refused);
//     START / UNSTOP opts back in. No automatic reply is sent either way in the pilot.
//   - At most OUTBOUND_LIMIT texts per OUTBOUND_WINDOW_MINUTES across the portal (Android also
//     throttles an app at ~30 per 30 min).
//
// P1 reversed for the S-family (owner approved 11 Dec 2026): bodies ARE stored (sms_messages.body).
// Every API route re-checks superadmin on the server; one-segment paths only (Vercel routing).

import crypto from 'node:crypto';
import { requireRoles } from './rbac.js';
import { normalisePhone, sendText, registerWebhooks, gatewayConfig, verifySignature, WEBHOOK_EVENTS } from './smsGateway.js';
import { listConversations, conversationDetail, reopenOnActivity, listStaff, customerSearch, handleInboxAction, ACTION_RESOURCES } from './smsInbox.js'; // S3
import { healthFor } from './smsHealth.js'; // S6

export const OUTBOUND_LIMIT = 20;
export const OUTBOUND_WINDOW_MINUTES = 30;
export const MAX_TEXT_LENGTH = 1000;
export const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'];
export const START_WORDS = ['START', 'UNSTOP'];

export function isSmsPilotEnabled(env = process.env) {
  return String(env?.FEATURE_SMS_PILOT ?? '').trim().toLowerCase() === 'true';
}

export function smsPilotDisabled(res) {
  return res.status(404).json({ error: 'The texting pilot is turned off', code: 'SMS_PILOT_DISABLED' });
}

export function allowedNumbers(env = process.env) {
  return String(env?.SMS_PILOT_ALLOWED_NUMBERS || '')
    .split(/[,;\n]/)
    .map((n) => normalisePhone(n))
    .filter(Boolean);
}

export function isAllowed(phone, env = process.env) {
  const p = normalisePhone(phone);
  return Boolean(p) && allowedNumbers(env).includes(p);
}

/** "+61412345678" → "•••• •678" — numbers are never echoed whole in status output. */
export function maskPhone(phone) {
  const p = String(phone || '');
  return p.length > 3 ? `•••• •${p.slice(-3)}` : '•••';
}

/** 'stop' | 'start' | null for an inbound body (whole message, case/space/punctuation-insensitive). */
export function optKeyword(body) {
  const w = String(body || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (STOP_WORDS.includes(w)) return 'stop';
  if (START_WORDS.includes(w)) return 'start';
  return null;
}

/** Outbound status order: queued 0 → pending 1 → sent 2 → delivered / failed 3 (final). */
export const STATUS_RANK = { queued: 0, pending: 1, sent: 2, delivered: 3, failed: 3 };
const STATUS_RANK_SQL = (expr) => `(CASE ${expr}::text WHEN 'queued' THEN 0 WHEN 'pending' THEN 1 WHEN 'sent' THEN 2 WHEN 'delivered' THEN 3 WHEN 'failed' THEN 3 ELSE 0 END)`;

export function newOutboundId() {
  return `gf-${crypto.randomBytes(8).toString('hex')}`;
}

async function upsertConversation(client, phone) {
  const r = await client.query(
    `INSERT INTO sms_conversations (phone) VALUES ($1)
     ON CONFLICT (phone) DO UPDATE SET phone = EXCLUDED.phone
     RETURNING id, phone, opted_out_at`,
    [phone],
  );
  return r.rows[0];
}

async function touchGateway(client, envelope) {
  await client.query(
    `INSERT INTO sms_gateway_status (id, device_id, last_seen_at, last_event) VALUES (1, $1, NOW(), $2)
     ON CONFLICT (id) DO UPDATE SET device_id = COALESCE(EXCLUDED.device_id, sms_gateway_status.device_id),
       last_seen_at = NOW(), last_event = EXCLUDED.last_event`,
    [envelope.deviceId || null, envelope.event || null],
  );
}

/**
 * Handle one verified webhook envelope {deviceId, event, id, payload, webhookId}.
 * Returns { status: 'ok'|'duplicate'|'ignored', detail? }. Caller owns the client.
 */
export async function processWebhookEvent(client, envelope, { env = process.env } = {}) {
  const event = String(envelope?.event || '');
  const envId = String(envelope?.id || '');
  const p = envelope?.payload || {};
  if (!event || !envId) return { status: 'ignored', detail: 'malformed' };

  const seen = await client.query(
    `INSERT INTO sms_webhook_events (envelope_id, event) VALUES ($1, $2)
     ON CONFLICT (envelope_id) DO NOTHING RETURNING envelope_id`,
    [envId, event],
  );
  if (!seen.rows.length) return { status: 'duplicate' };

  await touchGateway(client, envelope);

  if (event === 'sms:received') {
    const phone = normalisePhone(p.sender);
    if (!phone || !isAllowed(phone, env)) return { status: 'ignored', detail: 'sender-not-allowed' };
    const body = String(p.message ?? '');
    const convo = await upsertConversation(client, phone);
    const at = p.receivedAt ? new Date(p.receivedAt) : new Date();
    const when = Number.isNaN(at.getTime()) ? new Date() : at;
    const ins = await client.query(
      `INSERT INTO sms_messages (conversation_id, direction, body, status, gateway_message_id, created_at, status_at)
       VALUES ($1, 'in', $2, 'received', $3, $4, $4)
       ON CONFLICT (gateway_message_id) DO NOTHING RETURNING id`,
      [convo.id, body, `in:${envelope.deviceId || 'device'}:${p.messageId || envId}`, when],
    );
    if (ins.rows.length) {
      const kw = optKeyword(body);
      await client.query(
        `UPDATE sms_conversations
            SET unread_count = unread_count + 1,
                last_message_at = GREATEST(COALESCE(last_message_at, $2), $2),
                opted_out_at = CASE WHEN $3 = 'stop' THEN COALESCE(opted_out_at, NOW())
                                    WHEN $3 = 'start' THEN NULL ELSE opted_out_at END
          WHERE id = $1`,
        [convo.id, when, kw],
      );
      // S3: a reply to a closed conversation reopens it (no-op before migration 0028).
      await reopenOnActivity(client, convo.id, { byUser: null, reason: 'customer replied', savepoint: true });
      return { status: 'ok', detail: kw ? `received-${kw}` : 'received' };
    }
    return { status: 'duplicate' };
  }

  if (event === 'sms:sent' || event === 'sms:delivered' || event === 'sms:failed') {
    const id = String(p.messageId || '');
    if (!id) return { status: 'ignored', detail: 'no-message-id' };
    const next = event === 'sms:sent' ? 'sent' : event === 'sms:delivered' ? 'delivered' : 'failed';
    // Statuses only move forward (STATUS_RANK_SQL): a late "sent" never overwrites "delivered",
    // and once delivered/failed the status is final.
    const r = await client.query(
      `UPDATE sms_messages
          SET status = $2, status_at = NOW(),
              error = CASE WHEN $2 = 'failed' THEN $3 WHEN $2 = 'delivered' THEN NULL ELSE error END
        WHERE gateway_message_id = $1 AND direction = 'out'
          AND ${STATUS_RANK_SQL('status')} < ${STATUS_RANK_SQL('$2')}
        RETURNING id`,
      [id, next, p.reason ? String(p.reason).slice(0, 500) : null],
    );
    return r.rows.length ? { status: 'ok', detail: next } : { status: 'ignored', detail: 'unknown-message' };
  }

  // system:ping and anything else: the heartbeat above is all we need.
  return { status: 'ok', detail: event };
}

/**
 * The whole inbound webhook, minus HTTP plumbing (api/sms-webhook.js passes the raw bytes).
 * Returns { status, body }. Runs the event in ONE transaction, so a failure part-way rolls the
 * dedupe row back too and the gateway's retry is processed instead of being called a duplicate.
 */
export async function handleSmsWebhook({ rawBody, signature, timestamp, getClient, env = process.env, now = Date.now() }) {
  // Pilot off: acknowledge so the phone doesn't retry for two days, but store nothing.
  if (!isSmsPilotEnabled(env)) return { status: 200, body: { ok: true, ignored: 'sms-pilot-disabled' } };
  const key = String(env.SMS_GATEWAY_SIGNING_KEY || '').trim();
  if (!key) return { status: 503, body: { error: 'Webhook signing key not configured' } };
  const verdict = verifySignature({ rawBody, signature, timestamp, key, now });
  if (!verdict.ok) return { status: 401, body: { error: 'Invalid signature', reason: verdict.reason } };
  let envelope;
  try {
    envelope = JSON.parse(Buffer.from(rawBody || '').toString('utf8') || '{}');
  } catch {
    return { status: 400, body: { error: 'Invalid JSON body' } };
  }
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await processWebhookEvent(client, envelope, { env });
    await client.query('COMMIT');
    return { status: 200, body: { ok: true, ...result } };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('sms webhook: processing failed:', err.message);
    return { status: 500, body: { error: 'Processing failed' } };
  } finally {
    client.release();
  }
}

/** Where the gateway should POST. Prefers the stable branch URL over the per-deployment one. */
export function webhookUrlFor(req, env = process.env) {
  if (env.SMS_WEBHOOK_URL) return String(env.SMS_WEBHOOK_URL);
  const host = env.VERCEL_BRANCH_URL || req?.headers?.['x-forwarded-host'] || req?.headers?.host;
  if (!host) return null;
  const url = new URL(`https://${String(host).replace(/^https?:\/\//, '')}/api/sms-webhook`);
  // Preview deployments sit behind Vercel login, so the gateway needs a bypass token. Use a
  // DEDICATED token for this (SMS_WEBHOOK_BYPASS_SECRET — its own revocable entry under Vercel →
  // Deployment Protection → Protection Bypass for Automation), never the project's main one: it is
  // handed to the gateway's cloud service (code review, 11 Dec 2026).
  if (env.SMS_WEBHOOK_BYPASS_SECRET) url.searchParams.set('x-vercel-protection-bypass', env.SMS_WEBHOOK_BYPASS_SECRET);
  return url.toString();
}

const json = (res, status, body) => res.status(status).json(body);

/**
 * GET  /api/sms?resource=status
 * GET  /api/sms?resource=conversations[&view=open|mine|closed|all]      (S3)
 * GET  /api/sms?resource=health                     (S6: office phone alerts)
 * GET  /api/sms?resource=staff                      (S3: who can be assigned)
 * GET  /api/sms?resource=customer-search&conversation=<id>[&q=]   (S3)
 * POST /api/sms?resource=assign | close | reopen | link-customer  (S3, lib/smsInbox.js)
 * GET  /api/sms?resource=messages&conversation=<id>     (marks the conversation read)
 * POST /api/sms?resource=send               { to | conversation_id, text }
 * POST /api/sms?resource=register-webhooks
 */
export async function handleSmsApi(req, res, { getClient, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const gate = requireRoles(req, ['superadmin']);
  if (!gate.ok) return json(res, gate.status, { error: gate.error });
  if (!isSmsPilotEnabled(env)) return smsPilotDisabled(res);

  const resource = String(req.query?.resource || '');
  const method = String(req.method || '').toUpperCase();

  if (method === 'GET' && resource === 'status') {
    const client = await getClient();
    try {
      const r = await client.query('SELECT device_id, last_seen_at, last_event FROM sms_gateway_status WHERE id = 1');
      const cfg = gatewayConfig(env);
      return json(res, 200, {
        mock: cfg.mock,
        signingKeySet: Boolean(cfg.signingKey),
        allowedNumbers: allowedNumbers(env).map(maskPhone),
        gateway: r.rows[0] || null,
        webhookEvents: WEBHOOK_EVENTS,
        limits: { perWindow: OUTBOUND_LIMIT, windowMinutes: OUTBOUND_WINDOW_MINUTES },
      });
    } finally { client.release(); }
  }

  if (method === 'GET' && resource === 'conversations') {
    // S3: ?view=open (default) | mine | closed | all, with tab counts. Falls back to the pilot list before 0028.
    const client = await getClient();
    try {
      return json(res, 200, await listConversations(client, { view: req.query?.view, userId: gate.auth.id }));
    } finally { client.release(); }
  }

  // S6: is the office phone working? Live, read-only; the Dashboard + Texting banner poll it.
  if (method === 'GET' && resource === 'health') {
    const client = await getClient();
    try { return json(res, 200, await healthFor(client, { env })); } finally { client.release(); }
  }

  if (method === 'GET' && resource === 'staff') {
    const client = await getClient();
    try { return json(res, 200, { staff: await listStaff(client) }); } finally { client.release(); }
  }

  if (method === 'GET' && resource === 'customer-search') {
    const cid = Number.parseInt(String(req.query?.conversation || ''), 10);
    if (!Number.isInteger(cid) || cid <= 0) return json(res, 400, { error: 'conversation is required' });
    const client = await getClient();
    try { return json(res, 200, await customerSearch(client, { conversationId: cid, q: req.query?.q })); } finally { client.release(); }
  }

  if (method === 'POST' && ACTION_RESOURCES.includes(resource)) {
    const client = await getClient();
    try {
      const out = await handleInboxAction(client, resource, req.body, gate.auth);
      return json(res, out.status, out.body);
    } finally { client.release(); }
  }

  if (method === 'GET' && resource === 'messages') {
    const id = Number.parseInt(String(req.query?.conversation || ''), 10);
    if (!Number.isInteger(id) || id <= 0) return json(res, 400, { error: 'conversation is required' });
    const client = await getClient();
    try {
      const c = await client.query('SELECT id, phone, display_name, opted_out_at FROM sms_conversations WHERE id = $1', [id]);
      if (!c.rows.length) return json(res, 404, { error: 'Conversation not found' });
      const m = await client.query(
        `SELECT id, direction, body, status, error, sent_by, created_at, status_at
           FROM sms_messages WHERE conversation_id = $1 ORDER BY created_at ASC, id ASC LIMIT 500`,
        [id],
      );
      await client.query('UPDATE sms_conversations SET unread_count = 0 WHERE id = $1 AND unread_count <> 0', [id]);
      // S3: status / assignee / customer + the activity lines (pilot shape before 0028).
      const detail = await conversationDetail(client, id);
      return json(res, 200, {
        conversation: detail.conversation || c.rows[0],
        messages: m.rows,
        events: detail.events,
        inboxReady: detail.inboxReady,
      });
    } finally { client.release(); }
  }

  if (method === 'POST' && resource === 'send') {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const text = String(body.text ?? '').trim();
    if (!text) return json(res, 400, { error: 'Type a message first' });
    if (text.length > MAX_TEXT_LENGTH) return json(res, 400, { error: `Keep it under ${MAX_TEXT_LENGTH} characters` });

    const client = await getClient();
    try {
      let phone = null;
      if (body.conversation_id != null) {
        const cid = Number.parseInt(String(body.conversation_id), 10);
        if (!Number.isInteger(cid) || cid <= 0) return json(res, 400, { error: 'conversation_id must be a number' });
        const c = await client.query('SELECT phone FROM sms_conversations WHERE id = $1', [cid]);
        phone = c.rows[0]?.phone || null;
        if (!phone) return json(res, 404, { error: 'Conversation not found' });
      } else {
        phone = normalisePhone(body.to);
        if (!phone) return json(res, 400, { error: 'Enter a valid mobile number' });
      }
      if (!isAllowed(phone, env)) {
        return json(res, 403, { error: 'During the pilot you can only text the numbers on the pilot list', code: 'NOT_ALLOWED' });
      }

      const recent = await client.query(
        `SELECT COUNT(*)::int AS n FROM sms_messages
          WHERE direction = 'out' AND created_at > NOW() - ($1 || ' minutes')::interval`,
        [String(OUTBOUND_WINDOW_MINUTES)],
      );
      if ((recent.rows[0]?.n || 0) >= OUTBOUND_LIMIT) {
        return json(res, 429, { error: `Sending limit reached (${OUTBOUND_LIMIT} texts per ${OUTBOUND_WINDOW_MINUTES} minutes). Try again shortly.` });
      }

      const convo = await upsertConversation(client, phone);
      if (convo.opted_out_at) return json(res, 409, { error: 'This number replied STOP, so texts to it are blocked', code: 'OPTED_OUT' });

      const gid = newOutboundId();
      const ins = await client.query(
        `INSERT INTO sms_messages (conversation_id, direction, body, status, gateway_message_id, sent_by, status_at)
         VALUES ($1, 'out', $2, 'queued', $3, $4, NOW())
         RETURNING id, direction, body, status, error, sent_by, created_at, status_at`,
        [convo.id, text, gid, gate.auth.id],
      );
      await client.query('UPDATE sms_conversations SET last_message_at = NOW() WHERE id = $1', [convo.id]);
      // S3: texting a closed conversation reopens it (no-op before migration 0028).
      await reopenOnActivity(client, convo.id, { byUser: gate.auth.id, reason: 'text sent' });

      let message = ins.rows[0];
      try {
        const sent = await sendText({ id: gid, to: phone, text }, { env, fetchImpl });
        const u = await client.query(
          `UPDATE sms_messages SET status = CASE WHEN status = 'queued' THEN 'pending' ELSE status END, status_at = NOW()
            WHERE id = $1 RETURNING id, direction, body, status, error, sent_by, created_at, status_at`,
          [message.id],
        );
        message = u.rows[0];
        return json(res, 200, { conversation_id: convo.id, message, mock: sent.mock });
      } catch (err) {
        const u = await client.query(
          // Only from queued: if a webhook already said sent/delivered, the gateway did take it.
          `UPDATE sms_messages SET status = CASE WHEN status = 'queued' THEN 'failed' ELSE status END,
                  error = CASE WHEN status = 'queued' THEN $2 ELSE error END, status_at = NOW()
            WHERE id = $1 RETURNING id, direction, body, status, error, sent_by, created_at, status_at`,
          [message.id, String(err.message || 'Send failed').slice(0, 500)],
        );
        return json(res, 502, { error: 'The office phone did not accept the text', conversation_id: convo.id, message: u.rows[0] });
      }
    } finally { client.release(); }
  }

  if (method === 'POST' && resource === 'register-webhooks') {
    const url = webhookUrlFor(req, env);
    if (!url) return json(res, 400, { error: 'Could not work out this site\'s address' });
    try {
      const result = await registerWebhooks(url, { env, fetchImpl });
      return json(res, 200, { ...result, bypass: url.includes('x-vercel-protection-bypass') });
    } catch (err) {
      return json(res, 502, { error: String(err.message || 'Webhook registration failed') });
    }
  }

  res.setHeader('Allow', 'GET, POST');
  return json(res, 404, { error: 'Unknown texting resource' });
}
