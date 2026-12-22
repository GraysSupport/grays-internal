// lib/warranty/index.js — /api/warranty (W1, owner 23 Dec 2026). Office logins only; workshop logins never.
//
//   GET   ?resource=counts | people | list&view=&q= | ticket&id= | find-order&q= | order&workorder_id= | for-workorder&workorder_id=
//   POST  ?resource=ticket            create
//   POST  ?resource=note&id=          { kind: note|call|email, text }
//   PATCH ?resource=ticket&id=        { version, changes, items }
//   GET / POST ?resource=email        superadmin: are staff alerts on? / send me a test
//
// Before migration 0030 reads answer { ready: false } and saves 409.
import { getAuthUser, isSuperadmin } from '../rbac.js';
import { isWorkshopRestricted } from '../workshopAccess.js';
import { TicketRefused } from './rules.js';
import * as T from './tickets.js';
import { emailsOffBecause, sendQueued, sendTest } from './emails.js';

export async function handleWarranty(req, res, { getClient, env = process.env, graph }) {
  const auth = getAuthUser(req);
  if (!auth || !auth.id) return res.status(401).json({ error: 'Please sign in again' });
  if (isWorkshopRestricted(auth)) return res.status(403).json({ error: 'Warranty tickets are not available to workshop logins' });

  const { method } = req;
  const q = req.query || {};
  const resource = String(q.resource || '');
  const who = { userId: auth.id, env };
  const client = await getClient();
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
      const id = await T.createTicket(client, req.body, who);
      await sendQueued(client, { ticketId: id, env, graph });
      return res.status(201).json({ ticket: await T.getTicket(client, id) });
    }
    if (method === 'POST' && resource === 'note') {
      await T.addNote(client, q.id, req.body, who);
      return res.status(201).json({ ticket: await T.getTicket(client, q.id) });
    }
    if (method === 'PATCH' && resource === 'ticket') {
      await T.updateTicket(client, q.id, req.body, who);
      await sendQueued(client, { ticketId: Number(q.id), env, graph });
      return res.status(200).json({ ticket: await T.getTicket(client, q.id) });
    }
    res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    if (err instanceof TicketRefused) return res.status(err.status).json({ error: err.message, ...(err.missing ? { missing: err.missing } : {}) });
    console.error('warranty error:', err);
    return res.status(500).json({ error: 'Something went wrong. Nothing was saved' });
  } finally {
    client.release();
  }
}
