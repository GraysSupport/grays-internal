// lib/smsInbox.js — S3 (owner, interactive 21 Dec 2026): work a texting conversation as a team.
// Assign it, close / reopen it, link it to a portal customer, and show who did what as grey lines
// in the thread. Builds on the S1/S2 pilot (lib/smsPilot.js, migration 0022); needs 0028_sms_inbox.
//
// Before 0028 is applied (42703 / 42P01) the list falls back to the pilot's list (inboxReady: false)
// and the action buttons answer 409 INBOX_NOT_READY, so nothing breaks on a database a step behind.
//
// The pilot's guard rails are unchanged: every route is superadmin-only on the server (handleSmsApi
// gates before calling in here), and "who can be assigned" = the people who can open Texting.

export const INBOX_VIEWS = ['open', 'mine', 'closed', 'all'];
export const ACTION_RESOURCES = ['assign', 'close', 'reopen', 'link-customer'];
const NOT_READY = { error: 'The texting inbox needs database update 0028 first', code: 'INBOX_NOT_READY' };
// "Can open Texting" exactly as login works it out (lib/rbac.js getRolesForUser): the user_roles rows
// if there are any, otherwise users.access. WB is the 'Website' system salesperson (web orders) — a
// superadmin row, but not a person.
const IS_SUPERADMIN_SQL = `u.id <> 'WB' AND (
  EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role = 'superadmin')
  OR (NOT EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id) AND u.access::text = 'superadmin'))`;

export function isMissingSchema(err) {
  return err?.code === '42703' || err?.code === '42P01';
}

export function normaliseView(v) {
  const s = String(v || '').toLowerCase();
  return INBOX_VIEWS.includes(s) ? s : 'open';
}

/** Digits of a typed query that looks like a phone number (6+ digits, only phone punctuation), else null. */
export function phoneQueryDigits(q) {
  const s = String(q || '').trim();
  if (!/^[\d\s+()-]+$/.test(s)) return null;
  const d = s.replace(/\D/g, '');
  return d.length >= 6 ? d : null;
}

/** Last 9 digits of a phone (how AU numbers line up whatever their prefix), or null if too short. */
export function phoneTail(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : null;
}

/** ILIKE pattern with the user's % and _ taken literally. */
export function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** The grey activity line shown in a thread. */
export function eventLine(e) {
  const who = e?.by_name || 'Someone';
  switch (e?.kind) {
    case 'assigned': return `${who} assigned this to ${e.detail || 'someone'}`;
    case 'unassigned': return `${who} unassigned this`;
    case 'closed': return `${who} closed this`;
    case 'reopened': return e.by_name ? `${e.by_name} reopened this` : `Reopened: ${e.detail || 'new activity'}`;
    case 'customer_linked': return `${who} linked this to customer ${e.detail || ''}`.trim();
    case 'customer_unlinked': return `${who} unlinked customer ${e.detail || ''}`.trim();
    default: return String(e?.kind || '');
  }
}

const LAST_MESSAGE_JOIN = `LEFT JOIN LATERAL (SELECT body, direction, status FROM sms_messages
                               WHERE conversation_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1) m ON TRUE`;

/** The pilot's list, used before 0028. */
async function legacyList(client) {
  const r = await client.query(
    `SELECT c.id, c.phone, c.display_name, c.opted_out_at, c.unread_count, c.last_message_at,
            m.body AS last_body, m.direction AS last_direction, m.status AS last_status
       FROM sms_conversations c
       ${LAST_MESSAGE_JOIN}
      ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC
      LIMIT 200`,
  );
  return r.rows;
}

