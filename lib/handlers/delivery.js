import { getClientWithTimezone } from '../db.js';
// F8b: the delivery-booked text is CONFIRMED BY A HUMAN (Nick, 17 Jul 2026) — booking
// returns a preview, and the SMS only goes when logistics explicitly confirms it via
// POST /api/delivery?resource=booking-sms. Nothing here sends automatically.
import {
  previewDeliveryBookedSms,
  notifyDeliveryBooked,
  declineDeliveryBookedSms,
} from '../deliveryNotify.js';
import { requireRoles, BOOKING_SMS_ROLES } from '../rbac.js';
import { resolveWorkshopActor, redactDelivery } from '../workshopAccess.js';
import { handleBoardNotes } from '../deliveryBoardNotes.js';
import { handleRunOrder } from '../deliveryRunOrder.js';
import { isPodiumEnabled, podiumDisabled } from '../featureFlags.js';
import { balanceOwing, owingMessage } from '../deliveryBalance.js'; // SEC1
import { normalisePostcode, postcodeColumns, placePostcodeMismatch, DELIVERY_PLACE_STATES } from '../deliveryPostcode.js'; // P41, P48
import { handleToBeBookedPopup } from '../toBeBookedPopup.js'; // P43

const CUSTOMER_COLLECT_ID = 15;

// Always clamp to 2 chars to satisfy varchar(2)
function twoCharId(x) {
  const s = (x == null ? '' : String(x)).trim().toUpperCase();
  return (s || 'NA').slice(0, 2);
}

async function logEvent(client, { workorder_id, workorder_items_id = null, event_type, user_id = 'NA' }) {
  if (!workorder_id) return; // only log when WO context is known
  await client.query(
    `INSERT INTO workorder_logs (workorder_id, workorder_items_id, event_type, user_id)
     VALUES ($1,$2,$3,$4)`,
    [workorder_id, workorder_items_id, event_type, twoCharId(user_id)]
  );
}

