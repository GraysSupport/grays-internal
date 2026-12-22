// lib/backorders.js — P62 (owner request, 23 Dec 2026): backordered workorder items.
//
// A login that can create workorders ticks "Backorder" on a line whose product isn't in stock. The
// line then OWES units (workorder_items.backorder_qty) and takes no stock for them. The moment stock
// for that product rises, the waiting lines are filled — first backordered, first served — inside the
// same transaction, so nobody can get in ahead of the queue.
//
// Stock rises in three places, and each calls allocateBackorders():
//   collection  "Apply Stock & Cost" on a collection (its lots are assigned to the line too)
//   stock_edit  a product's stock changed by hand (how Brand New / supplier stock arrives)
//   returned    an item or workorder cancelled, giving its units back
//
// A line may be part-filled (3 owed, 2 arrive → 1 still owed). It can't be Completed while units are owed.
// Stock held by a line is always quantity − backorder_qty.
//
// The website (G25) never sells a promised unit:
//   • units of a collection NOT sent to the website yet are HELD BACK (website_held_qty): "Apply Stock
//     to Website" leaves them out (lib/wooCollection.js);
//   • units already sent are taken off as a normal sale of the workorder that received them. For a
//     website order (salesperson WB) that can't be decided automatically, so GS is asked to check.
//
// 42703/42P01-safe: before migration 0029 backordersReady() is false and nothing here runs.
import { getAuthUser } from './rbac.js';
import { isWorkshopRestricted } from './workshopAccess.js';
import { isWooStockSyncEnabled, isSkippedSku, skipSalespeople, queueWooStock, syncWorkorderWebsiteStock, outboxHasKind, outboxHasItemId } from './wooStock.js';
import { outboxHasCollection } from './wooCollection.js';

const num = (v) => { const n = Math.round(Number(v) * 1000) / 1000; return Number.isFinite(n) ? n : 0; }; // quantities may be per-kg
const two = (v) => (String(v ?? '').trim().toUpperCase() || 'NA').slice(0, 2);
const ALLOCATED_DAYS = 90;
const ALLOCATED_LIMIT = 200;

export const BACKORDER_NOT_COMPLETE = 'This item is still on backorder — it can be completed once all of its units have come in';

export class BackorderRefused extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Is migration 0029 applied? Ask BEFORE opening a transaction. */
export async function backordersReady(client) {
  const r = await client.query(
    `/* p62:ready */ SELECT to_regclass('public.backorder_allocations') IS NOT NULL
        AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.workorder_items') AND attname = 'backorder_qty' AND NOT attisdropped) AS ready`
  );
  return r.rows?.[0]?.ready === true;
}

// --- the rules (pure) ----------------------------------------------------------------------

/** `rows` in queue order → the rows that get something, with `give`. Strictly first come, first served. */
export function planAllocation(stock, rows) {
  let left = Math.max(0, num(stock));
  const out = [];
  for (const row of rows || []) {
    if (left <= 0) break;
    const give = Math.min(left, num(row.backorder_qty));
    if (give <= 0) continue;
    out.push({ ...row, give });
    left = num(left - give);
  }
  return out;
}

const dateKey = (d) => (d ? String(d instanceof Date ? d.toISOString() : d).slice(0, 10) : '9999-12-31');

/**
 * `waiting` in queue order + the collections still to come → each line's place in its product's queue
 * and the collection(s) its units are expected from (earliest collection to the first in line).
 */
export function planIncoming(waiting, incoming) {
  const pools = new Map();
  for (const c of [...(incoming || [])].sort((a, b) => dateKey(a.collection_date).localeCompare(dateKey(b.collection_date)) || Number(a.collection_id) - Number(b.collection_id))) {
    const k = String(c.sku).toUpperCase();
    if (!pools.has(k)) pools.set(k, []);
    pools.get(k).push({ ...c, left: num(c.quantity) });
  }
  const places = new Map();
  return (waiting || []).map((w) => {
    const k = String(w.sku).toUpperCase();
    const position = (places.get(k) || 0) + 1;
    places.set(k, position);
    let need = num(w.backorder_qty);
    const expected = [];
    for (const c of pools.get(k) || []) {
      if (need <= 0) break;
      const take = Math.min(need, c.left);
      if (take <= 0) continue;
      c.left = num(c.left - take);
      need = num(need - take);
      expected.push({ collection_id: Number(c.collection_id), name: c.name, collection_date: c.collection_date ?? null, status: c.status, quantity: take });
    }
    return { ...w, position, expected };
  });
}

