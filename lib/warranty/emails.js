// lib/warranty/emails.js — W4 (owner, 23 Dec 2026): tell a staff member a ticket was assigned to them.
//
// Queued in the same transaction as the assignment, sent after the commit through Microsoft 365 as ONE mailbox.
// A failed email never affects the save; the daily job (/api/warranty-cron) tries it again, up to 5 times.
// Staff only: customers are never emailed, and the email carries no customer contact details.
//
// Off unless ALL are true: WARRANTY_EMAILS=true, MS_ALERT_MAILBOX set, Microsoft login set, and this is not a
// Vercel Preview. While off nothing is queued, so switching on never sends a backlog.
import { createGraph, graphConfig } from '../msgraph.js';
import { cronGate } from '../cronAuth.js';
import { ticketNumber } from './rules.js';

const MAX_ATTEMPTS = 5;
const MAX_AGE = `INTERVAL '6 days'`; // older than this is no longer news
const TIMEOUT_MS = 4000;              // per call to Microsoft
const val = (env, k) => String(env?.[k] ?? '').trim();

/** Why alerts are off, in plain English, or '' when they are on. */
export function emailsOffBecause(env = process.env) {
  if (val(env, 'VERCEL_ENV') === 'preview') return 'Test copies of the portal never send email';
  const { tenant, clientId, secret } = graphConfig(env);
  if (!tenant || !clientId || !secret) return 'The Microsoft login (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET) is not set';
  if (!val(env, 'MS_ALERT_MAILBOX')) return 'MS_ALERT_MAILBOX is not set';
  if (val(env, 'WARRANTY_EMAILS').toLowerCase() !== 'true') return 'WARRANTY_EMAILS is not set to true';
  return '';
}

/** INSIDE the assigning transaction. Assigning a ticket to yourself emails you too (owner, 23 Dec 2026). */
export async function queueAssigned(client, { ticketId, assignedTo, userId, env = process.env }) {
  if (!assignedTo || emailsOffBecause(env)) return;
  // Only the newest assignment of a ticket is worth an email.
  await client.query(`/* w4:replace */ UPDATE warranty_ticket_emails SET status = 'dropped', last_error = 'Assigned again before it was sent' WHERE ticket_id = $1 AND status = 'waiting'`, [ticketId]);
  await client.query(`/* w4:queue */ INSERT INTO warranty_ticket_emails (ticket_id, to_user, assigned_by) VALUES ($1, $2, $3)`, [ticketId, assignedTo, String(userId || '').toUpperCase().slice(0, 2) || null]);
}

/** The email for one queued row. Plain text, so nothing typed on a ticket can act as markup. */
export function assignedEmail(row, env = process.env) {
  const number = ticketNumber(row.ticket_id);
  const base = (val(env, 'PORTAL_URL') || 'https://internal.graysfitness.com.au').replace(/\/+$/, '');
  const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  return {
    subject: `${row.priority === 'Normal' ? '' : `${row.priority}: `}${number} assigned to you: ${oneLine(row.title)}`,
    text: [`Hi ${oneLine(row.to_name)},`, '', row.assigned_by && row.assigned_by === row.to_user ? `You assigned warranty ticket ${number} to yourself.` : `${oneLine(row.by_name) || 'Someone'} assigned warranty ticket ${number} to you.`, '',
      `Issue: ${oneLine(row.title)}`, `Importance: ${row.priority}`, '', `Open the ticket: ${base}/warranty/${row.ticket_id}`, '', 'Sent automatically by the Grays portal.'].join('\n'),
  };
}

