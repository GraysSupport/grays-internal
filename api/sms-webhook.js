// api/sms-webhook.js — inbound webhooks from the office Android gateway phone (S1 pilot, 11 Dec 2026).
//
// The "SMS Gateway for Android" cloud relay POSTs here for sms:received, sms:sent, sms:delivered,
// sms:failed and system:ping. Standalone function, one path segment.
//
// Uses Vercel's Web handler signature (export POST(request)) on purpose: the HMAC covers the EXACT
// bytes, and the classic (req, res) helpers buffer + JSON-parse the body before the handler runs,
// so the raw stream is already empty by then (code review, 11 Dec 2026). request.arrayBuffer()
// gives the untouched bytes. All logic lives in lib/smsPilot.js handleSmsWebhook (smoke-tested).

import { getClientWithTimezone } from '../lib/db.js';
import { handleSmsWebhook } from '../lib/smsPilot.js';

export async function POST(request) {
  let rawBody;
  try {
    rawBody = Buffer.from(await request.arrayBuffer());
  } catch (err) {
    console.error('sms webhook: failed to read body:', err.message);
    return Response.json({ error: 'Could not read request body' }, { status: 400 });
  }
  const { status, body } = await handleSmsWebhook({
    rawBody,
    signature: request.headers.get('x-signature'),
    timestamp: request.headers.get('x-timestamp'),
    getClient: getClientWithTimezone,
  });
  return Response.json(body, { status });
}

export function GET() {
  return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: 'POST' } });
}
