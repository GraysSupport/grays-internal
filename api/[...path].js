// /api/[...path].js
import { compare, hash } from 'bcryptjs';
import { getClientWithTimezone } from '../lib/db.js';
import { getRolesForUser, syncUserRoles, sanitizeRoles, primaryRole, legacyAccessFor, requireRoles } from '../lib/rbac.js';
import { listUsers, buildUserUpdate, registerUser } from '../lib/usersAdmin.js';
// Formerly standalone /api functions (workorder/delivery/collections/winnings),
// relocated under lib/handlers/ and routed here so they don't each consume one of the
// Vercel Hobby plan's 12 Serverless-Function slots. Their handler logic is unchanged;
// only the entrypoint moved. Same URLs (/api/workorder, …) — no front-end change.
import workorderHandler from '../lib/handlers/workorder.js';
import deliveryHandler from '../lib/handlers/delivery.js';
import collectionsHandler from '../lib/handlers/collections.js';
import winningsHandler from '../lib/handlers/winnings.js';
import leadsHandler from '../lib/handlers/leads.js';
import logisticsHandler from '../lib/handlers/logistics.js';
import integrationsHandler from '../lib/handlers/integrations.js';
import lotsHandler from '../lib/handlers/lots.js';
import evidenceHandler from '../lib/handlers/evidence.js';
import { handleDirector } from '../lib/director.js';
import { handleFreeWeights } from '../lib/freeWeights.js';
import { readCustomerPlace, customerPlaceReady, placeMismatch } from '../lib/customerPlace.js'; // P11
import { handleBrandNew } from '../lib/brandNew.js'; // P35
import { handleBackorders } from '../lib/backorders.js'; // P62
import { handleWarranty } from '../lib/warranty/index.js'; // W1
import { handleWarrantyCron } from '../lib/warranty/emails.js'; // W4
import { handleProducts } from '../lib/products.js'; // SEC1
import { handleAccessLog } from '../lib/accessLog.js'; // SEC1
import { buildJourney } from '../lib/customerJourney.js';
import { handleWebsiteStockCron } from '../lib/wooStockRetry.js';
import { handleWebsiteStock, handleWebsiteStockDrift } from '../lib/websiteStockView.js';
import { handleDeliveryQuote } from '../lib/handlers/deliveryQuote.js'; // P37b
import { handleSystem } from '../lib/systemInfo.js'; // P51
import { refuseWorkshop } from '../lib/workshopAccess.js';
import { isPodiumEnabled, podiumDisabled } from '../lib/featureFlags.js';
import { apiLoginGate, signLoginToken, refreshLogin } from '../lib/apiLogin.js';

/** Robust path segmentation that works on Vercel + Next.js local */
function segs(req) {
  try {
    const url = req.url || '';
    const pathOnly = url.split('?')[0] || '';
    const afterApi = pathOnly.replace(/^\/?api\/?/, '');
    const parts = afterApi.split('/').filter(Boolean);
    if (parts.length) return parts;
  } catch (_) {}
  // Fallback for Next.js catch-all (?path=...)
  const raw = req.query?.path;
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
}

function methodNotAllowed(res, allow) {
  res.setHeader('Allow', allow);
  // CHANGED: return JSON instead of plain text so clients can safely res.json()
  return res.status(405).json({ error: 'Method Not Allowed' });
}