// --- writing ---------------------------------------------------------------------------------

async function log(client, { workorderId, itemId, type, actorId, notes }) {
  await client.query(
    `INSERT INTO workorder_logs (workorder_id, workorder_items_id, event_type, user_id, notes_log) VALUES ($1, $2, $3, $4, $5)`,
    [workorderId, itemId, type, two(actorId), notes]
  );
}

/** Units a line ticked "Backorder" will owe: what isn't in stock now. Locks the product. */
export async function owedForBackorder(client, { sku, quantity }) {
  const qty = num(quantity);
  if (!(qty > 0)) throw new BackorderRefused(400, 'A backordered item needs a quantity of 1 or more');
  const r = await client.query(`/* p62:lock-product */ SELECT stock FROM product WHERE sku = $1 FOR UPDATE`, [sku]);
  if (!r.rows?.length) throw new Error(`Product not found: ${sku}`);
  const have = Math.max(0, num(r.rows[0].stock));
  if (have >= qty) throw new BackorderRefused(409, `${sku} is in stock (${have} available) — untick Backorder`);
  return num(qty - have);
}

/** Put a just-inserted line in the queue. */
export async function markBackordered(client, { workorderId, itemId, sku, quantity, owed, actorId }) {
  await client.query(
    `/* p62:mark */ UPDATE workorder_items SET backorder_qty = $1, backordered_at = clock_timestamp(), backordered_by = $2 WHERE workorder_items_id = $3`,
    [owed, two(actorId), itemId]
  );
  const taken = num(num(quantity) - owed);
  await log(client, { workorderId, itemId, type: 'ITEM_BACKORDERED', actorId, notes: `${owed} × ${sku} on backorder${taken > 0 ? ` (${taken} taken from stock)` : ''}` });
}

/** Units of this SKU in a collection that are neither sent to the website nor held back yet. */
async function unsentOnCollection(client, collectionId, sku) {
  // The same lock "Apply Stock to Website" takes, so a unit is never both held and sent.
  await client.query(`/* p62:lock-collection */ SELECT id FROM collections WHERE id = $1 FOR UPDATE`, [collectionId]);
  const r = await client.query(
    `/* p62:unsent */ SELECT
       COALESCE((SELECT SUM(GREATEST(quantity, 0)) FROM collection_items WHERE collection_id = $1 AND UPPER(product_sku) = UPPER($2)), 0)
     - COALESCE((SELECT SUM(qty) FROM woo_stock_outbox WHERE collection_id = $1 AND UPPER(sku) = UPPER($2) AND status <> 'cancelled'), 0)
     - COALESCE((SELECT SUM(website_held_qty) FROM backorder_allocations WHERE website_collection_id = $1 AND UPPER(sku) = UPPER($2) AND released_at IS NULL), 0) AS unsent`,
    [collectionId, sku]
  );
  return Math.max(0, num(r.rows?.[0]?.unsent));
}

