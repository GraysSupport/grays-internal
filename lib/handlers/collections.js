// /api/collections.js
import { getClientWithTimezone } from '../db.js';
import { notifyWaitlistBackInStock } from '../waitlistNotify.js'; // F8a
import { isPodiumEnabled } from '../featureFlags.js';
import { resolveWorkshopActor, isWorkshopRestricted, redactCollection } from '../workshopAccess.js';
import { getAuthUser, requireRoles, isSuperadmin } from '../rbac.js';
import { canSeeWebsiteStockLog } from '../wooStock.js'; // G25e2
import { getCollectionWebsite, applyCollectionToWebsite, sendDryRunLinesLive } from '../wooCollection.js'; // G25e2 + P22
import { backordersReady, allocateBackorders, syncAllocatedWorkorders } from '../backorders.js'; // P62
import { loadExtractionSplit, withCategories, extractionShares } from '../extractionSplit.js'; // P59

// ---- Helpers ----
const toInt = (v) => (v == null || v === '' ? null : parseInt(v, 10));

// Treat empty string as NULL for nullable text/enum columns
const toNullableStr = (v) => {
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};

// Required/enum-with-default: return default if empty/undefined
const toNonEmptyOrDefault = (v, def) => {
  const s = v == null ? '' : String(v).trim();
  return s === '' ? def : s;
};

const ensureArray = (x) => (Array.isArray(x) ? x : (x ? [x] : []));
const isOther = (sku) => String(sku || '').toUpperCase() === 'OTHER';

// Iterative mean per your rule, but treat null/undefined/0 as "no previous avg"
function computeAvgAfterAdding(prevAvg, price, qty) {
  const q = Math.max(0, Number(qty || 0));
  const p = Number(price);

  // If prevAvg is null/undefined/0/NaN or <= 0, consider it missing.
  let cur = prevAvg == null ? null : Number(prevAvg);
  if (!(cur > 0)) cur = null;

  for (let i = 0; i < q; i++) {
    cur = cur == null ? p : (cur + p) / 2;
  }
  // If qty was 0, cur could still be null — fall back to p to be safe
  return cur == null ? p : cur;
}

/** Superadmin guard — SEC1 (27 Nov 2026): from the SIGNED login, never the x-user-id header. */
// P28: the id is already upper-cased by getAuthUser; "is superadmin" is rbac isSuperadmin.
async function requireSuperadmin(req, client) {
  const userId = getAuthUser(req)?.id;
  if (!userId) return { ok: false, status: 401, error: 'Please sign in again' };
  const u = await client.query(`SELECT id, access FROM users WHERE id = $1`, [userId]);
  const access = u.rows?.[0]?.access;
  if (!access) return { ok: false, status: 401, error: 'Invalid user' };
  if (!isSuperadmin([access])) return { ok: false, status: 403, error: 'Forbidden: superadmin only' };
  return { ok: true, user: u.rows[0] };
}