export default async function handler(req, res) {
  const parts = segs(req);
  const [root, sub] = parts;
  try {
    // P7 + SEC1: workorder / delivery / customers / waitlist / lots, and since SEC1 (27 Nov 2026)
    // products / collections / users / access-log, need a valid login (the public
    // /scan lot lookup excepted). Refused here, before any database work.
    const login = apiLoginGate(root, req);
    if (!login.ok) return res.status(login.status).json({ error: login.error });

    switch (root) {
      case undefined:
        return res.status(200).json({ ok: true, message: 'API root' });

      // Primary routes + aliases so old front-end calls still work.
      // Pass the segments AFTER "customers" so /api/customers/:id/journey (F6) parses
      // (this catch-all otherwise only destructures [root, sub]).
      case 'customers':
      case 'customer':
        return handleCustomers(req, res, parts.slice(1));

      case 'products':
      case 'product':
        return handleProducts(req, res, sub, { getClient: getClientWithTimezone });

      case 'waitlist':
      case 'waitlists':
        return handleWaitlist(req, res, sub);

      case 'brands':
        return handleBrands(req, res);

      // Auth + legacy aliases
      case 'auth':
        return handleAuth(req, res, sub);
      case 'login':
        if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
        return handleAuth(req, res, 'login');
      case 'register':
      case 'signup':
        if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
        return handleAuth(req, res, 'register');
      case 'change-password':
        if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
        return handleAuth(req, res, 'change-password');

      // Admin
      case 'users':
        return handleUsers(req, res);

      case 'access-log':
        return handleAccessLog(req, res, { getClient: getClientWithTimezone });

      // Relocated standalone functions (delegate to the moved handlers verbatim).
      // These read req.method/req.query/req.body only, so routing through the
      // catch-all is behaviourally identical to their old standalone entrypoints.
      case 'workorder':
        return workorderHandler(req, res);
      // Lead funnel (F5). Pass the segments AFTER "leads" so /api/leads/:id/stage
      // reaches the handler as ['<id>','stage'] (this catch-all otherwise only
      // destructures [root, sub]). Handler is JWT-gated to sales/superadmin.
      // 28 Oct 2026: the lead funnel, its Awaiting-Workorder queue and the Integrations log
      // are Podium features — hidden until FEATURE_PODIUM=true (lib/featureFlags.js).
      case 'leads':
      case 'lead':
        if (!isPodiumEnabled()) return podiumDisabled(res);
        return leadsHandler(req, res, parts.slice(1));
      // Logistics work queues (F7b). Pass the segments AFTER "logistics"; the handler
      // also accepts ?resource= (the query form the front-end uses — safe under Vercel's
      // multi-segment routing). JWT-gated to logistics/superadmin.
      case 'logistics':
        // run-candidates (G8 temporary delivery run) is NOT Podium and stays available.
        if (!isPodiumEnabled() && (parts[1] || req.query?.resource || '').toString() === 'awaiting-workorder') {
          return podiumDisabled(res);
        }
        return logisticsHandler(req, res, parts.slice(1));
      // Integration observability (F10) — the superadmin read of integration_sync_log.
      // Same query-form convention as `logistics`. JWT-gated to superadmin.
      case 'integrations':
        if (!isPodiumEnabled()) return podiumDisabled(res);
        return integrationsHandler(req, res, parts.slice(1));
      case 'delivery':
        return deliveryHandler(req, res);
      case 'collections':
        return collectionsHandler(req, res);
      case 'winnings':
        return winningsHandler(req, res);
      case 'lots':
      case 'lot':
        return lotsHandler(req, res);
      // G18 dispatch evidence → SharePoint. Query-form routes (?resource=), token-gated.
      case 'evidence':
        return evidenceHandler(req, res);
      // G21 Brand New Free Weights stock. Query-form routes (?resource=), token-gated.
      case 'free-weights':
        return handleFreeWeightsRoute(req, res);
      // P62: backordered workorder items — waiting list + where units came from (read-only). One segment.
      case 'backorders':
        return handleBackorders(req, res, { getClient: getClientWithTimezone });
      // W4: daily retry of staff email alerts (Vercel Cron; carries CRON_SECRET, not a login).
      case 'warranty-cron':
        return handleWarrantyCron(req, res, { getClient: getClientWithTimezone });
      // W1: warranty tickets (office logins only). One segment, query-form resources.
      case 'warranty':
        return handleWarranty(req, res, { getClient: getClientWithTimezone });
      // P35: Brand New tab — supplier stock kept separate from warehouse stock. One segment.
      case 'brand-new':
        return handleBrandNew(req, res, { getClient: getClientWithTimezone });
      // G22 Director's View — superadmin only, read-only. Query-form routes (?resource=).
      case 'director':
        return handleDirectorRoute(req, res);
      // G25 increment 2: Vercel Cron (vercel.json) → daily website-stock retry. Not behind the
      // staff login — it carries its own CRON_SECRET and is refused without one. One path
      // segment on purpose: /api/a/b never reaches this function on Vercel (PR #130 Preview).
      case 'website-stock-cron':
        return handleWebsiteStockCron(req, res, { getClient: getClientWithTimezone });

      // G25c: Products "Website stock" column + drift report (read-only toward the website).
      // One-segment paths only — /api/a/b never reaches this catch-all on Vercel.
      case 'website-stock':
        return handleWebsiteStock(req, res, { getClient: getClientWithTimezone });
      case 'website-stock-drift':
        return handleWebsiteStockDrift(req, res, { getClient: getClientWithTimezone });

      // P37b delivery quote calculator — read-only, role-gated in the handler. One segment (?resource=).
      case 'delivery-quote':
        return handleDeliveryQuote(req, res, { getClient: getClientWithTimezone });

      // P51: superadmin "Database version · code expects" line on Settings. Read-only, one segment.
      case 'system':
        return handleSystem(req, res, { getClient: getClientWithTimezone });

      default:
        return res.status(404).json({ error: 'Not found' });
    }
  } catch (err) {
    console.error('API error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
}

/* ---------- CUSTOMERS ---------- */
// `rest` = path segments after "customers" (e.g. ['26'] or ['26','journey'] for F6).
async function handleCustomers(req, res, rest = []) {
  const [subId, subResource] = Array.isArray(rest) ? rest : [rest];

  // G17 (Nick, 19 Oct 2026): technicians, the workshop role and the WK kiosk don't see customer
  // details — every method, the journey included. Checked before anything else.
  const gateClient = await getClientWithTimezone();
  try {
    if (await refuseWorkshop(req, res, gateClient, 'Customer details are not available to workshop logins')) return;
  } finally {
    gateClient.release();
  }

  // P47 (owner approved 16 Dec 2026): may the "+ Add Customer" popup show state + postcode yet?
  // Read-only, one segment (GET /api/customers?resource=place-ready → { ready }); true once
  // database update 0027 is in. Same login + workshop gate as every other customer call.
  if (String(req.query?.resource || '') === 'place-ready') {
    if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
    const pc = await getClientWithTimezone();
    try {
      return res.status(200).json({ ready: await customerPlaceReady(pc) });
    } finally {
      pc.release();
    }
  }

  // F6 — Customer-360 unified journey. Reachable as BOTH the REST path
  // (GET /api/customers/:id/journey) and the query form the rest of the app uses
  // (GET /api/customers?id=:id&resource=journey) — the query form is the proven-safe
  // convention across this app (edit page, workorder modal, inbox all use ?id=), so the
  // front-end calls that and we don't depend on 3-segment path routing on Vercel.
  // Merges lead_stage_log ∪ workorder_logs (+ delivery records) into one timeline.
  // Read-only; sits in the general customers area (same access level as the other
  // customer reads — F9 will formalise nav gating). No message bodies touched (P1 n/a).
  const wantsJourney = subResource === 'journey' || String(req.query?.resource || '') === 'journey';
  if (wantsJourney) {
    if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
    const cid = subId ?? req.query?.id;
    if (!cid) return res.status(400).json({ error: 'Missing customer ID' });
    const result = await buildJourney(cid);
    if (!result) return res.status(404).json({ error: 'Customer not found' });
    return res.status(200).json(result);
  }

  const client = await getClientWithTimezone();
  try {
    const { method, query, body } = req;
    const id = subId ?? query.id;

    if (method === 'GET') {
      if (id) {
        const r = await client.query('SELECT * FROM customers WHERE id = $1', [id]);
        if (!r.rows.length) return res.status(404).json({ error: 'Customer not found' });
        return res.status(200).json(r.rows[0]);
      }
      const r = await client.query('SELECT * FROM customers ORDER BY id ASC');
      return res.status(200).json(r.rows);
    }

    // P11: optional state + postcode (validated; only written once migration 0027 exists).
    let place = { sent: false };
    if (method === 'POST' || method === 'PUT') {
      try { place = readCustomerPlace(body); }
      catch (e) { return res.status(400).json({ error: e.message }); }
      if (place.sent) {
        const ready = await customerPlaceReady(client);
        if (!ready) {
          if (place.state || place.postcode) return res.status(409).json({ error: 'Customer state and postcode need database update 0027, which has not been applied yet' });
          place = { sent: false };
        } else {
          const mismatch = await placeMismatch(client, place);
          if (mismatch) return res.status(400).json({ error: mismatch });
        }
      }
    }

    if (method === 'POST') {
      const { name, email, phone, address, notes, customer_type } = body;
      if (!name || !email) return res.status(400).json({ error: 'Name and email are required' });
      // Individual/Business (G1). Required on create — default Individual for the common case.
      const type = customer_type === 'Business' ? 'Business' : 'Individual';
      const r = place.sent
        ? await client.query(
          `INSERT INTO customers (name, email, phone, address, notes, customer_type, state, postcode)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [name, email, phone || null, address || '', notes || null, type, place.state, place.postcode]
        )
        : await client.query(
          `INSERT INTO customers (name, email, phone, address, notes, customer_type)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
          [name, email, phone || null, address || '', notes || null, type]
        );
      return res.status(201).json(r.rows[0]);
    }

    if (method === 'PUT') {
      if (!id) return res.status(400).json({ error: 'Missing customer ID' });
      const { name, email, phone, address, notes, customer_type } = body;
      // Only accept the two valid values; anything else keeps the existing type (non-clobbering).
      const type = (customer_type === 'Individual' || customer_type === 'Business') ? customer_type : null;
      const r = await client.query(
        `UPDATE customers
           SET name=$1, email=$2, phone=$3, address=$4, notes=$5,
               customer_type=COALESCE($6, customer_type)${place.sent ? ', state=$8, postcode=$9' : ''}
         WHERE id=$7 RETURNING *`,
        [name, email, phone || null, address || '', notes || null, type, id, ...(place.sent ? [place.state, place.postcode] : [])]
      );
      if (!r.rowCount) return res.status(404).json({ error: 'Customer not found' });
      return res.status(200).json(r.rows[0]);
    }

    return methodNotAllowed(res, ['GET', 'POST', 'PUT']);
  } finally {
    client.release();
  }
}

/* ---------- PRODUCTS ---------- */
// SEC1 (27 Nov 2026): moved to lib/products.js — cost now decided from the signed login.

/* ---------- FREE WEIGHTS (G21) ---------- */
async function handleFreeWeightsRoute(req, res) {
  const client = await getClientWithTimezone();
  try {
    return await handleFreeWeights(req, res, client);
  } finally {
    client.release();
  }
}

/* ---------- DIRECTOR'S VIEW (G22) ---------- */
async function handleDirectorRoute(req, res) {
  // Refuse before taking a pooled connection; handleDirector checks again (it is the authority).
  const gate = requireRoles(req, ['superadmin']);
  if (!gate.ok) return res.status(gate.status).json({ error: gate.error });
  const client = await getClientWithTimezone();
  try {
    return await handleDirector(req, res, client);
  } finally {
    client.release();
  }
}

/* ---------- BRANDS ---------- */
async function handleBrands(req, res) {
  if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);
  const client = await getClientWithTimezone();
  try {
    const r = await client.query('SELECT brand_id, brand_name FROM brand');
    return res.status(200).json(r.rows);
  } finally {
    client.release();
  }
}

/* ---------- WAITLIST ---------- */
async function handleWaitlist(req, res, subId) {
  const client = await getClientWithTimezone();
  try {
    // G17: waitlist rows carry the customer's email + phone — not for workshop logins.
    if (await refuseWorkshop(req, res, client, 'The waitlist is not available to workshop logins')) return;
    const { method, query, body } = req;
    const id = subId ?? query.id;

    if (method === 'GET') {
      if (id) {
        const r = await client.query('SELECT * FROM waitlist WHERE waitlist_id = $1', [id]);
        if (!r.rows.length) return res.status(404).json({ error: 'Waitlist not found' });
        return res.status(200).json(r.rows[0]);
      }
      const r = await client.query(`
        SELECT
          w.waitlist_id,
          w.customer_id,
          w.product_sku,
          w.salesperson,
          w.status,
          w.notes,
          w.waitlisted,
          c.name  AS customer_name,
          c.email AS customer_email,
          c.phone AS customer_phone,
          p.name  AS product_name,
          p.stock,
          uc.coming_in_date,
          uc.coming_in_collection,
          uc.coming_in_status
        FROM waitlist w
        JOIN customers c ON w.customer_id = c.id
        JOIN product   p ON w.product_sku = p.sku
        LEFT JOIN LATERAL (
          SELECT
            col.collection_date AS coming_in_date,
            col.name            AS coming_in_collection,
            col.status          AS coming_in_status
          FROM collection_items ci
          JOIN collections col ON col.id = ci.collection_id
          WHERE ci.product_sku = w.product_sku
            AND col.status != 'Completed'
            AND col.collection_date > CURRENT_DATE
          ORDER BY col.collection_date ASC NULLS LAST
          LIMIT 1
        ) uc ON true
        /* If you want ALL statuses in analytics, remove the WHERE filter entirely */
        WHERE w.status IN ('Active', 'Notified')
        ORDER BY p.stock DESC NULLS LAST, w.waitlisted ASC
      `);
      return res.status(200).json(r.rows);
    }

    if (method === 'POST') {
      // VALIDATE required fields so we never insert NULLs
      const { customer_id, product_sku, staff_id, status = 'Active', notes = '' } = body || {};
      if (!customer_id || !product_sku) {
        return res.status(400).json({ error: 'customer_id and product_sku are required' });
      }
      await client.query(
        `INSERT INTO waitlist (customer_id, product_sku, salesperson, status, notes, waitlisted)
         VALUES ($1,$2,$3,$4,$5,NOW())`,
        [customer_id, product_sku, staff_id ?? null, status, notes]
      );
      return res.status(201).json({ message: 'Waitlist created' });
    }

    if (method === 'PUT') {
      // PARTIAL UPDATE: merge with existing row so missing fields aren’t nulled
      if (!id) return res.status(400).json({ error: 'Missing waitlist_id' });

      const existing = await client.query(
        'SELECT customer_id, product_sku, salesperson, status, notes FROM waitlist WHERE waitlist_id = $1',
        [id]
      );
      if (!existing.rowCount) return res.status(404).json({ error: 'Waitlist not found' });
      const row = existing.rows[0];

      const merged = {
        customer_id: body?.customer_id ?? row.customer_id,
        product_sku: body?.product_sku ?? row.product_sku,
        salesperson: (body?.staff_id ?? body?.salesperson) ?? row.salesperson,
        status: body?.status ?? row.status,
        notes: body?.notes ?? row.notes,
      };

      // guard again in case someone tries to null them explicitly
      if (!merged.customer_id || !merged.product_sku) {
        return res.status(400).json({ error: 'customer_id and product_sku cannot be null' });
      }

      await client.query(
        `UPDATE waitlist
           SET customer_id=$1, product_sku=$2, salesperson=$3, status=$4, notes=$5
         WHERE waitlist_id=$6`,
        [merged.customer_id, merged.product_sku, merged.salesperson, merged.status, merged.notes, id]
      );
      return res.status(200).json({ message: 'Waitlist updated' });
    }

    if (method === 'DELETE') {
      if (!id) return res.status(400).json({ error: 'Missing waitlist_id' });
      await client.query('DELETE FROM waitlist WHERE waitlist_id = $1', [id]);
      return res.status(204).end();
    }

    return methodNotAllowed(res, ['GET', 'POST', 'PUT', 'DELETE']);
  } finally {
    client.release();
  }
}

/* ---------- AUTH ---------- */
async function handleAuth(req, res, action) {
  const client = await getClientWithTimezone();
  try {
    if (action === 'login') {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
      const { email, password } = req.body;
      const r = await client.query('SELECT * FROM users WHERE email = $1', [email]);
      if (!r.rows.length) return res.status(401).json({ error: 'User not found' });
      const user = r.rows[0];
      const ok = await compare(password, user.password);
      if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

      // F0b: load the full multi-role set (falls back to [access] if user_roles
      // is absent). Carry it in the JWT so the server can authorize on it later.
      const roles = await getRolesForUser(client, user.id, user.access);

      // P7: 1 h, except the WK workshop kiosk (one shift, 12 h) — lib/apiLogin.js.
      const token = signLoginToken({ id: user.id, email: user.email, roles });

      await client.query(
        'INSERT INTO access_log (user_id, description) VALUES ($1,$2)',
        [user.id, 'User logged in']
      );

      return res.status(200).json({
        message: 'Login successful',
        token,
        id: user.id,
        name: user.name,
        email: user.email,
        access: user.access, // primary role, unchanged (backward-compat)
        roles,               // F0b: full role set
      });
    }

    // P7: renew a live login while someone is working (the WK kiosk does not renew).
    if (action === 'refresh') {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
      const out = await refreshLogin(req, client);
      return res.status(out.status).json(out.body);
    }

    if (action === 'register') {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);

      // F9: creating a user (and choosing its roles) is a superadmin action. Server-
      // authoritative — without this an unauthenticated caller could POST themselves a
      // superadmin account, which would make every other role gate decorative.
      const gate = requireRoles(req, ['superadmin']);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error });

      // G6: validation, the enum-safe users.access value and the role write live in
      // lib/usersAdmin.js registerUser (tested offline by scripts/ops-create-user-smoke.mjs).
      const out = await registerUser(client, req.body, gate.auth.id, { hash });
      return res.status(out.status).json(out.body);
    }

    if (action === 'change-password') {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
      const { email, oldPassword, newPassword } = req.body;

      const r = await client.query('SELECT * FROM users WHERE email = $1', [email]);
      if (!r.rows.length) return res.status(404).json({ error: 'User not found' });
      const user = r.rows[0];

      const ok = await compare(oldPassword, user.password);
      if (!ok) return res.status(401).json({ error: 'Incorrect old password' });

      const hashed = await hash(newPassword, 10);
      await client.query('UPDATE users SET password = $1 WHERE email = $2', [hashed, email]);

      await client.query(
        'INSERT INTO access_log (user_id, description) VALUES ($1,$2)',
        [user.id, 'User changed password']
      );

      return res.status(200).json({ message: 'Password updated successfully' });
    }

    return res.status(404).json({ error: 'Auth path not found' });
  } finally {
    client.release();
  }
}