/** What the website must be told about units just promised to a line. */
async function settleWebsite(client, row, give, pools, env) {
  const none = { held: 0, heldOn: null, queued: 0 };
  if (!isWooStockSyncEnabled(env)) return none;
  const sku = row.product_id;
  let held = 0;
  let heldOn = null;
  if (!isSkippedSku(sku, env) && pools?.length && await outboxHasCollection(client)) {
    for (const cid of pools) {
      const n = Math.min(give, await unsentOnCollection(client, cid, sku));
      if (n > 0) { held = n; heldOn = cid; break; } // one collection per allocation
    }
  }
  const sale = num(give - held);
  if (sale <= 0) return { held, heldOn, queued: 0 };
  if (skipSalespeople(env).has(String(row.salesperson ?? '').trim().toUpperCase())) {
    // Checkout took one off the website when the customer paid, but these units were then added to it:
    // whether one more has to come off depends on what the website showed. Never guessed.
    if (await outboxHasKind(client)) {
      const reason = `Backordered website order: ${sale} × ${sku} now set aside for it — check the website isn't still selling ${sale === 1 ? 'that unit' : 'those units'}, and take ${sale === 1 ? 'it' : 'them'} off by hand if so`;
      const withItem = await outboxHasItemId(client);
      await client.query(
        `INSERT INTO woo_stock_outbox (workorder_id, sku, qty, ${withItem ? 'workorder_items_id, ' : ''}kind, status, result, last_error)
         VALUES ($1, $2, $3, ${withItem ? '$4, ' : ''}'decrease', 'needs_human', '{"action":"manual"}'::jsonb, ${withItem ? '$5' : '$4'})`,
        withItem ? [row.workorder_id, sku, sale, row.workorder_items_id, reason] : [row.workorder_id, sku, sale, reason]
      );
      await log(client, { workorderId: row.workorder_id, itemId: row.workorder_items_id, type: 'WEBSITE_STOCK_SYNC', actorId: 'WB', notes: `Website stock NOT updated: ${reason}` });
      await client.query(`UPDATE workorder SET ecommerce = FALSE WHERE workorder_id = $1 AND ecommerce IS TRUE`, [row.workorder_id]);
    }
    return { held, heldOn, queued: 0 };
  }
  const queued = await queueWooStock(client, { workorderId: row.workorder_id, items: [{ product_id: sku, quantity: sale, workorder_items_id: row.workorder_items_id }] }, { env });
  return { held, heldOn, queued };
}

const SOURCE_TEXT = { stock_edit: 'a stock update', returned: 'returned stock' };

/**
 * INSIDE the transaction that raised stock: give what is in stock to the waiting lines, oldest first.
 * Safe to call when nothing is waiting or in stock. Call only when backordersReady().
 * `websitePools`: Map(SKU → [collection ids]) whose unsent website units these may be.
 * @returns {{allocated: Array<{workorder_id, invoice_id, sku, quantity, still_owed, lots}>, websiteWorkorderIds: number[]}}
 */