export default async function handler(req, res, sub = [], deps = {}) {
  const { method, query, body } = req;
  const client = await (deps.getClient || getClientWithTimezone)();

  try {
    // G24 (owner, 2 Nov 2026): collections are not for workshop logins (technician / workshop /
    // WK) — supplier contact details, purchase prices, and stock + cost changes. Since SEC1
    // (27 Nov 2026) the router's login gate refuses a caller with no login before this runs.
    // P9 (owner approved, Dec 2026): the one exception is the collection LIST, which feeds the
    // dashboard counts they are shown — answered redacted below (no notes, description or costs).
    const workshop = await resolveWorkshopActor(req, client);
    const isListRead = method === 'GET' && !query.resource && !query.id;
    if (workshop.restricted && !isListRead) {
      return res.status(403).json({ error: 'Collections are not available to workshop logins' });
    }

    // G25e2 (owner, 19 Nov 2026): "Apply Stock to Website". Superadmin incl. GS + the marketing
    // lead (GM) only — the same people as the website-stock lines — from the SIGNED login, never
    // the claimed x-user-id header. Workshop logins never (G17).
    //   GET  /api/collections?resource=website&id=123        → the dialog data (no website call)
    //   POST /api/collections?resource=website-apply&id=123  → { all: true } | { item_ids: [..] }
    // P22 (owner approved 8 Dec 2026): superadmin only (role read from the database), one-off —
    //   POST /api/collections?resource=website-dryrun-live&id=123 → { confirm: true }
    if (query.resource === 'website' || query.resource === 'website-apply' || query.resource === 'website-dryrun-live') {
      const env = deps.env || process.env;
      const auth = getAuthUser(req);
      if (!auth || !auth.id) return res.status(401).json({ error: 'Please sign in again' });
      if (isWorkshopRestricted(auth) || !canSeeWebsiteStockLog(auth, env)) {
        return res.status(403).json({ error: 'Apply Stock to Website is for superadmins and the marketing lead' });
      }
      const cid = toInt(query.id);
      if (!cid) return res.status(400).json({ error: 'id is required' });
      if (query.resource === 'website') {
        if (method !== 'GET') { res.setHeader('Allow', ['GET']); return res.status(405).json({ error: 'Method Not Allowed' }); }
        const data = await (deps.getCollectionWebsite || getCollectionWebsite)(client, cid, { env });
        if (!data?.found) return res.status(404).json({ error: 'Collection not found' });
        // P22: only a superadmin sees the "Send dry-run lines live" button (the POST re-checks).
        // A failed lookup only hides the button — the panel itself must still load (review #1).
        const sa = await requireSuperadmin(req, client).catch(() => ({ ok: false }));
        return res.status(200).json({ ...data, canSendDryRunLive: Boolean(sa.ok) });
      }
      if (method !== 'POST') { res.setHeader('Allow', ['POST']); return res.status(405).json({ error: 'Method Not Allowed' }); }
      if (query.resource === 'website-dryrun-live') {
        const sa = await requireSuperadmin(req, client);
        // Signed in (checked above) but not a superadmin, or no users row → 403, never a 401 that
        // could sign the person out (review #3).
        if (!sa.ok) return res.status(403).json({ error: 'Sending dry-run lines live is for superadmins only' });
        if (body?.confirm !== true) return res.status(400).json({ error: 'Please confirm first' });
        const out = await (deps.sendDryRunLinesLive || sendDryRunLinesLive)(client, cid, { actorId: String(sa.user.id).toUpperCase(), env });
        if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
        return res.status(200).json(out);
      }
      const all = body?.all === true;
      const retryOnly = body?.retry === true; // P60: "Retry waiting" — re-send waiting/failed rows only
      const itemIds = ensureArray(body?.item_ids).map((x) => toInt(x)).filter(Number.isInteger);
      if (!all && !retryOnly && !itemIds.length) return res.status(400).json({ error: 'Choose "All remaining" or tick the items to send' });
      const out = await (deps.applyCollectionToWebsite || applyCollectionToWebsite)(client, cid, {
        all: all && !retryOnly, retryOnly, itemIds: retryOnly ? [] : itemIds, actorId: String(auth.id).toUpperCase(), env,
      });
      if (!out.ok) return res.status(out.status || 400).json({ error: out.error });
      return res.status(200).json(out);
    }

    // -------- READS --------
    if (method === 'GET') {
      // GET /api/collections?resource=carriers -> removalists list
      if (query.resource === 'carriers') {
        const { rows } = await client.query(
          `SELECT id, name, phone, email
             FROM removalist
            ORDER BY name ASC`
        );
        return res.status(200).json(rows || []);
      }

      // GET /api/collections?resource=items&collection_id=123 -> items for a collection
      if (query.resource === 'items') {
        const cid = toInt(query.collection_id);
        if (!cid) return res.status(400).json({ error: 'collection_id is required' });
        const { rows } = await client.query(
          `SELECT ci.*, p.name, p.brand
             FROM collection_items ci
             LEFT JOIN product p ON p.sku = ci.product_sku
            WHERE ci.collection_id = $1
            ORDER BY ci.collection_items_id ASC`,
          [cid]
        );
        return res.status(200).json(rows || []);
      }

      // GET /api/collections?id=123[&include=items] -> single collection (optionally with items)
      if (query.id) {
        const { rows } = await client.query(
          `SELECT c.*, r.name AS removalist_name
             FROM collections c
             LEFT JOIN removalist r ON r.id = c.removalist_id
            WHERE c.id = $1`,
          [query.id]
        );

        const coll = rows?.[0] || null;
        if (!coll) return res.status(200).json(null);

        if (query.include === 'items') {
          const itemsRes = await client.query(
            `SELECT ci.*, p.name, p.brand
               FROM collection_items ci
               LEFT JOIN product p ON p.sku = ci.product_sku
              WHERE ci.collection_id = $1
              ORDER BY ci.collection_items_id ASC`,
            [query.id]
          );
          // P59: each item's size category + the active size factors, so the page shows the same
          // category-weighted extraction split the apply step will use.
          const rawItems = itemsRes.rows || [];
          const split = await loadExtractionSplit(client, rawItems.map((it) => it.product_sku));
          return res.status(200).json({
            collection: coll,
            items: withCategories(rawItems, split.categoryBySku),
            extraction_factors: split.factors,
          });
        }

        return res.status(200).json(coll);
      }

      // GET /api/collections?completed=true|false -> list
      const { completed } = query;
      let sql = `
        SELECT c.*, r.name AS removalist_name
          FROM collections c
          LEFT JOIN removalist r ON r.id = c.removalist_id
      `;
      if (completed === 'true') sql += ` WHERE c.status = 'Completed' `;
      else if (completed === 'false') sql += ` WHERE c.status <> 'Completed' `;
      sql += ` ORDER BY c.collection_date NULLS LAST, c.name ASC `;
      const { rows } = await client.query(sql);
      return res.status(200).json(workshop.restricted ? (rows || []).map(redactCollection) : (rows || []));
    }

    // -------- CREATE / ACTIONS --------
    if (method === 'POST') {
      // POST /api/collections?resource=apply-inventory&id=123  (superadmin only)
      if (query.resource === 'apply-inventory') {
        const { id } = query;
        if (!id) return res.status(400).json({ error: 'id is required' });

        const auth = await requireSuperadmin(req, client);
        if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
        const hasBackorders = await backordersReady(client); // P62 — asked before the transaction

        await client.query('BEGIN');
        try {
          // Lock collection row to prevent concurrent applies
          const collRes = await client.query(
            `SELECT *
               FROM collections
              WHERE id = $1
              FOR UPDATE`,
            [id]
          );
          if (!collRes.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Not found' });
          }

          const coll = collRes.rows[0];

          // Require Completed (optional but recommended)
          if (coll.status !== 'Completed') {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Collection must be Completed before applying inventory updates.' });
          }

          // Idempotency guard
          if (coll.inventory_applied_at) {
            await client.query('ROLLBACK');
            return res.status(200).json({
              success: true,
              alreadyApplied: true,
              inventory_applied_at: coll.inventory_applied_at,
            });
          }

          // Compute allocation from DB items
          const dbItemsRes = await client.query(
            `SELECT product_sku, quantity, purchase_price
               FROM collection_items
              WHERE collection_id = $1`,
            [id]
          );
          const est = Number(coll.est_extraction || 0);
          const act = Number(coll.act_extraction || 0);
          const diff = act - est;

          // P59 (owner request 18 Dec 2026): the difference is split by equipment size (the delivery
          // quote's size factors) instead of equally per unit; OTHER lines still get nothing.
          const split = await loadExtractionSplit(client, ensureArray(dbItemsRes.rows || []).map((it) => it.product_sku));
          const dbItems = withCategories(ensureArray(dbItemsRes.rows || []), split.categoryBySku);
          const shares = extractionShares(dbItems, diff, split.factors);

          // Build effective items for completion calculations (raw + per-unit allocation, OTHER excluded)
          const itemsForCompletion = dbItems.map((it, i) =>
            isOther(it.product_sku)
              ? { ...it, purchase_price: Number(it.purchase_price || 0) }
              : { ...it, purchase_price: Number(it.purchase_price || 0) + shares[i] }
          );

          // Lock affected products
          const affectedSkus = [...new Set(
            itemsForCompletion
              .filter((it) => !isOther(it.product_sku))
              .map((it) => String(it.product_sku).toUpperCase())
          )];

          // F8a: SKUs that transition FROM out-of-stock (<=0) TO in-stock (>0) this apply —
          // i.e. genuinely "back in stock" — drive the waitlist SMS after the commit.
          let backInStockSkus = [];
          let filled = { allocated: [], websiteWorkorderIds: [] }; // P62

          if (affectedSkus.length) {
            const lockRes = await client.query(
              `SELECT sku, avg_cost, stock
                 FROM product
                WHERE sku = ANY($1)
                FOR UPDATE`,
              [affectedSkus]
            );

            const stats = new Map();
            for (const r of lockRes.rows) {
              stats.set(String(r.sku).toUpperCase(), {
                avg_cost: r.avg_cost,
                stock: r.stock,
              });
            }

            // Apply avg/stock updates using effective prices
            for (const it of itemsForCompletion) {
              if (isOther(it.product_sku)) continue;

              const sku = String(it.product_sku).toUpperCase();
              const qty = Number(it.quantity || 0);
              const price = Number(it.purchase_price || 0);

              const cur = stats.get(sku) || { avg_cost: null, stock: 0 };
              const nextAvg = computeAvgAfterAdding(cur.avg_cost, price, qty);
              const nextStock = Number(cur.stock || 0) + qty;

              // F8a: record a real out→in-stock transition for the waitlist SMS.
              if (Number(cur.stock || 0) <= 0 && nextStock > 0) backInStockSkus.push(sku);

              await client.query(
                `UPDATE product
                    SET avg_cost = $1,
                        stock = $2
                  WHERE sku = $3`,
                [nextAvg, nextStock, sku]
              );
              // P59 review: the same SKU on two lines must build on the first line's result, not
              // overwrite it (before, the second line's stock/avg replaced the first's).
              stats.set(sku, { avg_cost: nextAvg, stock: nextStock });

              // G3: stamp the effective per-unit cost onto this collection's lots
              // for the same SKU (lots were generated at mark-Completed with NULL cost).
              await client.query(
                `UPDATE product_lots
                    SET unit_cost = $1, updated_at = NOW()
                  WHERE collection_id = $2 AND product_sku = $3
                    AND unit_cost IS NULL AND status <> 'Void'`,
                [price, id, sku]
              );
            }

            // P62: waiting backorders get these units first, in the order they were placed.
            if (hasBackorders) {
              filled = await allocateBackorders(client, affectedSkus, {
                source: 'collection', collectionId: Number(id), collectionName: coll.name,
                actorId: auth.user.id, env: deps.env || process.env,
              });
              // A product whose units all went to backorders isn't back in stock for the waitlist.
              const given = new Map();
              for (const a of filled.allocated) given.set(a.sku, (given.get(a.sku) || 0) + a.quantity);
              backInStockSkus = backInStockSkus.filter((s) => Number(stats.get(s)?.stock || 0) - (given.get(s) || 0) > 0);
            }
          }

          // Mark applied
          const done = await client.query(
            `UPDATE collections
                SET inventory_applied_at = NOW()
              WHERE id = $1
            RETURNING inventory_applied_at`,
            [id]
          );

          await client.query('COMMIT');

          // P62: units already on the website come off it for the workorders that received them (best-effort).
          await syncAllocatedWorkorders(client, filled.websiteWorkorderIds, { env: deps.env || process.env, sync: deps.syncWebsiteStock });

          // F8a: waitlist back-in-stock SMS — AFTER commit, BEST-EFFORT. Never throws, so
          // a Podium/SMS failure can't undo the inventory we just applied. Mock-first.
          // `suppressed` > 0 means the F8a kill switch is off (WAITLIST_SMS_ENABLED is not
          // 'true'): those customers were NOT texted and NOT recorded, and their waitlist
          // rows are still Active. ⚠️ They are NOT queued — this restock's 0 → positive
          // edge is spent, so arming the switch later will not notify them. They need a
          // phone call, or the next genuine restock of that SKU.
          let waitlistNotified = { notified: 0, skipped: 0, failed: 0, suppressed: 0 };
          // 28 Oct 2026: no Podium text at all while FEATURE_PODIUM is off (podiumDisabled
          // tells the caller why nothing was sent). Same caveat as `suppressed` above: this
          // restock's moment is spent, so those customers need a phone call.
          try {
            if (isPodiumEnabled()) {
              waitlistNotified = await notifyWaitlistBackInStock(client, backInStockSkus, { collectionId: Number(id) });
            } else {
              waitlistNotified = { ...waitlistNotified, podiumDisabled: true };
            }
          } catch (notifyErr) {
            console.error('waitlist notify (post-apply) failed:', notifyErr);
          }

          return res.status(200).json({
            success: true,
            inventory_applied_at: done.rows[0].inventory_applied_at,
            waitlistNotified,
            backordersFilled: filled.allocated, // P62
          });
        } catch (e) {
          try { await client.query('ROLLBACK'); } catch {}
          throw e;
        }
      }

      // POST /api/collections?resource=reset-inventory-apply&id=123  (superadmin only)
      if (query.resource === 'reset-inventory-apply') {
        const { id } = query;
        if (!id) return res.status(400).json({ error: 'id is required' });

        const auth = await requireSuperadmin(req, client);
        if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

        await client.query('BEGIN');
        try {
          const cur = await client.query(
            `SELECT id, inventory_applied_at
               FROM collections
              WHERE id = $1
              FOR UPDATE`,
            [id]
          );
          if (!cur.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Not found' });
          }

          const upd = await client.query(
            `UPDATE collections
                SET inventory_applied_at = NULL
              WHERE id = $1
            RETURNING id, inventory_applied_at`,
            [id]
          );

          // G3: un-stamp lot costs so a re-apply recomputes them (lots themselves stay).
          await client.query(
            `UPDATE product_lots SET unit_cost = NULL, updated_at = NOW() WHERE collection_id = $1`,
            [id]
          );

          await client.query('COMMIT');
          return res.status(200).json({ success: true, collection: upd.rows[0] });
        } catch (e) {
          try { await client.query('ROLLBACK'); } catch {}
          throw e;
        }
      }

      // POST /api/collections?resource=sync-lots&id=123  (superadmin only) — G3
      // Reconcile lots after a Completed collection's items were edited: create
      // lots for units that now lack one, void surplus IN-STOCK lots. Refuses to
      // remove a lot that is already Assigned/Written Off to a workorder (nothing sold
      // gets orphaned).
      if (query.resource === 'sync-lots') {
        const { id } = query;
        if (!id) return res.status(400).json({ error: 'id is required' });

        const auth = await requireSuperadmin(req, client);
        if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

        await client.query('BEGIN');
        try {
          const collRes = await client.query(`SELECT * FROM collections WHERE id=$1 FOR UPDATE`, [id]);
          if (!collRes.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Not found' }); }
          if (collRes.rows[0].status !== 'Completed') {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Collection must be Completed to sync lots.' });
          }
          const actorId = (req.headers['x-user-id'] || 'NA').toString().trim().toUpperCase().slice(0, 2) || 'NA';

          // Desired qty per SKU (product SKUs only) vs current non-void lots.
          const want = await client.query(
            `SELECT ci.product_sku AS sku, SUM(GREATEST(ci.quantity,0))::int AS want
               FROM collection_items ci JOIN product p ON p.sku = ci.product_sku
              WHERE ci.collection_id = $1 AND ci.product_sku <> 'OTHER'
              GROUP BY ci.product_sku`,
            [id]
          );
          const have = await client.query(
            `SELECT product_sku AS sku,
                    COUNT(*) FILTER (WHERE status <> 'Void')::int AS have,
                    COUNT(*) FILTER (WHERE status = 'In Stock')::int AS free
               FROM product_lots WHERE collection_id = $1 GROUP BY product_sku`,
            [id]
          );
          const haveMap = new Map(have.rows.map(r => [r.sku, r]));
          let added = 0, voided = 0, blocked = 0;
          for (const w of want.rows) {
            const h = haveMap.get(w.sku) || { have: 0, free: 0 };
            const delta = w.want - h.have;
            if (delta > 0) {
              await client.query(
                `INSERT INTO product_lots (lot_number, product_sku, collection_id, created_by)
                 SELECT 'L' || lpad(nextval('product_lot_seq')::text, 5, '0'), $2, $1, $3
                   FROM generate_series(1, $4) g`,
                [id, w.sku, actorId, delta]
              );
              added += delta;
            } else if (delta < 0) {
              const toVoid = Math.min(-delta, h.free);
              blocked += (-delta) - toVoid; // surplus that is Assigned/Written Off — cannot void
              if (toVoid > 0) {
                const v = await client.query(
                  `UPDATE product_lots SET status='Void', updated_at=NOW()
                    WHERE lot_id IN (
                      SELECT lot_id FROM product_lots
                       WHERE collection_id=$1 AND product_sku=$2 AND status='In Stock'
                       ORDER BY lot_id DESC LIMIT $3
                    )`,
                  [id, w.sku, toVoid]
                );
                voided += v.rowCount;
              }
            }
            haveMap.delete(w.sku);
          }
          await client.query('COMMIT');
          return res.status(200).json({ success: true, added, voided, blocked });
        } catch (e) {
          try { await client.query('ROLLBACK'); } catch {}
          throw e;
        }
      }

      // POST /api/collections?resource=item  (legacy: add a collection item; NO avg/stock updates here)
      if (query.resource === 'item') {
        const payload = {
          collection_id: toInt(body.collection_id),
          product_sku: toNonEmptyOrDefault(body.product_sku, '').toUpperCase(),
          quantity: toInt(body.quantity) || 1,
          purchase_price: body.purchase_price == null ? null : Number(body.purchase_price),
          custom_description: toNullableStr(body.custom_description),
        };

        if (!payload.collection_id) return res.status(400).json({ error: 'collection_id is required' });
        if (!payload.product_sku) return res.status(400).json({ error: 'product_sku is required' });
        if (payload.purchase_price == null || isNaN(payload.purchase_price) || payload.purchase_price <= 0) {
          return res.status(400).json({ error: 'purchase_price must be > 0' });
        }
        if (payload.quantity <= 0) return res.status(400).json({ error: 'quantity must be >= 1' });

        // Insert only; do not update product avg/stock here (deferred to manual apply)
        const ins = await client.query(
          `INSERT INTO collection_items (collection_id, product_sku, quantity, purchase_price, custom_description)
           VALUES ($1,$2,$3,$4,$5)
           RETURNING collection_items_id`,
          [payload.collection_id, payload.product_sku, payload.quantity, payload.purchase_price, payload.custom_description]
        );

        return res.status(201).json({
          success: true,
          collection_items_id: ins.rows[0].collection_items_id,
        });
      }

      // POST /api/collections  (create collection)
      const payload = {
        name: toNullableStr(body.name),                 // required later
        suburb: toNullableStr(body.suburb),
        state: toNullableStr(body.state),               // enum NULL if ''
        description: toNullableStr(body.description),
        removalist_id: toInt(body.removalist_id),
        collection_date: toNullableStr(body.collection_date), // 'YYYY-MM-DD' or NULL
        notes: toNullableStr(body.notes),
        status: toNonEmptyOrDefault(body.status, 'To Be Booked'),
      };

      if (!payload.name) {
        return res.status(400).json({ error: 'Name is required.' });
      }
      if (
        payload.status === 'Completed' &&
        (!payload.collection_date || !payload.removalist_id)
      ) {
        return res.status(400).json({
          error: 'To set status Completed, collection date and carrier are required.',
        });
      }

      const { rows } = await client.query(
        `INSERT INTO collections
           (name, suburb, state, description, removalist_id, collection_date, notes, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING *`,
        [
          payload.name,
          payload.suburb,
          payload.state,
          payload.description,
          payload.removalist_id,
          payload.collection_date,
          payload.notes,
          payload.status,
        ]
      );
      return res.status(201).json(rows[0]);
    }

    // -------- UPDATE (Bulk save; NO completion effects anymore) --------
    if (method === 'PATCH') {
      // PATCH /api/collections?resource=item  (not supported)
      if (query.resource === 'item') {
        return res.status(405).json({ error: 'Item update not supported. Delete and re-add instead.' });
      }

      // PATCH /api/collections?id=...
      const { id } = query;
      if (!id) return res.status(400).json({ error: 'id is required' });

      const cur = await client.query(`SELECT * FROM collections WHERE id=$1`, [id]);
      if (!cur.rows.length) return res.status(404).json({ error: 'Not found' });
      const prev = cur.rows[0];

      const patch = {
        name: body.name !== undefined ? toNullableStr(body.name) : prev.name,
        suburb: body.suburb !== undefined ? toNullableStr(body.suburb) : prev.suburb,
        state: body.state !== undefined ? toNullableStr(body.state) : prev.state, // enum
        description: body.description !== undefined ? toNullableStr(body.description) : prev.description,
        removalist_id:
          body.removalist_id !== undefined ? toInt(body.removalist_id) : prev.removalist_id,
        collection_date:
          body.collection_date !== undefined ? toNullableStr(body.collection_date) : prev.collection_date,
        notes: body.notes !== undefined ? toNullableStr(body.notes) : prev.notes,
        status: body.status !== undefined ? toNonEmptyOrDefault(body.status, prev.status) : prev.status,
        est_extraction:
          body.est_extraction !== undefined
            ? (body.est_extraction == null ? null : Number(body.est_extraction))
            : prev.est_extraction,
        act_extraction:
          body.act_extraction !== undefined
            ? (body.act_extraction == null ? null : Number(body.act_extraction))
            : prev.act_extraction,
      };

      if (!patch.name) return res.status(400).json({ error: 'Name is required.' });
      if (
        patch.status === 'Completed' &&
        (!patch.collection_date || !patch.removalist_id)
      ) {
        return res.status(400).json({
          error: 'To set status Completed, collection date and carrier are required.',
        });
      }

      // Are items included in this PATCH?
      const hasItemsInBody = Object.prototype.hasOwnProperty.call(body, 'items');

      // Normalize incoming items if provided (store RAW prices only; no allocation persisted)
      let rawItemsFromBody = null;
      if (hasItemsInBody) {
        rawItemsFromBody = ensureArray(body.items).map((it) => ({
          product_sku: toNonEmptyOrDefault(it.product_sku, '').toUpperCase(),
          quantity: toInt(it.quantity) || 0,
          purchase_price: it.purchase_price == null ? null : Number(it.purchase_price),
          custom_description: toNullableStr(it.custom_description),
        })).filter((it) =>
          it.product_sku &&
          it.quantity > 0 &&
          it.purchase_price != null &&
          it.purchase_price >= 0
        );
      }

      await client.query('BEGIN');

      // If items were provided, replace existing items snapshot with RAW ones (no allocation persisted)
      if (hasItemsInBody) {
        await client.query(`DELETE FROM collection_items WHERE collection_id = $1`, [id]);
        if (rawItemsFromBody.length) {
          const values = [];
          const params = [];
          let i = 1;
          for (const it of rawItemsFromBody) {
            values.push(`($${i++}, $${i++}, $${i++}, $${i++}, $${i++})`);
            params.push(Number(id), it.product_sku, Number(it.quantity || 0), Number(it.purchase_price || 0), it.custom_description);
          }
          await client.query(
            `INSERT INTO collection_items (collection_id, product_sku, quantity, purchase_price, custom_description)
            VALUES ${values.join(',')}`,
            params
          );
        }
      }

      // ✅ NOTE: No automatic inventory (stock/avg_cost) updates here — that stays
      // the separate superadmin "apply-inventory" action. But (G3, D6) lot numbers
      // ARE generated the moment a collection is first marked Completed (= items
      // checked + arrived). Lot cost is filled in later at apply-inventory.

      // Finally, update the collection itself (writes est/act extraction & status)
      const { rows } = await client.query(
        `UPDATE collections
            SET name=$1, suburb=$2, state=$3, description=$4,
                removalist_id=$5, collection_date=$6, notes=$7, status=$8,
                est_extraction=$9, act_extraction=$10
          WHERE id=$11
        RETURNING *`,
        [
          patch.name,
          patch.suburb,
          patch.state,
          patch.description,
          patch.removalist_id,
          patch.collection_date,
          patch.notes,
          patch.status,
          patch.est_extraction,
          patch.act_extraction,
          id,
        ]
      );

      // G3: generate lot numbers on the FIRST transition into Completed.
      // Idempotent via collections.lots_generated_at. One lot per unit for each
      // collection item whose SKU exists in `product` (custom/OTHER lines skipped).
      if (patch.status === 'Completed' && prev.status !== 'Completed' && !prev.lots_generated_at) {
        const actorId = (req.headers['x-user-id'] || 'NA').toString().trim().toUpperCase().slice(0, 2) || 'NA';
        await client.query(
          `INSERT INTO product_lots (lot_number, product_sku, collection_id, created_by)
           SELECT 'L' || lpad(nextval('product_lot_seq')::text, 5, '0'),
                  ci.product_sku, $1, $2
             FROM collection_items ci
             JOIN product p ON p.sku = ci.product_sku
             CROSS JOIN LATERAL generate_series(1, GREATEST(ci.quantity, 0)) g
            WHERE ci.collection_id = $1
              AND ci.product_sku <> 'OTHER'`,
          [id, actorId]
        );
        await client.query(
          `UPDATE collections SET lots_generated_at = NOW() WHERE id = $1 AND lots_generated_at IS NULL`,
          [id]
        );
      }

      await client.query('COMMIT');
      return res.status(200).json(rows[0]);
    }

    // -------- DELETE --------
    if (method === 'DELETE') {
      // DELETE /api/collections?resource=item (legacy)
      if (query.resource === 'item') {
        // P28 (SEC1 review): a hard delete with no log line, like deleting the whole collection —
        // superadmin only, from the SIGNED login (never x-user-id / x-user-access). No screen calls
        // this: the collection page's "Remove" edits the draft list, which Save sends as a PATCH.
        const delLine = requireRoles(req, ['superadmin']);
        if (!delLine.ok) return res.status(delLine.status).json({ error: delLine.status === 403 ? 'Only a superadmin can remove a collection line' : delLine.error });
        const collection_items_id = toInt(body?.collection_items_id);
        if (!collection_items_id) return res.status(400).json({ error: 'collection_items_id is required' });

        // Just delete the record; no avg/stock rollback.
        await client.query(
          `DELETE FROM collection_items WHERE collection_items_id = $1`,
          [collection_items_id]
        );
        return res.status(204).end();
      }

      // DELETE /api/collections?id=...
      // SEC1 (27 Nov 2026): deleting a whole collection is superadmin only.
      const del = requireRoles(req, ['superadmin']);
      if (!del.ok) return res.status(del.status).json({ error: del.status === 403 ? 'Only a superadmin can delete a collection' : del.error });
      const { id } = query;
      if (!id) return res.status(400).json({ error: 'id is required' });
      await client.query(`DELETE FROM collections WHERE id=$1`, [id]);
      return res.status(204).end();
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error('collections API error:', e);
    try { await client.query('ROLLBACK'); } catch {}
    // P62: stopped by Postgres while allocating backorders during someone's save (nothing was saved) — once more.
    if (e?.code === '40P01' && !deps.retried) return await handler(req, res, sub, { ...deps, retried: true });
    return res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
}