/**
 * F9 lockout guard: would removing superadmin from (or deleting) user `id` leave the
 * portal with NO superadmin at all? That state is unrecoverable through the UI — user
 * administration is superadmin-gated, so nobody could ever grant it back without direct
 * SQL. Uses users.access (always populated; primaryRole puts superadmin first, so any
 * superadmin-holder mirrors to access='superadmin') rather than user_roles, so it also
 * works on a DB that hasn't run the F0 migration.
 */
async function wouldOrphanSuperadmin(client, id) {
  const target = await client.query('SELECT access FROM users WHERE id = $1', [id]);
  if (!target.rowCount || target.rows[0].access !== 'superadmin') return false;
  const others = await client.query(
    `SELECT count(*)::int AS n FROM users WHERE access = 'superadmin' AND id <> $1`,
    [id]
  );
  return others.rows[0].n === 0;
}

/* ---------- USERS ---------- */
async function handleUsers(req, res) {
  const client = await getClientWithTimezone();
  try {
    const { method, body } = req;

    if (method === 'GET') {
      // P28 (SEC1 review): a superadmin gets the full admin list (F0b roles, F23 usersSelectList
      // allow-list, never the password hash); everyone else id + name only, for the salesperson /
      // technician dropdowns. See lib/usersAdmin.js listUsers.
      const out = await listUsers(req, client);
      return res.status(out.status).json(out.body);
    }

    if (method === 'PUT') {
      // F9: editing a user's roles is a superadmin action (see the register gate).
      const gate = requireRoles(req, ['superadmin']);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error });

      const { id, name, email, password, access } = body;
      if (!id) return res.status(400).json({ error: 'User ID is required' });
      // F0b: role set from the multi-select; users.access mirrors the primary role.
      let roles = sanitizeRoles(body.roles);
      if (!roles.length && access) roles = sanitizeRoles([access]);
      if (!roles.length) roles = ['staff'];
      const primary = primaryRole(roles);

      // F9: never demote the last superadmin — including yourself. The UI renders role
      // checkboxes for every row, so this is one click away, and the current JWT keeps
      // working for up to an hour afterwards, hiding the damage until the next login.
      if (primary !== 'superadmin' && (await wouldOrphanSuperadmin(client, id))) {
        return res.status(409).json({
          error: 'Cannot remove the last superadmin — grant superadmin to another user first',
        });
      }

      // F23: the list no longer returns the password hash, so the admin page's edit no
      // longer round-trips it. buildUserUpdate preserves the existing password when none is
      // supplied (no lockout on a name/role edit) and hashes a genuinely new one (the raw
      // write this replaced would have stored plaintext and broken login).
      // G6: users.access is an enum without logistics/sales/workshop — write the enum-safe
      // value (the full set still goes to user_roles below).
      const upd = await buildUserUpdate({ id, name, email, primary: legacyAccessFor(roles), password }, { hash });
      await client.query(upd.text, upd.params);
      await syncUserRoles(client, id, roles, gate.auth.id); // F9: granted_by = the acting admin
      return res.status(200).json({ message: 'User updated successfully', roles });
    }

    if (method === 'DELETE') {
      // F9: deleting a user is a superadmin action.
      const gate = requireRoles(req, ['superadmin']);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error });

      const { id } = body;
      if (!id) return res.status(400).json({ error: 'User ID is required' });

      // F9: same lockout guard as the demotion path (see wouldOrphanSuperadmin).
      if (await wouldOrphanSuperadmin(client, id)) {
        return res.status(409).json({
          error: 'Cannot delete the last superadmin — grant superadmin to another user first',
        });
      }

      await client.query('DELETE FROM users WHERE id = $1', [id]);
      return res.status(200).json({ message: 'User deleted successfully' });
    }

    return methodNotAllowed(res, ['GET', 'PUT', 'DELETE']);
  } finally {
    client.release();
  }
}

/* ---------- ACCESS LOG ---------- */
// SEC1 (27 Nov 2026): moved to lib/accessLog.js — recorded under the signed user id.