export async function allocateBackorders(client, skus, { source, collectionId = null, collectionName = '', websitePools = new Map(), actorId = '', env = process.env } = {}) {
  const allocated = [];
  const website = new Set();
  // Sorted, so two of these at once always lock products in the same order.
  for (const sku of [...new Set((skus || []).filter(Boolean).map(String))].sort()) {
    const p = await client.query(`/* p62:lock-product */ SELECT stock FROM product WHERE sku = $1 FOR UPDATE`, [sku]);
    const stock = num(p.rows?.[0]?.stock);
    if (stock <= 0) continue;
    const q = await client.query(
      `/* p62:queue */ SELECT wi.workorder_items_id, wi.workorder_id, wi.product_id, wi.quantity, wi.backorder_qty, w.salesperson, w.invoice_id
         FROM workorder_items wi JOIN workorder w ON w.workorder_id = wi.workorder_id
        WHERE wi.product_id = $1 AND wi.backorder_qty > 0 AND wi.status <> 'Canceled' AND w.status::text <> 'Cancelled'
        ORDER BY wi.backordered_at, wi.workorder_items_id
          FOR UPDATE OF wi`,
      [sku]
    );
    const plan = planAllocation(stock, q.rows);
    if (!plan.length) continue;
    const used = plan.reduce((s, r) => num(s + r.give), 0);
    await client.query(`/* p62:take-stock */ UPDATE product SET stock = $1 WHERE sku = $2`, [num(stock - used), sku]);
    for (const row of plan) {
      const owed = num(num(row.backorder_qty) - row.give);
      await client.query(`/* p62:fill-line */ UPDATE workorder_items SET backorder_qty = backorder_qty - $1 WHERE workorder_items_id = $2`, [row.give, row.workorder_items_id]);
      let lots = [];
      if (collectionId && Number.isInteger(row.give)) {
        // The collection's own lots, oldest first. Lots someone already scanned onto the line count.
        const r = await client.query(
          `/* p62:lots */ UPDATE product_lots SET status = 'Assigned', workorder_items_id = $1, updated_at = NOW()
            WHERE lot_id IN (
              SELECT lot_id FROM product_lots
               WHERE collection_id = $2 AND UPPER(product_sku) = UPPER($3) AND status = 'In Stock' AND workorder_items_id IS NULL
               ORDER BY lot_id
               LIMIT GREATEST(0, LEAST($5::int, $4::int - (SELECT COUNT(*)::int FROM product_lots WHERE workorder_items_id = $1 AND status = 'Assigned')))
                 FOR UPDATE)
          RETURNING lot_number`,
          [row.workorder_items_id, collectionId, sku, Math.floor(num(num(row.quantity) - owed)), row.give]
        );
        lots = (r.rows || []).map((x) => x.lot_number).sort();
      }
      const web = await settleWebsite(client, row, row.give, websitePools.get(sku), env);
      if (web.queued) website.add(Number(row.workorder_id));
      await client.query(
        `/* p62:allocation */ INSERT INTO backorder_allocations
           (workorder_items_id, workorder_id, sku, qty, source, collection_id, lot_numbers, website_held_qty, website_collection_id, allocated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [row.workorder_items_id, row.workorder_id, sku, row.give, source, collectionId, lots, web.held, web.heldOn, two(actorId)]
      );
      const from = source === 'collection' ? `collection ${collectionName || ''} #${collectionId}`.replace(/\s+/g, ' ') : SOURCE_TEXT[source] || source;
      await log(client, {
        workorderId: row.workorder_id, itemId: row.workorder_items_id, type: 'BACKORDER_ALLOCATED', actorId,
        notes: `${row.give} × ${sku} came in from ${from}${lots.length ? ` (lot ${lots.join(', ')})` : ''}${owed > 0 ? ` — ${owed} still on backorder` : ' — backorder filled'}`,
      });
      allocated.push({ workorder_id: Number(row.workorder_id), invoice_id: row.invoice_id, sku, quantity: row.give, still_owed: owed, lots });
    }
  }
  return { allocated, websiteWorkorderIds: [...website] };
}

/**
 * INSIDE a cancel: lines that were ever backordered give their units back in the pieces they came in.
 * `items`: the cancelled items [{ workorder_items_id, product_id, quantity (units held), is_custom, backordered }].
 * Returns what the website add-back should see — one entry per piece the website was told about, so each
 * finds its own sale row — and the collections whose held-back units are free again.
 */
export async function releaseCancelledLines(client, items) {
  const websiteItems = [];
  const websitePools = new Map();
  for (const it of items || []) {
    if (!it.backordered) { websiteItems.push(it); continue; }
    const { rows } = await client.query(
      `/* p62:release */ UPDATE backorder_allocations SET released_at = NOW()
        WHERE workorder_items_id = $1 AND released_at IS NULL RETURNING qty, website_held_qty, website_collection_id`,
      [it.workorder_items_id]
    );
    let atStart = num(it.quantity); // units taken from stock when the line was created
    for (const a of rows || []) {
      atStart = num(atStart - num(a.qty));
      const held = num(a.website_held_qty);
      if (num(num(a.qty) - held) > 0) websiteItems.push({ ...it, quantity: num(num(a.qty) - held) });
      if (held > 0 && a.website_collection_id != null) {
        const ids = websitePools.get(it.product_id) || [];
        if (!ids.includes(a.website_collection_id)) ids.push(a.website_collection_id);
        websitePools.set(it.product_id, ids);
      }
    }
    if (atStart > 0) websiteItems.push({ ...it, quantity: atStart });
    await client.query(
      `/* p62:free-lots */ UPDATE product_lots SET status = 'In Stock', workorder_items_id = NULL, updated_at = NOW()
        WHERE workorder_items_id = $1 AND status = 'Assigned'`,
      [it.workorder_items_id]
    );
  }
  return { websiteItems, websitePools };
}

/**
 * After a cancel and the re-allocation of its units: units that were held back from the website and that
 * no other backorder took are for sale again, but only "Apply Stock to Website" on their collection lists them.
 */
export async function noteUnitsToList(client, workorderId, websitePools) {
  for (const [sku, ids] of websitePools || []) {
    for (const cid of ids) {
      const left = await unsentOnCollection(client, cid, sku);
      if (left > 0) await log(client, { workorderId, itemId: null, type: 'WEBSITE_STOCK_SYNC', actorId: 'WB', notes: `Website stock NOT updated: ${sku} was held back from the website for this backorder — ${left} now left to send on collection #${cid} (Apply Stock to Website)` });
    }
  }
}

/**
 * INSIDE a reopen: a line that was backordered goes back in the queue owing everything, at its original
 * place, and takes no stock itself — allocateBackorders() then fills it from what is in stock.
 */
export async function requeueLines(client, itemIds) {
  if (!itemIds?.length) return;
  await client.query(
    `/* p62:requeue */ UPDATE workorder_items SET backorder_qty = quantity, status = 'Not in Workshop', in_workshop = NULL
      WHERE workorder_items_id = ANY($1::int[]) AND backordered_at IS NOT NULL`,
    [itemIds]
  );
}

/** Are any live items of this workorder still owed units? */
export async function workorderHasBackorder(client, workorderId) {
  const r = await client.query(
    `/* p62:wo-owed */ SELECT 1 FROM workorder_items WHERE workorder_id = $1 AND backorder_qty > 0 AND status <> 'Canceled' LIMIT 1`,
    [workorderId]
  );
  return (r.rowCount || 0) > 0;
}

/**
 * AFTER the commit: send the website updates of the workorders that received units. Best-effort; anything
 * not reached in the time budget stays queued for the Retry button and the daily job.
 */
export async function syncAllocatedWorkorders(client, workorderIds, { env = process.env, sync, budgetMs = 20000 } = {}) {
  const send = sync || ((c, id) => syncWorkorderWebsiteStock(c, id, { env }));
  const until = Date.now() + budgetMs;
  for (const id of workorderIds || []) {
    if (Date.now() >= until) break;
    try { await send(client, id); } catch (err) { console.error('backorder website sync failed:', err?.message); }
  }
}

// --- reading ---------------------------------------------------------------------------------

async function loadWaiting(client) {
  const { rows } = await client.query(
    `/* p62:waiting */ SELECT wi.workorder_items_id, wi.workorder_id, w.invoice_id, w.salesperson, c.name AS customer_name,
            wi.product_id AS sku, COALESCE(p.name, wi.product_id) AS product_name, wi.quantity::float AS quantity,
            wi.backorder_qty::float AS backorder_qty, wi.backordered_at, wi.backordered_by, w.estimated_completion::text AS estimated_completion
       FROM workorder_items wi
       JOIN workorder w ON w.workorder_id = wi.workorder_id
       LEFT JOIN customers c ON c.id = w.customer_id
       LEFT JOIN product p ON p.sku = wi.product_id
      WHERE wi.backorder_qty > 0 AND wi.status <> 'Canceled' AND w.status::text <> 'Cancelled'
      ORDER BY wi.backordered_at, wi.workorder_items_id`
  );
  return rows;
}

/** Collections whose stock hasn't been applied yet. Old completed ones (before lots, Jul 2026) never will be. */
async function loadIncoming(client, skus) {
  const { rows } = await client.query(
    `/* p62:incoming */ SELECT co.id AS collection_id, co.name, co.status::text AS status, co.collection_date::text AS collection_date,
            UPPER(ci.product_sku) AS sku, SUM(ci.quantity)::float AS quantity
       FROM collections co JOIN collection_items ci ON ci.collection_id = co.id
      WHERE co.inventory_applied_at IS NULL AND (co.status::text <> 'Completed' OR co.lots_generated_at IS NOT NULL)
        AND UPPER(ci.product_sku) = ANY($1) AND ci.quantity > 0
      GROUP BY co.id, UPPER(ci.product_sku)`,
    [skus.map((s) => String(s).toUpperCase())]
  );
  return rows;
}

/** Brand New products come from a supplier, not a collection (P35, migration 0025). */
async function loadSuppliers(client, skus) {
  const has = await client.query(`/* p62:has-suppliers */ SELECT to_regclass('public.supplier_products') IS NOT NULL AS ready`);
  if (has.rows?.[0]?.ready !== true) return new Map();
  const { rows } = await client.query(`/* p62:suppliers */ SELECT sku, supplier, supplier_stock, lead_time_text FROM supplier_products WHERE sku = ANY($1)`, [skus]);
  return new Map(rows.map((r) => [r.sku, { name: r.supplier, stock: r.supplier_stock, lead_time: r.lead_time_text ? `${r.lead_time_text} from first payment` : null }]));
}

async function loadAllocated(client) {
  const { rows } = await client.query(
    `/* p62:allocated */ SELECT a.id, a.workorder_items_id, a.workorder_id, w.invoice_id, w.salesperson, c.name AS customer_name, a.sku,
            COALESCE(p.name, a.sku) AS product_name, a.qty::float AS quantity, wi.backorder_qty::float AS still_owed,
            a.source, a.collection_id, co.name AS collection_name, a.lot_numbers, a.allocated_at, a.allocated_by
       FROM backorder_allocations a
       JOIN workorder w ON w.workorder_id = a.workorder_id
       JOIN workorder_items wi ON wi.workorder_items_id = a.workorder_items_id
       LEFT JOIN customers c ON c.id = w.customer_id
       LEFT JOIN product p ON p.sku = a.sku
       LEFT JOIN collections co ON co.id = a.collection_id
      WHERE a.released_at IS NULL AND a.allocated_at > NOW() - INTERVAL '${ALLOCATED_DAYS} days'
      ORDER BY a.allocated_at DESC, a.id DESC LIMIT ${ALLOCATED_LIMIT}`
  );
  return rows;
}

/**
 * GET /api/backorders            → { ready, waiting: [...], allocated: [...] }
 * GET /api/backorders?summary=1  → { ready, waiting_by_sku: { SKU: units owed } } (the Backorder tick)
 * Any login except workshop logins — the same people who can create workorders. No money, no contact details.
 */
export async function handleBackorders(req, res, { getClient }) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const auth = getAuthUser(req);
  if (!auth || !auth.id) return res.status(401).json({ error: 'Please sign in again' });
  if (isWorkshopRestricted(auth)) return res.status(403).json({ error: 'Backorders are not available to workshop logins' });
  const client = await getClient();
  try {
    const summary = String(req.query?.summary || '') === '1';
    if (!(await backordersReady(client))) {
      return res.status(200).json(summary ? { ready: false, waiting_by_sku: {} } : { ready: false, waiting: [], allocated: [] });
    }
    const waiting = await loadWaiting(client);
    if (summary) {
      const bySku = {};
      for (const w of waiting) bySku[w.sku] = num((bySku[w.sku] || 0) + w.backorder_qty);
      return res.status(200).json({ ready: true, waiting_by_sku: bySku });
    }
    const skus = [...new Set(waiting.map((w) => w.sku))];
    const incoming = skus.length ? await loadIncoming(client, skus) : [];
    const suppliers = skus.length ? await loadSuppliers(client, skus) : new Map();
    return res.status(200).json({
      ready: true,
      waiting: planIncoming(waiting, incoming).map((w) => ({ ...w, supplier: suppliers.get(w.sku) || null })),
      allocated: await loadAllocated(client),
    });
  } catch (err) {
    console.error('backorders error:', err);
    return res.status(500).json({ error: 'Could not load backorders' });
  } finally {
    client.release();
  }
}
