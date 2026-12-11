// api/sms-webhook.js — inbound webhooks from the office Android gateway phone (S1 pilot, 11 Dec 2026).
//
// The "SMS Gateway for Android" cloud relay POSTs here for sms:received, sms:sent, sms:delivered,
// sms:failed and system:ping. Standalone function (raw body needed for the HMAC), one path segment.
//
// Order: method → pilot switch → signing key configured → raw body → X-Signature/X-Timestamp
// verified → JSON → processWebhookEvent (dedupe on envelope id) → 200. The gateway retries any
// non-2xx, so only a bad signature / bad JSON / our own failure answers non-2xx.

import { getClientWithTimezone } from '../lib/db.js';
import { verifySignature } from '../lib/smsGateway.js';
import { isSmsPilotEnabled, processWebhookEvent } from '../lib/smsPilot.js';

export const config = { api: { bodyParser: false } };

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  // Pilot off: acknowledge so the phone doesn't retry for two days, but store nothing.
  if (!isSmsPilotEnabled()) return res.status(200).json({ ok: true, ignored: 'sms-pilot-disabled' });

  const key = String(process.env.SMS_GATEWAY_SIGNING_KEY || '').trim();
  if (!key) return res.status(503).json({ error: 'Webhook signing key not configured' });

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch (err) {
    console.error('sms webhook: failed to read body:', err.message);
    return res.status(400).json({ error: 'Could not read request body' });
  }

  const verdict = verifySignature({
    rawBody,
    signature: req.headers['x-signature'],
    timestamp: req.headers['x-timestamp'],
    key,
  });
  if (!verdict.ok) return res.status(401).json({ error: 'Invalid signature', reason: verdict.reason });

  let envelope;
  try {
    envelope = JSON.parse(rawBody.toString('utf8') || '{}');
  } catch {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }

  const client = await getClientWithTimezone();
  try {
    const result = await processWebhookEvent(client, envelope);
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    console.error('sms webhook: processing failed:', err.message);
    return res.status(500).json({ error: 'Processing failed' });
  } finally {
    client.release();
  }
}