// deps.getClient lets an offline smoke inject a fake pg client (G17), as workorder.js does.
// The router calls handler(req, res), so the extra arguments default safely.
export default async function handler(req, res, sub = [], deps = {}) {
  const { method, query: { id, include_removalists }, body } = req;
  const client = await (deps.getClient || getClientWithTimezone)();
  let deadConnection; // P28 review: set when ROLLBACK itself fails — release(err) makes pg drop it

  try {
    // ---- G7: the shared notes panel on the To-Be-Booked tab ------------------------
    // GET/PUT /api/delivery?resource=board-notes — token-gated, see lib/deliveryBoardNotes.js.
    // Dispatched first so `resource` can't fall through to the ungated legacy routes below.
    if ((req.query?.resource || '') === 'board-notes') {
      return await handleBoardNotes(req, res, client);
    }

    // ---- P43: one-time "Recently completed — to be booked" popup (SA + logistics) ------
    // GET/POST /api/delivery?resource=to-be-booked-popup — token-gated, see lib/toBeBookedPopup.js.
    if ((req.query?.resource || '') === 'to-be-booked-popup') {
      return await handleToBeBookedPopup(req, res, client);
    }

    // ---- G9: stop order within a run (one carrier on one day) ----------------------
    // GET/PUT /api/delivery?resource=run-order — see lib/deliveryRunOrder.js.
    if ((req.query?.resource || '') === 'run-order') {
      return await handleRunOrder(req, res, client);
    }

    // ---- F8b: the delivery-booked text confirmation -------------------------------
    // POST /api/delivery?resource=booking-sms&id=<delivery_id>  { action: 'send'|'skip' }
    // Dispatched BEFORE the create path so `resource` can't fall through to it.
    //
    // Unlike the rest of this handler (legacy, ungated, identifies the actor from a body
    // field), this one REQUIRES a valid login token: it texts a customer, so the actor
    // must be real and attributable.
    //
    // ⛔ TEMPORARY LOCKDOWN — SUPERADMIN ONLY (Nick, 20 Jul 2026).
    // This was originally authentication-only: any logged-in staff member could send the
    // text. That was an acceptable trade while everything was mock-first — but on 20 Jul
    // we confirmed `PODIUM_MOCK=false` on Production with live Podium credentials, so
    // this endpoint now sends a REAL SMS to a REAL customer, using copy that has never
    // been signed off. Until that sign-off happens, only superadmin may send or decline.
    //
    // `skip` is gated too, not just `send`: it writes an audit row attributing the
    // decision to a person, so it is not a harmless read.
    //
    // TO LIFT: widen BOOKING_SMS_ROLES in lib/rbac.js (and the matching client list in
    // src/pages/delivery_operations/to-be-booked.js) once the SMS copy is approved and the
    // logistics role is actually assigned to the people who book deliveries.
    if ((req.query?.resource || '') === 'booking-sms') {
      if (method !== 'POST') {
        res.setHeader('Allow', ['POST']);
        return res.status(405).json({ error: 'Method not allowed for booking-sms' });
      }
      // 28 Oct 2026: no Podium text can be sent while FEATURE_PODIUM is off.
      if (!isPodiumEnabled()) return podiumDisabled(res);
      const gate = requireRoles(req, BOOKING_SMS_ROLES);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error });
      if (!id) return res.status(400).json({ error: 'Missing delivery_id' });

      const action = String(body?.action || '');
      if (action !== 'send' && action !== 'skip') {
        return res.status(400).json({ error: "action must be 'send' or 'skip'" });
      }

      if (action === 'skip') {
        const outcome = await declineDeliveryBookedSms(client, id, { actorId: gate.auth.id });
        return res.status(200).json({ message: 'No text sent', outcome });
      }

      const outcome = await notifyDeliveryBooked(client, id, { actorId: gate.auth.id });
      if (outcome.alreadySent) {
        return res.status(409).json({ error: 'That text has already been sent', outcome });
      }
      if (outcome.failed) {
        return res.status(502).json({ error: 'Podium would not accept the text — nothing was sent', outcome });
      }
      if (!outcome.notified) {
        return res.status(409).json({ error: 'The text could not be sent (delivery not booked, or no phone)', outcome });
      }
      return res.status(200).json({ message: 'Text sent', outcome });
    }

    // G17: technicians / workshop / the WK kiosk may look at deliveries without the money or
    // the customer's contact details, and may not create, edit or delete them.
    const workshop = await resolveWorkshopActor(req, client);
    if (workshop.restricted && method !== 'GET') {
      return res.status(403).json({ error: 'Workshop logins cannot change deliveries' });
    }

    if (method === 'GET') {
      // P48: the delivery postcode is shown next to the suburb. Before 0024 the field is left out entirely
      // (review M1: the screen then knows there is no postcode to show or send; 42703-safe).
      const pcSel = (await postcodeColumns(client)).delivery ? 'd.postcode,' : '';
      if (id) {
        // Single delivery with customer, removalist, and WO summary (items_text, outstanding_balance)
        const q = await client.query(
          `
          WITH wo_items AS (
            SELECT
              wi.workorder_id,
              COALESCE(
                string_agg(
                  (
                    wi.quantity::text || ' × ' ||
                    COALESCE(wi.custom_description, p.name, wi.product_id) ||
                    CASE
                      WHEN wi.condition IS NOT NULL THEN
                        ' (' || wi.condition::text || ')'
                      ELSE ''
                    END ||
                    -- P62 (to_jsonb: works before migration 0029 too)
                    CASE WHEN COALESCE((to_jsonb(wi)->>'backorder_qty')::numeric, 0) > 0 THEN ' [' || COALESCE((to_jsonb(wi)->>'backorder_qty')::numeric, 0)::float::text || ' ON BACKORDER]' ELSE '' END
                  )::text,
                  ', ' ORDER BY wi.workorder_items_id
                ) FILTER (WHERE wi.workorder_items_id IS NOT NULL AND wi.status <> 'Canceled'),
                '—'
              ) AS items_text
            FROM workorder_items wi
            LEFT JOIN product p ON p.sku = wi.product_id
            GROUP BY wi.workorder_id
          )
          SELECT
            d.delivery_id,
            d.invoice_id,
            d.customer_id,
            d.delivery_suburb,
            d.delivery_state,
            d.delivery_charged,
            d.delivery_quoted,
            d.removalist_id,
            to_char(d.delivery_date, 'YYYY-MM-DD') AS delivery_date,  -- ← force string
            d.delivery_status,
            d.notes,
            d.workorder_id,
            d.date_created,
            d.delivery_type,
            d.free_delivery,
            d.cash_to_removalist,
            d.installation_cost,
            ${pcSel}
            c.name  AS customer_name,
            c.email AS customer_email,
            c.phone AS customer_phone,
            r.name  AS removalist_name,
            w.outstanding_balance,
            i.items_text
          FROM delivery d
          JOIN customers c ON c.id = d.customer_id
          LEFT JOIN removalist r ON r.id = d.removalist_id
          LEFT JOIN workorder   w ON w.workorder_id = d.workorder_id
          LEFT JOIN wo_items    i ON i.workorder_id = d.workorder_id
          WHERE d.delivery_id = $1
          `,
          [id]
        );
        if (!q.rows.length) return res.status(404).json({ error: 'Delivery not found' });

        // optionally include removalists list
        if (include_removalists) {
          const rem = await client.query(`SELECT id, name FROM removalist ORDER BY name ASC`);
          return res.status(200).json({ delivery: workshop.restricted ? redactDelivery(q.rows[0]) : q.rows[0], removalists: rem.rows });
        }

        return res.status(200).json(workshop.restricted ? redactDelivery(q.rows[0]) : q.rows[0]);
      }

      // List deliveries (newest first) with customer, removalist, and WO summary
      const list = await client.query(
        `
        WITH wo_items AS (
          SELECT
            wi.workorder_id,
            COALESCE(
              string_agg(
                (
                  wi.quantity::text || ' × ' ||
                  COALESCE(wi.custom_description, p.name, wi.product_id) ||
                  CASE
                    WHEN wi.condition IS NOT NULL THEN
                      ' (' || wi.condition::text || ')'
                    ELSE ''
                  END ||
                  -- P62 (to_jsonb: works before migration 0029 too)
                  CASE WHEN COALESCE((to_jsonb(wi)->>'backorder_qty')::numeric, 0) > 0 THEN ' [' || COALESCE((to_jsonb(wi)->>'backorder_qty')::numeric, 0)::float::text || ' ON BACKORDER]' ELSE '' END
                )::text,
                ', ' ORDER BY wi.workorder_items_id
              ) FILTER (WHERE wi.workorder_items_id IS NOT NULL AND wi.status <> 'Canceled'),
              '—'
            ) AS items_text
          FROM workorder_items wi
          LEFT JOIN product p ON p.sku = wi.product_id
          GROUP BY wi.workorder_id
        )
        SELECT
          d.delivery_id,
          d.invoice_id,
          d.customer_id,
          d.delivery_suburb,
          d.delivery_state,
          d.delivery_charged,
          d.delivery_quoted,
          d.removalist_id,
          to_char(d.delivery_date, 'YYYY-MM-DD') AS delivery_date,  -- ← force string
          d.delivery_status,
          d.notes,
          d.workorder_id,
          d.date_created,
          d.delivery_type,
          d.free_delivery,
          d.cash_to_removalist,
          d.installation_cost,
          ${pcSel}
          c.name AS customer_name,
          r.name AS removalist_name,
          w.outstanding_balance,
          i.items_text
        FROM delivery d
        JOIN customers c ON c.id = d.customer_id
        LEFT JOIN removalist r ON r.id = d.removalist_id
        LEFT JOIN workorder   w ON w.workorder_id = d.workorder_id
        LEFT JOIN wo_items    i ON i.workorder_id = d.workorder_id
        WHERE d.workorder_id IS NULL
        OR EXISTS (
              SELECT 1
                FROM workorder_items wi
              WHERE wi.workorder_id = d.workorder_id
                AND wi.status <> 'Canceled'
            )
        ORDER BY d.date_created DESC, d.delivery_id DESC

        `
      );

      // optionally include removalists list
      if (include_removalists) {
        const rem = await client.query(`SELECT id, name FROM removalist ORDER BY name ASC`);
        return res.status(200).json({ deliveries: workshop.restricted ? list.rows.map(redactDelivery) : list.rows, removalists: rem.rows });
      }

      return res.status(200).json(workshop.restricted ? list.rows.map(redactDelivery) : list.rows);
    }

    if (method === 'POST') {
      const {
        invoice_id,
        customer_id,
        delivery_suburb,
        delivery_state,
        delivery_charged,
        delivery_quoted,
        removalist_id,
        delivery_date,
        delivery_status,
        notes,
        workorder_id,
        delivery_type,        // G2
        free_delivery,        // G2
        cash_to_removalist,   // G2
        installation_cost,    // G2
        postcode,             // P41
      } = body || {};

      if (!invoice_id || !customer_id || !delivery_state) {
        return res.status(400).json({ error: 'Missing required fields' });
      }
      let dPostcode = null;
      try { dPostcode = normalisePostcode(postcode); }
      catch (e) { return res.status(400).json({ error: e.message }); }
      const withPostcode = (await postcodeColumns(client)).delivery; // P41: 0024, else ignored

      const dType = ['Standard', 'Standard + Installation', 'Customer Collect'].includes(delivery_type)
        ? delivery_type
        : 'Standard';

      // If creating directly as "Booked for Delivery", require date+carrier unless customer collect
      if (delivery_status === 'Booked for Delivery') {
        const rid = removalist_id == null || removalist_id === '' ? null : Number(removalist_id);
        const isCC = rid === CUSTOMER_COLLECT_ID;
        const hasDate = !!(delivery_date && String(delivery_date).trim() !== '');
        if (!rid) {
          return res.status(400).json({
            error: "Cannot set status to 'Booked for Delivery' without Carrier",
          });
        }
        if (!isCC && !hasDate) {
          return res.status(400).json({
            error: "Cannot set status to 'Booked for Delivery' without Delivery Date",
          });
        }
      }

      const actorId = twoCharId(req.headers['x-user-id'] || body?.user_id);

      await client.query('BEGIN');

      // G23: a cancelled workorder gets no delivery (locked, so a cancel cannot slip in between).
      if (workorder_id != null && workorder_id !== '') {
        const wo = await client.query(`SELECT status::text AS status FROM workorder WHERE workorder_id = $1 FOR UPDATE`, [Number(workorder_id)]);
        if (wo.rows[0]?.status === 'Cancelled') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'This workorder is cancelled — reopen it before creating a delivery' });
        }
      }

      // SEC1 (27 Nov 2026): never dispatch with money owing.
      if (delivery_status === 'Delivery Completed') {
        const owing = await balanceOwing(client, workorder_id);
        if (owing > 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: owingMessage(owing), code: 'BALANCE_OWING' });
        }
      }

      const r = await client.query(
        `
        INSERT INTO delivery (
          invoice_id, customer_id, delivery_suburb, delivery_state,
          delivery_charged, delivery_quoted, removalist_id, delivery_date,
          delivery_status, notes, workorder_id, date_created,
          delivery_type, free_delivery, cash_to_removalist, installation_cost${withPostcode ? ', postcode' : ''}
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,
          COALESCE($9, 'To Be Booked'::delivery_status_enum), $10,$11, NOW(),
          $12,$13,$14,$15${withPostcode ? ',$16' : ''}
        )
        RETURNING delivery_id, workorder_id, delivery_status
        `,
        [
          invoice_id,
          Number(customer_id),
          delivery_suburb || null,
          delivery_state,
          delivery_charged == null || delivery_charged === '' ? null : Number(delivery_charged),
          delivery_quoted == null || delivery_quoted === '' ? null : Number(delivery_quoted),
          removalist_id == null || removalist_id === '' ? null : Number(removalist_id),
          delivery_date || null,
          delivery_status || null,
          notes || null,
          workorder_id == null || workorder_id === '' ? null : Number(workorder_id),
          dType,
          !!free_delivery,
          !!cash_to_removalist,
          installation_cost == null || installation_cost === '' ? null : Number(installation_cost),
          ...(withPostcode ? [dPostcode] : []),
        ]
      );

      // Log against WO if present
      const woid = r.rows[0].workorder_id || (workorder_id ? Number(workorder_id) : null);
      if (r.rows[0].delivery_status === 'Booked for Delivery') {
        await logEvent(client, { workorder_id: woid, event_type: 'DELIVERY_BOOKED', user_id: actorId });
      } else {
        await logEvent(client, { workorder_id: woid, event_type: 'DELIVERY_ORDER_CREATED', user_id: actorId });
      }

      await client.query('COMMIT');

      // F8b: created straight as booked → offer the text, don't send it. Best-effort:
      // a preview failure must never fail the creation the caller just made.
      // ⛔ 20 Jul 2026: the preview carries the customer's PHONE NUMBER and the
      // un-signed-off SMS body, so it is withheld from anyone who could not send it
      // anyway. Fails closed — no token, no preview, no panel, no text.
      let booking_sms = null;
      if (isPodiumEnabled() && r.rows[0].delivery_status === 'Booked for Delivery' && requireRoles(req, BOOKING_SMS_ROLES).ok) {
        try { booking_sms = await previewDeliveryBookedSms(client, r.rows[0].delivery_id); }
        catch (e) { console.error('delivery-booked preview (post-create) failed:', e); }
      }

      return res.status(201).json({ message: 'Delivery created', delivery_id: r.rows[0].delivery_id, booking_sms });
    }

    if (method === 'PUT') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Missing delivery_id' });

      const {
        invoice_id,
        customer_id,
        delivery_suburb,
        delivery_state,
        delivery_charged,
        delivery_quoted,
        removalist_id,
        delivery_date,
        delivery_status,
        notes,
        workorder_id,
        user_id, // optional from body
        delivery_type,        // G2
        free_delivery,        // G2
        cash_to_removalist,   // G2
        installation_cost,    // G2
        postcode,             // P41
      } = body || {};

      // P48 review M2: a state outside the list → a clear 400 (not a database error).
      if (delivery_state !== undefined && delivery_state !== null && !DELIVERY_PLACE_STATES.includes(delivery_state)) {
        return res.status(400).json({ error: `Delivery state must be one of ${DELIVERY_PLACE_STATES.join(', ')}` });
      }
      // P41: validate a sent postcode before anything is written (undefined = untouched).
      let putPostcode;
      if (postcode !== undefined) {
        try { putPostcode = normalisePostcode(postcode); }
        catch (e) { return res.status(400).json({ error: e.message }); }
      }
      // Review M1: a suburb/state change that sends no postcode clears the old one (never left stale).
      const placeChanged = delivery_suburb !== undefined || delivery_state !== undefined;
      if (putPostcode === undefined && placeChanged) putPostcode = null;
      const putPostcodeCol = putPostcode !== undefined && (await postcodeColumns(client)).delivery;

      const actorId = twoCharId(req.headers['x-user-id'] || user_id);

      await client.query('BEGIN');

      // Load current record to validate + get workorder_id for logging
      const cur = await client.query(
        `SELECT delivery_id, workorder_id, delivery_status, removalist_id AS cur_removalist_id, delivery_date AS cur_delivery_date,
                delivery_suburb AS cur_suburb, delivery_state AS cur_state
         FROM delivery WHERE delivery_id = $1`,
        [id]
      );
      if (!cur.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Delivery not found' });
      }
      const prevStatus = cur.rows[0].delivery_status;
      // P48: a postcode must agree with the suburb + state it is saved with (after this save). Free text
      // with no postcode is still fine. Checked against the postcode list; nothing written when refused.
      if (putPostcode && putPostcodeCol) {
        const mismatch = await placePostcodeMismatch(client, {
          suburb: delivery_suburb !== undefined ? delivery_suburb : cur.rows[0].cur_suburb,
          state: delivery_state !== undefined ? delivery_state : cur.rows[0].cur_state,
          postcode: putPostcode,
        });
        if (mismatch) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: mismatch });
        }
      }
      const woid = workorder_id == null ? cur.rows[0].workorder_id : Number(workorder_id);

      // Compute "next" values (merged view) for validation
      const nextRemovalistId =
        removalist_id === undefined ? cur.rows[0].cur_removalist_id : (removalist_id === '' || removalist_id == null ? null : Number(removalist_id));
      const nextDeliveryDate =
        delivery_date === undefined ? cur.rows[0].cur_delivery_date : (delivery_date || null);

      // Validate attempting to move into "Booked for Delivery"
      const willBeBooked =
        delivery_status === 'Booked for Delivery' ||
        (delivery_status === undefined && prevStatus === 'Booked for Delivery'); // harmless if unchanged

      if (delivery_status === 'Booked for Delivery') {
        const rid = nextRemovalistId == null ? null : Number(nextRemovalistId);
        const isCC = rid === CUSTOMER_COLLECT_ID;

        // Must always have a carrier
        if (!rid) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: "Cannot set status to 'Booked for Delivery' without Carrier",
          });
        }

        // Date is required unless Customer Collect (id 15)
        const hasDate = !!(nextDeliveryDate && String(nextDeliveryDate).trim() !== '');
        if (!isCC && !hasDate) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: "Cannot set status to 'Booked for Delivery' without Delivery Date",
          });
        }
      }

      // SEC1 (27 Nov 2026): never dispatch with money owing. Checked when a delivery MOVES INTO
      // Delivery Completed, and when a completed delivery is (re)attached to a workorder in the same
      // save — so ordinary edits of a completed delivery are never blocked. Detaching ('' / null) is
      // checked against the CURRENT workorder, so a detach-then-reattach cannot slip past.
      const resultingStatus = delivery_status === undefined ? prevStatus : delivery_status;
      const changesWorkorder = workorder_id !== undefined;
      const balanceWoid = (workorder_id === undefined || workorder_id === '' || workorder_id == null)
        ? cur.rows[0].workorder_id
        : Number(workorder_id);
      if (resultingStatus === 'Delivery Completed' && (prevStatus !== 'Delivery Completed' || changesWorkorder)) {
        const owing = await balanceOwing(client, balanceWoid);
        if (owing > 0) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: owingMessage(owing), code: 'BALANCE_OWING' });
        }
      }

      const sets = [];
      const vals = [];
      let i = 1;

      if (invoice_id !== undefined)       { sets.push(`invoice_id = $${i++}`);       vals.push(invoice_id); }
      if (customer_id !== undefined)      { sets.push(`customer_id = $${i++}`);      vals.push(Number(customer_id)); }
      if (delivery_suburb !== undefined)  { sets.push(`delivery_suburb = $${i++}`);  vals.push(String(delivery_suburb || '').trim() || null); } // P48 review M4: trimmed
      if (delivery_state !== undefined)   { sets.push(`delivery_state = $${i++}`);   vals.push(delivery_state); }
      if (delivery_charged !== undefined) { sets.push(`delivery_charged = $${i++}`); vals.push(delivery_charged === '' || delivery_charged == null ? null : Number(delivery_charged)); }
      if (delivery_quoted !== undefined)  { sets.push(`delivery_quoted = $${i++}`);  vals.push(delivery_quoted === '' || delivery_quoted == null ? null : Number(delivery_quoted)); }
      if (removalist_id !== undefined)    { sets.push(`removalist_id = $${i++}`);    vals.push(removalist_id === '' || removalist_id == null ? null : Number(removalist_id)); }
      if (delivery_date !== undefined)    { sets.push(`delivery_date = $${i++}`);    vals.push(delivery_date || null); }
      if (delivery_status !== undefined)  { sets.push(`delivery_status = $${i++}`);  vals.push(delivery_status); }
      if (notes !== undefined)            { sets.push(`notes = $${i++}`);            vals.push(notes || null); }
      if (workorder_id !== undefined)     { sets.push(`workorder_id = $${i++}`);     vals.push(workorder_id === '' || workorder_id == null ? null : Number(workorder_id)); }
      // G2 delivery type + flags + installation cost
      if (delivery_type !== undefined)    { sets.push(`delivery_type = $${i++}`);    vals.push(['Standard','Standard + Installation','Customer Collect'].includes(delivery_type) ? delivery_type : null); }
      if (free_delivery !== undefined)    { sets.push(`free_delivery = $${i++}`);    vals.push(!!free_delivery); }
      if (cash_to_removalist !== undefined) { sets.push(`cash_to_removalist = $${i++}`); vals.push(!!cash_to_removalist); }
      if (installation_cost !== undefined){ sets.push(`installation_cost = $${i++}`); vals.push(installation_cost === '' || installation_cost == null ? null : Number(installation_cost)); }
      // P41: postcode (validated above); ignored before migration 0024.
      if (putPostcode !== undefined && putPostcodeCol) { sets.push(`postcode = $${i++}`); vals.push(putPostcode); }

      if (!sets.length) {
        await client.query('ROLLBACK');
        return res.status(200).json({ message: 'No changes' });
      }

      vals.push(id);
      await client.query(
        `UPDATE delivery SET ${sets.join(', ')} WHERE delivery_id = $${i}`,
        vals
      );

      // ===== selective logging =====
      const becameBooked = delivery_status !== undefined && delivery_status !== prevStatus && delivery_status === 'Booked for Delivery';
      if (delivery_status !== undefined && delivery_status !== prevStatus) {
        if (delivery_status === 'Booked for Delivery') {
          await logEvent(client, { workorder_id: woid, event_type: 'DELIVERY_BOOKED', user_id: actorId });
        }
        if (delivery_status === 'Delivery Completed') {
          await logEvent(client, { workorder_id: woid, event_type: 'ORDER_DISPATCHED', user_id: actorId });
        }
      }

      await client.query('COMMIT');

      // F8b: just became booked → return the text for confirmation. NOT sent here — the
      // UI shows it to logistics, who send or decline. Best-effort: a preview failure must
      // never fail the booking that has already committed.
      // ⛔ 20 Jul 2026: withheld from callers who could not send it — see the POST path.
      let booking_sms = null;
      if (isPodiumEnabled() && becameBooked && requireRoles(req, BOOKING_SMS_ROLES).ok) {
        try { booking_sms = await previewDeliveryBookedSms(client, id); }
        catch (e) { console.error('delivery-booked preview (post-update) failed:', e); }
      }

      return res.status(200).json({ message: 'Delivery updated', booking_sms });
    }

    if (method === 'DELETE') {
      const del = requireRoles(req, ['superadmin']); // SEC1 (27 Nov 2026): hard delete, no log line
      if (!del.ok) return res.status(del.status).json({ error: del.status === 403 ? 'Only a superadmin can delete a delivery' : del.error });
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'Missing delivery_id' });
      await client.query(`DELETE FROM delivery WHERE delivery_id = $1`, [id]);
      return res.status(204).end();
    }

    res.setHeader('Allow', ['GET', 'POST', 'PUT', 'DELETE']);
    return res.status(405).end(`Method ${method} Not Allowed`);
  } catch (err) {
    console.error('Delivery API error:', err);
    // P28 (SEC1 review): a throw after BEGIN (POST/PUT) must not hand the pooled connection back
    // mid-transaction. ROLLBACK outside a transaction is a harmless warning; a dead connection
    // makes ROLLBACK itself throw — then the connection is released WITH that error so pg
    // destroys it instead of pooling it; the generic 500 below still goes out.
    try { await client.query('ROLLBACK'); } catch (rbErr) { deadConnection = rbErr || new Error('ROLLBACK failed'); }
    return res.status(500).json({ error: 'Server error' });
  } finally {
    client.release(deadConnection);
  }
}