/** { conversations, counts, view, inboxReady } for the list pane. */
export async function listConversations(client, { view, userId } = {}) {
  const v = normaliseView(view);
  try {
    const r = await client.query(
      `SELECT c.id, c.phone, c.display_name, c.opted_out_at, c.unread_count, c.last_message_at,
              c.status, c.assigned_to, u.name AS assigned_name, c.customer_id, cu.name AS customer_name,
              m.body AS last_body, m.direction AS last_direction, m.status AS last_status
         FROM sms_conversations c
         LEFT JOIN users u ON u.id = c.assigned_to
         LEFT JOIN customers cu ON cu.id = c.customer_id
         ${LAST_MESSAGE_JOIN}
        WHERE ($1::text = 'all'
           OR ($1::text = 'closed' AND c.status = 'closed')
           OR ($1::text = 'open' AND c.status = 'open')
           OR ($1::text = 'mine' AND c.status = 'open' AND c.assigned_to = $2::text))
        ORDER BY c.last_message_at DESC NULLS LAST, c.id DESC
        LIMIT 200`,
      [v, userId || ''],
    );
    const k = await client.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'open')::int AS open,
              COUNT(*) FILTER (WHERE status = 'open' AND assigned_to = $1::text)::int AS mine,
              COUNT(*) FILTER (WHERE status = 'closed')::int AS closed
         FROM sms_conversations`,
      [userId || ''],
    );
    return { conversations: r.rows, counts: k.rows[0] || { open: 0, mine: 0, closed: 0 }, view: v, inboxReady: true };
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
    return { conversations: await legacyList(client), counts: null, view: 'all', inboxReady: false };
  }
}

async function conversationRow(client, id) {
  const r = await client.query(
    `SELECT c.*, u.name AS assigned_name, cu.name AS customer_name
       FROM sms_conversations c
       LEFT JOIN users u ON u.id = c.assigned_to
       LEFT JOIN customers cu ON cu.id = c.customer_id
      WHERE c.id = $1`,
    [id],
  );
  return r.rows[0] || null;
}

/** { conversation, events, inboxReady } — the thread header + activity lines (null-safe before 0028). */
export async function conversationDetail(client, id) {
  try {
    const conversation = await conversationRow(client, id);
    const e = await client.query(
      `SELECT e.id, e.kind, e.detail, e.by_user, u.name AS by_name, e.created_at
         FROM sms_conversation_events e
         LEFT JOIN users u ON u.id = e.by_user
        WHERE e.conversation_id = $1
        ORDER BY e.created_at DESC, e.id DESC
        LIMIT 200`,
      [id],
    );
    // Newest 200 kept, shown oldest first.
    return { conversation, events: e.rows.slice().reverse(), inboxReady: true };
  } catch (err) {
    if (!isMissingSchema(err)) throw err;
    return { conversation: null, events: [], inboxReady: false };
  }
}

async function addEvent(client, conversationId, kind, detail, byUser) {
  await client.query(
    'INSERT INTO sms_conversation_events (conversation_id, kind, detail, by_user) VALUES ($1, $2, $3, $4)',
    [conversationId, kind, detail ?? null, byUser ?? null],
  );
}

/**
 * Reopen a closed conversation because something happened on it (a customer's reply: byUser null;
 * a staff send: byUser = them). Returns true if it was closed and is now open.
 *   savepoint: true  inside the webhook transaction. ANY error is rolled back to the savepoint and
 *                    logged, never thrown: an inbound text must never be lost because of S3
 *                    (e.g. a missing grant on sms_conversation_events) — code review, 21 Dec 2026.
 *   strict: true     the Reopen button, inside its own transaction: every error is thrown, so the
 *                    caller answers 409 / 500 instead of a silent 200 on an aborted transaction.
 *   neither          a staff send (autocommit): missing-schema (before 0028) is a no-op, the rest throw.
 */
export async function reopenOnActivity(client, conversationId, { byUser = null, reason = null, savepoint = false, strict = false } = {}) {
  if (savepoint) await client.query('SAVEPOINT sms_reopen');
  try {
    const r = await client.query(
      `UPDATE sms_conversations SET status = 'open', closed_at = NULL, closed_by = NULL
        WHERE id = $1 AND status = 'closed' RETURNING id`,
      [conversationId],
    );
    if (r.rows.length) await addEvent(client, conversationId, 'reopened', reason, byUser);
    if (savepoint) await client.query('RELEASE SAVEPOINT sms_reopen');
    return r.rows.length > 0;
  } catch (err) {
    if (savepoint) {
      await client.query('ROLLBACK TO SAVEPOINT sms_reopen');
      if (!isMissingSchema(err)) console.error('sms inbox: reopen on a reply failed (text kept):', err.message);
      return false;
    }
    if (strict || !isMissingSchema(err)) throw err;
    return false;
  }
}

/** People who can be assigned: those who can open Texting (superadmins, either way of holding it), minus WB. */
export async function listStaff(client) {
  const r = await client.query(`SELECT u.id, u.name FROM users u WHERE ${IS_SUPERADMIN_SQL} ORDER BY u.name`);
  return r.rows;
}

/**
 * Customers to link: with no query, the ones whose phone ends in the same 9 digits as the
 * conversation's number; with a query of 2+ characters, a name / phone / email search. Max 10.
 */
export async function customerSearch(client, { conversationId, q }) {
  const query = String(q || '').trim();
  if (!query) {
    const c = await client.query('SELECT phone FROM sms_conversations WHERE id = $1', [conversationId]);
    const tail = phoneTail(c.rows[0]?.phone);
    if (!tail) return { by: 'phone', matches: [] };
    const r = await client.query(
      `SELECT id, name, phone, email FROM customers
        WHERE right(regexp_replace(COALESCE(phone, ''), '\\D', '', 'g'), 9) = $1
        ORDER BY id DESC LIMIT 10`,
      [tail],
    );
    return { by: 'phone', matches: r.rows };
  }
  if (query.length < 2) return { by: 'search', matches: [] };
  const digits = phoneQueryDigits(query);
  if (digits) {
    // A typed number matches however the phone was stored ("0412345678" finds "0412 345 678").
    const r = await client.query(
      `SELECT id, name, phone, email FROM customers
        WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') LIKE $1
        ORDER BY name LIMIT 10`,
      [`%${digits}%`],
    );
    return { by: 'search', matches: r.rows };
  }
  const r = await client.query(
    `SELECT id, name, phone, email FROM customers
      WHERE name ILIKE $1 OR phone ILIKE $1 OR email ILIKE $1
      ORDER BY name LIMIT 10`,
    [likePattern(query)],
  );
  return { by: 'search', matches: r.rows };
}

/**
 * POST assign {conversation_id, user_id|null} · close · reopen {conversation_id} ·
 * link-customer {conversation_id, customer_id|null}. Returns { status, body }. One transaction,
 * the conversation row locked, so two people clicking at once can't interleave.
 */
export async function handleInboxAction(client, resource, body, auth) {
  const b = body && typeof body === 'object' ? body : {};
  const id = Number.parseInt(String(b.conversation_id ?? ''), 10);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, body: { error: 'conversation_id must be a number' } };
  const me = auth?.id || null;

  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT id, status, assigned_to, customer_id FROM sms_conversations WHERE id = $1 FOR UPDATE', [id]);
    const cur = lock.rows[0];
    if (!cur) { await client.query('ROLLBACK'); return { status: 404, body: { error: 'Conversation not found' } }; }

    if (resource === 'assign') {
      const target = b.user_id == null || b.user_id === '' ? null : String(b.user_id).trim().toUpperCase();
      if (target !== (cur.assigned_to || null)) {
        if (target) {
          const u = await client.query(`SELECT u.id, u.name FROM users u WHERE u.id = $1 AND ${IS_SUPERADMIN_SQL}`, [target]);
          if (!u.rows.length) { await client.query('ROLLBACK'); return { status: 400, body: { error: 'Only people who can use Texting can be assigned' } }; }
          await client.query('UPDATE sms_conversations SET assigned_to = $2 WHERE id = $1', [id, target]);
          await addEvent(client, id, 'assigned', u.rows[0].name, me);
        } else {
          await client.query('UPDATE sms_conversations SET assigned_to = $2 WHERE id = $1', [id, null]);
          await addEvent(client, id, 'unassigned', null, me);
        }
      }
    } else if (resource === 'close') {
      if (cur.status !== 'closed') {
        await client.query(`UPDATE sms_conversations SET status = 'closed', closed_at = NOW(), closed_by = $2 WHERE id = $1`, [id, me]);
        await addEvent(client, id, 'closed', null, me);
      }
    } else if (resource === 'reopen') {
      await reopenOnActivity(client, id, { byUser: me, reason: null, strict: true });
    } else if (resource === 'link-customer') {
      const raw = b.customer_id;
      const target = raw == null || raw === '' ? null : Number.parseInt(String(raw), 10);
      if (target !== null && (!Number.isInteger(target) || target <= 0)) { await client.query('ROLLBACK'); return { status: 400, body: { error: 'customer_id must be a number' } }; }
      if (target !== (cur.customer_id ?? null)) {
        if (target) {
          const cu = await client.query('SELECT id, name FROM customers WHERE id = $1', [target]);
          if (!cu.rows.length) { await client.query('ROLLBACK'); return { status: 404, body: { error: 'Customer not found' } }; }
          await client.query('UPDATE sms_conversations SET customer_id = $2 WHERE id = $1', [id, target]);
          await addEvent(client, id, 'customer_linked', cu.rows[0].name, me);
        } else {
          const old = await client.query('SELECT id, name FROM customers WHERE id = $1', [cur.customer_id]);
          await client.query('UPDATE sms_conversations SET customer_id = $2 WHERE id = $1', [id, null]);
          await addEvent(client, id, 'customer_unlinked', old.rows[0]?.name || null, me);
        }
      }
    } else {
      await client.query('ROLLBACK');
      return { status: 404, body: { error: 'Unknown texting resource' } };
    }

    // Read the row inside the transaction, so nothing can fail after the change has committed.
    const conversation = await conversationRow(client, id);
    await client.query('COMMIT');
    return { status: 200, body: { conversation } };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (isMissingSchema(err)) return { status: 409, body: NOT_READY };
    throw err;
  }
}
