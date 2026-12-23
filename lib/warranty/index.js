// lib/warranty/index.js — /api/warranty (W1, owner 23 Dec 2026). Office logins only; workshop logins never.
//
//   GET   ?resource=counts | people | list&view=&q= | ticket&id= | find-order&q= | order&workorder_id= | for-workorder&workorder_id=
//   POST  ?resource=ticket            create
//   POST  ?resource=note&id=          { kind: note|call|email, text }
//   PATCH ?resource=ticket&id=        { changes, expected, items }
//   GET / POST ?resource=email        superadmin: are staff alerts on? / send me a test
//
// Before migration 0030 reads answer { ready: false } and saves 409.
import { getAuthUser, isSuperadmin } from '../rbac.js';
import { isWorkshopRestricted } from '../workshopAccess.js';
import { TicketRefused } from './rules.js';
import * as T from './tickets.js';
import { emailsOffBecause, sendQueued, sendTest } from './emails.js';

/** The change is committed: from here nothing may be reported as "not saved". */
async function saved(res, client, id, { status = 200, existing = false, send } = {}) {
  let ticket = null;
  try {
    ticket = await T.getTicket(client, id);
    if (send) await send(id);
  } catch (err) { console.error('warranty: saved, but could not re-read:', err?.message); }
  return res.status(status).json({ ticket_id: Number(id), ticket, ...(existing ? { existing: true } : {}) });
}

export async function handleWarranty(req, res, { getClient, env = process.env, graph }) {
  const auth = getAuthUser(req);
  if (!auth || !auth.id) return res.status(401).json({ error: 'Please sign in again' });
  if (isWorkshopRestricted(auth)) return res.status(403).json({ error: 'Warranty tickets are not available to workshop logins' });

  const { method } = req;
  const q = req.query || {};
  const resource = String(q.resource || '');
  const who = { userId: auth.id, env };
  const client = await getClient();
  const send = (id) => sendQueued(client, { ticketId: Number(id), env, graph });
  try {
    if (!(await T.warrantyReady(client))) {
      if (method === 'GET') return res.status(200).json({ ready: false });
      return res.status(409).json({ error: 'Warranty tickets need database update 0030, which has not been applied yet' });
    }
    if (resource === 'email') {
      if (!isSuperadmin(auth.roles)) return res.status(403).json({ error: 'Only a superadmin can check email alerts' });
      if (method === 'GET') return res.status(200).json({ ready: true, off_because: emailsOffBecause(env) });
      if (method === 'POST') { const r = await sendTest(client, { userId: auth.id, env, graph }); return res.status(r.ok ? 200 : 409).json(r); }
    }
    if (method === 'GET') {
      switch (resource) {
        case 'counts': return res.status(200).json({ ready: true, ...(await T.counts(client, auth.id)) });
        case 'people': return res.status(200).json({ ready: true, people: await T.listPeople(client) });
        case 'list': return res.status(200).json({ ready: true, ...(await T.listTickets(client, { view: String(q.view || 'mine'), q: q.q, ...who })) });
        case 'find-order': return res.status(200).json({ ready: true, orders: await T.findOrders(client, q.q) });
        case 'for-workorder': return res.status(200).json({ ready: true, tickets: await T.ticketsForWorkorder(client, q.workorder_id) });
        case 'order': {
          const order = await T.loadOrder(client, q.workorder_id);
          return order ? res.status(200).json({ ready: true, order }) : res.status(404).json({ error: 'Workorder not found' });
        }
        case 'ticket': {
          const ticket = await T.getTicket(client, q.id);
          return ticket ? res.status(200).json({ ready: true, ticket }) : res.status(404).json({ error: 'Ticket not found' });
        }
        default: return res.status(400).json({ error: 'Unknown warranty request' });
      }
    }
    if (method === 'POST' && resource === 'ticket') {
      const { id, existing } = await T.createTicket(client, req.body, who);
      return await saved(res, client, id, { status: existing ? 200 : 201, existing, send });
    }
    if (method === 'POST' && resource === 'note') {
      await T.addNote(client, q.id, req.body, who);
      return await saved(res, client, q.id, { status: 201 });
    }
    if (method === 'PATCH' && resource === 'ticket') {
      await T.updateTicket(client, q.id, req.body, who);
      return await saved(res, client, q.id, { send });
    }
    res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    if (err instanceof TicketRefused) {
      // Someone else changed it: send what it looks like now, so the page can show it beside what was typed.
      const latest = err.status === 409 && method === 'PATCH' ? await T.getTicket(client, q.id).catch(() => null) : null;
      return res.status(err.status).json({ error: err.message, ...(err.missing ? { missing: err.missing } : {}), ...(latest ? { ticket: latest, clash: err.clash || [] } : {}) });
    }
    console.error('warranty error:', err);
    return res.status(500).json({ error: 'Something went wrong. Nothing was saved' });
  } finally {
    client.release();
  }
}