/** Send what is waiting (one ticket, or all). Best-effort: never throws. */
export async function sendQueued(client, { ticketId = null, env = process.env, graph, budgetMs = 8000 } = {}) {
  const out = { sent: 0, failed: 0, dropped: 0 };
  if (emailsOffBecause(env)) return out;
  const until = Date.now() + budgetMs;
  try {
    const { rows } = await client.query(
      `/* w4:waiting */ SELECT e.id, e.ticket_id, e.to_user, e.assigned_by, t.title, t.priority, u.email, u.name AS to_name, b.name AS by_name,
              (t.status <> 'Resolved' AND t.assigned_to = e.to_user AND e.created_at > now() - ${MAX_AGE}) AS still_true
         FROM warranty_ticket_emails e JOIN warranty_tickets t ON t.ticket_id = e.ticket_id
         JOIN users u ON u.id = e.to_user LEFT JOIN users b ON b.id = e.assigned_by
        WHERE e.status = 'waiting' AND ($1::int IS NULL OR e.ticket_id = $1) AND (e.tried_at IS NULL OR e.tried_at < now() - INTERVAL '1 hour') ORDER BY e.id LIMIT 50`,
      [ticketId]
    );
    if (!rows.length) return out;
    const g = graph || createGraph({ env, timeoutMs: TIMEOUT_MS });
    for (const row of rows) {
      if (Date.now() >= until) break;
      // Claimed first, so a save and the daily job never send the same one twice.
      const mine = await client.query(`/* w4:claim */ UPDATE warranty_ticket_emails SET status = 'sending', attempts = attempts + 1, tried_at = now() WHERE id = $1 AND status = 'waiting' RETURNING attempts`, [row.id]);
      if (!mine.rowCount) continue;
      const done = (status, error = null) => client.query(`/* w4:done */ UPDATE warranty_ticket_emails SET status = $2, last_error = $3 WHERE id = $1`, [row.id, status, error]);
      if (!row.still_true || !row.email) { await done('dropped', row.email ? 'No longer assigned to them, or too old' : 'No email address'); out.dropped += 1; continue; }
      try {
        const mail = assignedEmail(row, env);
        await g.sendMail(val(env, 'MS_ALERT_MAILBOX'), { to: row.email, ...mail });
      } catch (err) {
        if (err?.maybeSent) { await done('sent', 'Microsoft was slow to answer, so it was not sent again'); out.sent += 1; continue; }
        await done(mine.rows[0].attempts >= MAX_ATTEMPTS ? 'failed' : 'waiting', String(err?.message || err).slice(0, 500));
        out.failed += 1;
        continue;
      }
      out.sent += 1;
      // Apart from the send: if only this fails, the row stays 'sending' rather than going out twice at once.
      await done('sent');
    }
  } catch (err) {
    console.error('warranty emails:', err?.message);
  }
  return out;
}

/** Superadmin's "Send me a test": tries the mailbox now and says exactly what Microsoft answered. */
export async function sendTest(client, { userId, env = process.env, graph }) {
  const off = emailsOffBecause(env);
  if (off) return { ok: false, error: `Email alerts are off: ${off}` };
  const u = (await client.query(`/* w4:me */ SELECT name, email FROM users WHERE id = $1`, [userId])).rows[0];
  if (!u?.email) return { ok: false, error: 'Your login has no email address' };
  try {
    await (graph || createGraph({ env, timeoutMs: 15000 })).sendMail(val(env, 'MS_ALERT_MAILBOX'), { to: u.email, subject: 'Grays portal: email alerts are working', text: `Hi ${u.name},\n\nThis is the test you asked for. Warranty ticket alerts will come from this address.` });
    return { ok: true, to: u.email };
  } catch (err) {
    return { ok: false, error: `Microsoft refused it: ${err?.message || 'unknown error'}` };
  }
}

/** GET /api/warranty-cron — Vercel Cron, daily. Refused without CRON_SECRET. */
export async function handleWarrantyCron(req, res, { getClient, env = process.env }) {
  const gate = cronGate(req, env);
  if (!gate.ok) return res.status(gate.status).json({ error: gate.error });
  const client = await getClient();
  try {
    const ready = await client.query(`/* w1:ready */ SELECT to_regclass('public.warranty_ticket_emails') IS NOT NULL AS ready`);
    if (ready.rows?.[0]?.ready !== true) return res.status(200).json({ ready: false });
    // One cut off mid-send (over an hour ago) goes back in the queue: a repeat email beats a lost one.
    await client.query(`/* w4:stuck */ UPDATE warranty_ticket_emails SET status = 'waiting' WHERE status = 'sending' AND tried_at < now() - INTERVAL '1 hour'`);
    return res.status(200).json(await sendQueued(client, { env, budgetMs: 40000 }));
  } finally {
    client.release();
  }
}
