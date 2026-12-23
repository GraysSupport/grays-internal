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
//   • units still owed when a collection's stock hasn't been applied are kept back too, so the website
//     button can be pressed first, as the owner usually does;
//   • units of such a collection that ARE already on the website come off it the moment the line is
//     backordered (backorder_website_qty), not when the stock is applied;
//   • a cancelled order's unit that goes to a backorder stays off the website (its sale row moves);
//   • units already sent are taken off as a normal sale of the workorder that received them. For a
//     website order (salesperson WB) that can't be decided automatically, so GS is asked to check.
//
// "Other" (custom) items can be on backorder too, but nothing tells the portal when one comes in: they owe their
// whole quantity, are never filled automatically, and someone marks them as arrived (markArrived).
//
// 42703/42P01-safe: before migration 0029 backordersReady() is false and nothing here runs.
import { getAuthUser } from './rbac.js';
import { isWorkshopRestricted } from './workshopAccess.js';
import { isWooStockSyncEnabled, isSkippedSku, skipSalespeople, queueWooStock, syncWorkorderWebsiteStock, outboxHasKind, outboxHasItemId } from './wooStock.js';
import { queueWebsiteAddBack } from './wooRestock.js';
import { outboxHasCollection } from './wooCollection.js';

const num = (v) => { const n = Math.round(Number(v) * 1000) / 1000; return Number.isFinite(n) ? n : 0; }; // quantities may be per-kg
const two = (v) => (String(v ?? '').trim().toUpperCase() || 'NA').slice(0, 2);
const isCustom = (line) => Boolean(line?.is_custom); // "Other" items: no stock, no lots, never on the website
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
    if (isCustom(w)) return { ...w, position: null, expected: [] };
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
export async function markBackordered(client, { workorderId, itemId, sku, name = '', quantity, owed, actorId }) {
  await client.query(
    `/* p62:mark */ UPDATE workorder_items SET backorder_qty = $1, backordered_at = clock_timestamp(), backordered_by = $2 WHERE workorder_items_id = $3`,
    [owed, two(actorId), itemId]
  );
  const taken = num(num(quantity) - owed);
  await log(client, { workorderId, itemId, type: 'ITEM_BACKORDERED', actorId, notes: `${owed} × ${name || sku} on backorder${taken > 0 ? ` (${taken} taken from stock)` : ''}` });
}

/**
 * INSIDE a save: units of an item already on the workorder turn out not to be in stock, so they go on
 * backorder from now. The units were never there, so portal stock is NOT given back. `line` is the locked
 * workorder_items row. Returns website units queued (claims on a collection that is already listed).
 */
export async function raiseBackorder(client, line, units, { workorderId, salesperson, actorId, env = process.env }) {
  const sku = line.product_id;
  const n = num(units);
  const quantity = num(line.quantity);
  if (!isCustom(line) && sku === 'OTHER') throw new BackorderRefused(400, 'Pick a product, or enter it as an Other item');
  if (!(n > 0) || n > quantity) throw new BackorderRefused(400, `Choose between 1 and ${quantity} to backorder`);
  const what = isCustom(line) ? line.custom_description || 'Other item' : sku;
  if (isCustom(line) ? num(line.backorder_qty) > 0 : line.backordered_at != null) throw new BackorderRefused(409, `${what} has already been on backorder on this workorder — reload the page`);
  if (line.status !== 'Not in Workshop') throw new BackorderRefused(409, `${what} is ${line.status} — only an item that is Not in Workshop can go on backorder`);
  if (isCustom(line)) {
    await undoArrivals(client, line, n);
    await setOwed(client, line, n, actorId);
    await log(client, { workorderId, itemId: line.workorder_items_id, type: 'ITEM_BACKORDERED', actorId, notes: `${n} × ${what} put on backorder` });
    return 0;
  }
  const lots = await client.query(`/* p62:lots-on-line */ SELECT COUNT(*)::int AS n FROM product_lots WHERE workorder_items_id = $1 AND status = 'Assigned'`, [line.workorder_items_id]);
  if (Number(lots.rows?.[0]?.n || 0) > num(quantity - n)) throw new BackorderRefused(409, `${sku} has a lot assigned — release the lot first if the item isn't here`);
  const p = await client.query(`/* p62:lock-product */ SELECT stock FROM product WHERE sku = $1 FOR UPDATE`, [sku]);
  const have = num(p.rows?.[0]?.stock);
  if (have > 0) throw new BackorderRefused(409, `${sku} has ${have} in stock, so it doesn't need a backorder. If that count is wrong, correct it on Products first`);
  await setOwed(client, line, n, actorId);
  await log(client, { workorderId, itemId: line.workorder_items_id, type: 'ITEM_BACKORDERED', actorId, notes: `${n} × ${sku} put on backorder: not in stock after all` });
  await settleMissingSale(client, line.workorder_items_id, n, env);
  return claimListedUnits(client, { workorder_id: workorderId, workorder_items_id: line.workorder_items_id, product_id: sku, salesperson }, { env });
}

const setOwed = (client, line, units, actorId) => client.query(
  `/* p62:raise */ UPDATE workorder_items SET backorder_qty = $1, backordered_at = clock_timestamp(), backordered_by = $2 WHERE workorder_items_id = $3`,
  [units, two(actorId), line.workorder_items_id]
);

/** An Other item marked as arrived by mistake: take the units put back on backorder off its arrivals, newest first. */
async function undoArrivals(client, line, units) {
  const { rows } = await client.query(
    `/* p63:arrivals */ SELECT id, qty FROM backorder_allocations WHERE workorder_items_id = $1 AND released_at IS NULL ORDER BY id DESC FOR UPDATE`,
    [line.workorder_items_id]
  );
  let left = num(units);
  for (const r of rows) {
    if (!(left > 0)) break;
    const qty = num(r.qty);
    if (qty <= left) await client.query(`/* p63:undo */ UPDATE backorder_allocations SET released_at = NOW() WHERE id = $1`, [r.id]);
    else await client.query(`/* p63:undo-part */ UPDATE backorder_allocations SET qty = $1 WHERE id = $2`, [num(qty - left), r.id]);
    left = num(left - qty);
  }
}

/**
 * INSIDE a save: units of an "Other" item came in. Only a person can say so. Real products are filled when their
 * stock goes up, so they are refused here. `line` is the locked workorder_items row; `of` is what the page showed as
 * still owed, so two people can't count the same arrival twice. Returns what is still owed.
 */
export async function markArrived(client, line, units, { workorderId, actorId, of }) {
  if (!isCustom(line)) throw new BackorderRefused(400, 'Only Other items are marked as arrived. Products are filled when their stock comes in');
  const owed = num(line.backorder_qty);
  const n = num(units);
  if (!(owed > 0)) throw new BackorderRefused(409, 'This item is no longer on backorder — reload the page');
  if (of === undefined || num(of) !== owed) throw new BackorderRefused(409, `${owed} still on backorder: this changed since you opened the page — reload it`);
  if (!(n > 0) || n > owed) throw new BackorderRefused(400, `Choose between 1 and ${owed} to mark as arrived`);
  const left = num(owed - n);
  await client.query(`/* p63:arrived */ UPDATE workorder_items SET backorder_qty = $1 WHERE workorder_items_id = $2`, [left, line.workorder_items_id]);
  // source 'stock_edit' = entered by hand (the screen says "Marked as arrived" for an Other item).
  await client.query(
    `/* p62:allocation */ INSERT INTO backorder_allocations (workorder_items_id, workorder_id, sku, qty, source, allocated_by) VALUES ($1, $2, $3, $4, 'stock_edit', $5)`,
    [line.workorder_items_id, workorderId, line.product_id, n, two(actorId)]
  );
  await log(client, { workorderId, itemId: line.workorder_items_id, type: 'BACKORDER_ALLOCATED', actorId, notes: `${n} × ${line.custom_description || 'Other item'} marked as arrived${left > 0 ? ` — ${left} still on backorder` : ' — backorder filled'}` });
  return left;
}

/**
 * The website sale of units that were never there stands (they must not go back on sale if this workorder is
 * cancelled later): it is marked as already reversed. The new units get their own sale when they arrive.
 */
async function settleMissingSale(client, itemId, units, env) {
  if (!isWooStockSyncEnabled(env) || !(await outboxHasKind(client)) || !(await outboxHasItemId(client))) return;
  const { rows } = await client.query(
    `/* p62:missing-sales */ SELECT o.id, o.qty FROM woo_stock_outbox o
      WHERE o.workorder_items_id = $1 AND o.kind = 'decrease' AND o.status <> 'cancelled'
        AND NOT EXISTS (SELECT 1 FROM woo_stock_outbox i WHERE i.reverses_id = o.id AND i.status <> 'cancelled')
      ORDER BY o.id FOR UPDATE`,
    [itemId]
  );
  let left = units;
  for (const o of rows || []) {
    if (left <= 0) break;
    const n = Math.min(left, num(o.qty));
    const id = n < num(o.qty) ? await splitSale(client, o.id, n) : o.id;
    await client.query(
      `/* p62:missing-settled */ INSERT INTO woo_stock_outbox (workorder_id, workorder_items_id, sku, qty, kind, reverses_id, status, result, sent_at)
       SELECT workorder_id, workorder_items_id, sku, qty, 'increase', id, 'sent', '{"action":"not_in_stock"}'::jsonb, NOW() FROM woo_stock_outbox WHERE id = $1`,
      [id]
    );
    left = num(left - n);
  }
}

/** Split `n` units off a sale row into its own row (same line, same state). Returns the new row's id. */
async function splitSale(client, id, n) {
  const r = await client.query(
    `/* p62:spare-split */ INSERT INTO woo_stock_outbox (workorder_id, workorder_items_id, sku, qty, kind, status, result, last_error, sent_at)
     SELECT workorder_id, workorder_items_id, sku, $1, kind, status, result, last_error, sent_at FROM woo_stock_outbox WHERE id = $2 RETURNING id`,
    [n, id]
  );
  await client.query(`/* p62:spare-rest */ UPDATE woo_stock_outbox SET qty = qty - $1 WHERE id = $2`, [n, id]);
  return r.rows?.[0]?.id;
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

/**
 * Units a cancelled order had already taken off the website go straight to the next backorder: its sale row
 * MOVES to the workorder that now has them, so nothing is sent to the website at all (an add-back followed
 * by a new sale could be sent out of order, or half fail, and leave a promised unit on sale).
 * `from` = one returned piece { workorder_id, workorder_items_id, qty, salesperson, ecommerce, backordered }.
 * @returns {{moved:number, queued:boolean}|null} null = no usable record: treat it as an ordinary sale
 */
async function moveSale(client, from, row, want, env) {
  const isWeb = (sp) => skipSalespeople(env).has(String(sp ?? '').trim().toUpperCase());
  const revivable = async (n) => {
    if (from.backordered) return; // a backordered line is sold afresh when it is filled again
    // If the cancelled order is reopened it takes stock again, and this closed row is revived as its sale.
    await client.query(
      `/* p62:revivable */ INSERT INTO woo_stock_outbox (workorder_id, workorder_items_id, sku, qty, kind, status, last_error)
       VALUES ($1, $2, $3, $4, 'decrease', 'cancelled', $5)`,
      [from.workorder_id, from.workorder_items_id, row.product_id, n, `Cancelled — its stock went to the backorder on workorder ${row.workorder_id}`]
    );
  };
  if (!(await outboxHasKind(client)) || !(await outboxHasItemId(client))) return null;
  const sku = row.product_id;
  const { rows } = await client.query(
    `/* p62:sale-to-move */ SELECT o.id, o.qty, o.status, o.result FROM woo_stock_outbox o
      WHERE o.workorder_id = $1 AND o.sku = $2 AND o.kind = 'decrease' AND o.status <> 'cancelled'
        AND (o.workorder_items_id IS NULL OR o.workorder_items_id = $3)
        AND NOT EXISTS (SELECT 1 FROM woo_stock_outbox i WHERE i.reverses_id = o.id AND i.status <> 'cancelled')
      ORDER BY (o.workorder_items_id = $3) DESC NULLS LAST, (o.qty = $4) DESC, o.id DESC LIMIT 1 FOR UPDATE`,
    [from.workorder_id, sku, from.workorder_items_id, from.qty]
  );
  const sale = rows?.[0];
  const web = (notes) => log(client, { workorderId: row.workorder_id, itemId: row.workorder_items_id, type: 'WEBSITE_STOCK_SYNC', actorId: 'WB', notes });
  if (!sale) {
    if (from.ecommerce !== true) return null;
    // From before the website sync: GS took it off by hand, so it is already off.
    await client.query(
      `/* p62:move-by-hand */ INSERT INTO woo_stock_outbox (workorder_id, workorder_items_id, sku, qty, kind, status, result, sent_at)
       VALUES ($1, $2, $3, $4, 'decrease', 'sent', '{"action":"decrease","moved":true}'::jsonb, NOW())`,
      [row.workorder_id, row.workorder_items_id, sku, want]
    );
    await revivable(want);
    return { moved: want, queued: false };
  }
  const unsent = ['pending', 'failed'].includes(sale.status);
  // Not sent yet: the sync decides by the salesperson, so an ordinary sale can't become a website order's.
  if (unsent && !isWeb(from.salesperson) && isWeb(row.salesperson)) return null;
  // The other way round: checkout already took it, so there is nothing left to send.
  const settled = unsent && isWeb(from.salesperson) && !isWeb(row.salesperson);
  const n = Math.min(want, num(sale.qty));
  let movedId = sale.id;
  if (n === num(sale.qty)) {
    await client.query(`/* p62:move-sale */ UPDATE woo_stock_outbox SET workorder_id = $1, workorder_items_id = $2 WHERE id = $3`, [row.workorder_id, row.workorder_items_id, sale.id]);
  } else {
    const split = await client.query(
      `/* p62:split-sale */ INSERT INTO woo_stock_outbox (workorder_id, workorder_items_id, sku, qty, kind, status, result, last_error, sent_at)
       SELECT $1, $2, sku, $3, kind, status, result, last_error, sent_at FROM woo_stock_outbox WHERE id = $4 RETURNING id`,
      [row.workorder_id, row.workorder_items_id, n, sale.id]
    );
    movedId = split.rows?.[0]?.id;
    await client.query(`/* p62:split-rest */ UPDATE woo_stock_outbox SET qty = qty - $1 WHERE id = $2`, [n, sale.id]);
  }
  if (settled) {
    await client.query(
      `/* p62:settled */ UPDATE woo_stock_outbox SET status = 'sent', result = '{"action":"none","moved":true}'::jsonb, sent_at = NOW()
        WHERE id = $1`,
      [movedId]
    );
  }
  await revivable(n);
  const act = (typeof sale.result === 'string' ? JSON.parse(sale.result) : sale.result)?.action;
  const websiteOrder = act === 'none' || act === 'soldout_only' || isWeb(from.salesperson);
  if (websiteOrder) {
    await web(`Website stock NOT updated: ${n} × ${sku} came from a cancelled website order (workorder ${from.workorder_id}) and must stay off sale. If that order is cancelled or refunded in WooCommerce, WooCommerce puts the stock back — take it off by hand`);
    await client.query(`UPDATE workorder SET ecommerce = FALSE WHERE workorder_id = $1 AND ecommerce IS TRUE`, [row.workorder_id]);
  } else {
    await web(`Website stock: ${n} × ${sku} came from cancelled workorder ${from.workorder_id} — it stays off the website, nothing to send`);
  }
  return { moved: n, queued: unsent && !settled };
}

/** An ordinary website sale of `qty` units for this line. A website order (WB) can't be decided here: GS checks. */
async function sellOnWebsite(client, row, qty, env) {
  const sku = row.product_id;
  if (!skipSalespeople(env).has(String(row.salesperson ?? '').trim().toUpperCase())) {
    return (await queueWooStock(client, { workorderId: row.workorder_id, items: [{ product_id: sku, quantity: qty, workorder_items_id: row.workorder_items_id }] }, { env })) > 0;
  }
  // Checkout took one off the website when the customer paid, but these units were then added to it:
  // whether one more has to come off depends on what the website showed. Never guessed.
  if (await outboxHasKind(client)) {
    const reason = `Backordered website order: ${qty} × ${sku} now set aside for it — check the website isn't still selling ${qty === 1 ? 'that unit' : 'those units'}, and take ${qty === 1 ? 'it' : 'them'} off by hand if so`;
    const withItem = await outboxHasItemId(client);
    await client.query(
      `INSERT INTO woo_stock_outbox (workorder_id, sku, qty, ${withItem ? 'workorder_items_id, ' : ''}kind, status, result, last_error)
       VALUES ($1, $2, $3, ${withItem ? '$4, ' : ''}'decrease', 'needs_human', '{"action":"manual"}'::jsonb, ${withItem ? '$5' : '$4'})`,
      withItem ? [row.workorder_id, sku, qty, row.workorder_items_id, reason] : [row.workorder_id, sku, qty, reason]
    );
    await log(client, { workorderId: row.workorder_id, itemId: row.workorder_items_id, type: 'WEBSITE_STOCK_SYNC', actorId: 'WB', notes: `Website stock NOT updated: ${reason}` });
    await client.query(`UPDATE workorder SET ecommerce = FALSE WHERE workorder_id = $1 AND ecommerce IS TRUE`, [row.workorder_id]);
  }
  return false;
}

/** Hand returned website sales to `row`, up to `want`. Uses up `returned` in place. */
async function takeReturned(client, row, want, returned, env) {
  let left = want;
  let queued = false;
  for (const from of returned || []) {
    while (left > 0 && from.product_id === row.product_id && num(from.quantity) > 0) {
      const r = await moveSale(client, { ...from, qty: num(from.quantity) }, row, Math.min(left, num(from.quantity)), env);
      if (!r) break;
      from.quantity = num(num(from.quantity) - r.moved);
      left = num(left - r.moved);
      queued = queued || r.queued;
    }
  }
  return { left, queued };
}

/**
 * What the website must be told about units just promised to a line, in this order:
 *   1. never sent to the website → held back on exactly the collection they came from (`holds`, used up in place);
 *   2. already taken off when the line was backordered (its claims) → nothing;
 *   3. returned by a cancelled order → that order's sale moves here;
 *   4. otherwise → an ordinary sale of this workorder.
 * `claims` = units the line still claims for what it is still owed; `spare` = claims it no longer needs, because
 * its units came from somewhere else.
 * @returns {{parts: Array<{qty, held, heldOn}>, queued: boolean, claims: number, spare: number}} one part per allocation row
 */
async function settleWebsite(client, row, give, { holds, returned, env }) {
  const owed = num(num(row.backorder_qty) - give);
  let claims = num(row.backorder_website_qty);
  if (!isWooStockSyncEnabled(env)) return { parts: [{ qty: give, held: 0, heldOn: null }], queued: false, claims: Math.min(claims, owed), spare: 0 };
  const sku = row.product_id;
  let left = give;
  const parts = [];
  if (left > 0 && !isSkippedSku(sku, env) && await outboxHasCollection(client)) {
    for (const h of holds || []) {
      if (left <= 0) break;
      const n = Math.min(left, num(h.qty), await unsentOnCollection(client, h.id, sku));
      if (n > 0) { parts.push({ qty: n, held: n, heldOn: h.id }); h.qty = num(h.qty - n); left = num(left - n); }
    }
  }
  if (left > 0) parts.push({ qty: left, held: 0, heldOn: null });
  const used = Math.min(left, claims);
  claims = num(claims - used);
  const taken = await takeReturned(client, row, num(left - used), returned, env);
  let { queued } = taken;
  if (taken.left > 0) queued = (await sellOnWebsite(client, row, taken.left, env)) || queued;
  const spare = Math.max(0, num(claims - owed));
  return { parts, queued, claims: num(claims - spare), spare };
}

/**
 * A line still owed units while a collection of that product is ALREADY on the website (listed before its
 * stock is applied): take those units off now, so the website can't sell what was just promised.
 * `line` = { workorder_id, workorder_items_id, product_id, salesperson }. Returns the units taken off.
 */
export async function claimListedUnits(client, line, { env = process.env } = {}) {
  if (isCustom(line) || !isWooStockSyncEnabled(env) || !(await outboxHasCollection(client))) return 0;
  const r = await client.query(
    `/* p62:listed */ SELECT
       COALESCE((SELECT SUM(o.qty) FROM woo_stock_outbox o JOIN collections c ON c.id = o.collection_id
                  WHERE UPPER(o.sku) = UPPER($1) AND o.status <> 'cancelled' AND c.inventory_applied_at IS NULL
                    AND (c.status::text <> 'Completed' OR c.lots_generated_at IS NOT NULL)), 0)
     - COALESCE((SELECT SUM(wi.backorder_website_qty) FROM workorder_items wi WHERE wi.product_id = $1 AND wi.status <> 'Canceled'), 0) AS listed,
       (SELECT backorder_qty - backorder_website_qty FROM workorder_items WHERE workorder_items_id = $2) AS owed`,
    [line.product_id, line.workorder_items_id]
  );
  const n = Math.min(num(r.rows?.[0]?.listed), num(r.rows?.[0]?.owed));
  if (!(n > 0)) return 0;
  // A website order (WB) queues too: the sync records that checkout already took it.
  const queued = await queueWooStock(client, { workorderId: line.workorder_id, items: [{ product_id: line.product_id, quantity: n, workorder_items_id: line.workorder_items_id }] }, { env });
  if (!queued) return 0;
  await client.query(`/* p62:claimed */ UPDATE workorder_items SET backorder_website_qty = backorder_website_qty + $1 WHERE workorder_items_id = $2`, [n, line.workorder_items_id]);
  return n;
}

const QUEUE_SQL = `/* p62:queue */ SELECT wi.workorder_items_id, wi.workorder_id, wi.product_id, wi.quantity, wi.backorder_qty, wi.backorder_website_qty, w.salesperson, w.invoice_id
         FROM workorder_items wi JOIN workorder w ON w.workorder_id = wi.workorder_id
        WHERE wi.product_id = $1 AND wi.backorder_qty > 0 AND NOT wi.is_custom AND wi.status <> 'Canceled' AND w.status::text <> 'Cancelled'
        ORDER BY wi.backordered_at, wi.workorder_items_id
          FOR UPDATE OF wi`;

/**
 * After a cancel's units were given out: a cancelled line may also have taken units off the website that
 * hadn't come in yet. The next lines waiting for those same units keep them off.
 * @returns {number[]} workorders with something to send
 */
export async function passOnClaims(client, returned, { env = process.env } = {}) {
  const ids = new Set();
  if (!isWooStockSyncEnabled(env)) return [];
  for (const sku of [...new Set((returned || []).filter((x) => num(x.quantity) > 0).map((x) => x.product_id))].sort()) {
    for (const row of (await client.query(QUEUE_SQL, [sku])).rows || []) {
      const want = num(num(row.backorder_qty) - num(row.backorder_website_qty));
      if (want <= 0) continue;
      const r = await takeReturned(client, row, want, returned, env);
      const got = num(want - r.left);
      if (got > 0) await client.query(`/* p62:claimed */ UPDATE workorder_items SET backorder_website_qty = backorder_website_qty + $1 WHERE workorder_items_id = $2`, [got, row.workorder_items_id]);
      if (r.queued) ids.add(Number(row.workorder_id));
    }
  }
  return [...ids];
}

/**
 * Claims a line no longer needs (its units came from another collection): the next line waiting for the
 * claimed units keeps them off the website; with nobody waiting they go back on sale.
 */
async function settleSpares(client, spares, env) {
  if (!spares.length) return [];
  const ids = new Set(await passOnClaims(client, spares, { env }));
  for (const it of spares.filter((x) => num(x.quantity) > 0)) {
    // Its own row for the add-back to reverse, when the claim's sale covered more than this.
    const r = await client.query(
      `/* p62:spare-row */ SELECT o.id, o.qty FROM woo_stock_outbox o
        WHERE o.workorder_items_id = $1 AND o.kind = 'decrease' AND o.status <> 'cancelled' AND o.qty >= $2
          AND NOT EXISTS (SELECT 1 FROM woo_stock_outbox i WHERE i.reverses_id = o.id AND i.status <> 'cancelled')
        ORDER BY o.qty, o.id LIMIT 1 FOR UPDATE`,
      [it.workorder_items_id, it.quantity]
    );
    if (r.rows?.[0] && num(r.rows[0].qty) > it.quantity) await splitSale(client, r.rows[0].id, it.quantity);
    if (await queueWebsiteAddBack(client, { workorderId: it.workorder_id, items: [it], salesperson: it.salesperson, ecommerce: false }, { env })) ids.add(it.workorder_id);
  }
  return [...ids];
}

const SOURCE_TEXT = { stock_edit: 'a stock update', returned: 'returned stock' };

/**
 * INSIDE the transaction that raised stock: give what is in stock to the waiting lines, oldest first.
 * Safe to call when nothing is waiting or in stock. Call only when backordersReady().
 * `returned`: pieces of a cancelled order { workorder_id, workorder_items_id, product_id, quantity, salesperson,
 *   ecommerce, backordered }, and `holds`: Map(SKU → [{ id, qty }]) units it held back on a collection — each `quantity` is reduced by what was passed on, so the caller adds back the rest.
 * @returns {{allocated: Array<{workorder_id, invoice_id, sku, quantity, still_owed, lots}>, websiteWorkorderIds: number[]}}
 */
export async function allocateBackorders(client, skus, { source, collectionId = null, collectionName = '', returned = [], holds = new Map(), actorId = '', env = process.env } = {}) {
  const allocated = [];
  const website = new Set();
  // Sorted, so two of these at once always lock products in the same order.
  for (const sku of [...new Set((skus || []).filter(Boolean).map(String))].sort()) {
    const p = await client.query(`/* p62:lock-product */ SELECT stock FROM product WHERE sku = $1 FOR UPDATE`, [sku]);
    const stock = num(p.rows?.[0]?.stock);
    if (stock <= 0) continue;
    const q = await client.query(QUEUE_SQL, [sku]);
    const plan = planAllocation(stock, q.rows);
    if (!plan.length) continue;
    const used = plan.reduce((s, r) => num(s + r.give), 0);
    await client.query(`/* p62:take-stock */ UPDATE product SET stock = $1 WHERE sku = $2`, [num(stock - used), sku]);
    const spares = [];
    for (const row of plan) {
      const owed = num(num(row.backorder_qty) - row.give);
      await client.query(`/* p62:fill-line */ UPDATE workorder_items SET backorder_qty = backorder_qty - $1, backorder_website_qty = LEAST(backorder_website_qty, backorder_qty - $1) WHERE workorder_items_id = $2`, [row.give, row.workorder_items_id]);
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
      const web = await settleWebsite(client, row, row.give, { returned: [...returned, ...spares], env, holds: collectionId ? [{ id: Number(collectionId), qty: row.give }] : holds.get(sku) });
      if (web.queued) website.add(Number(row.workorder_id));
      await client.query(`/* p62:claims-left */ UPDATE workorder_items SET backorder_website_qty = $1 WHERE workorder_items_id = $2`, [web.claims, row.workorder_items_id]);
      if (web.spare > 0) spares.push({ workorder_id: Number(row.workorder_id), workorder_items_id: row.workorder_items_id, product_id: sku, quantity: web.spare, salesperson: row.salesperson, backordered: true });
      for (const [i, part] of web.parts.entries()) await client.query(
        `/* p62:allocation */ INSERT INTO backorder_allocations
           (workorder_items_id, workorder_id, sku, qty, source, collection_id, lot_numbers, website_held_qty, website_collection_id, allocated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [row.workorder_items_id, row.workorder_id, sku, part.qty, source, collectionId, i === 0 ? lots : [], part.held, part.heldOn, two(actorId)]
      );
      const from = source === 'collection' ? `collection ${collectionName || ''} #${collectionId}`.replace(/\s+/g, ' ') : SOURCE_TEXT[source] || source;
      await log(client, {
        workorderId: row.workorder_id, itemId: row.workorder_items_id, type: 'BACKORDER_ALLOCATED', actorId,
        notes: `${row.give} × ${sku} came in from ${from}${lots.length ? ` (lot ${lots.join(', ')})` : ''}${owed > 0 ? ` — ${owed} still on backorder` : ' — backorder filled'}`,
      });
      allocated.push({ workorder_id: Number(row.workorder_id), invoice_id: row.invoice_id, sku, quantity: row.give, still_owed: owed, lots });
    }
    for (const woId of await settleSpares(client, spares, env)) website.add(woId);
  }
  return { allocated, websiteWorkorderIds: [...website] };
}

/**
 * INSIDE a cancel: lines that were ever backordered give their units back.
 * `items`: the cancelled items [{ workorder_items_id, product_id, quantity (units held), is_custom, backordered }].
 * Returns `websiteItems` — for a backordered line, one entry per website sale it really has, so each finds
 * its own row — and `holds`: the units that were held back, per SKU and collection.
 */
export async function releaseCancelledLines(client, items) {
  const websiteItems = [];
  const holds = new Map();
  const withRows = (items || []).some((it) => it.backordered) && await outboxHasKind(client) && await outboxHasItemId(client);
  for (const it of items || []) {
    if (!it.backordered || isCustom(it)) { websiteItems.push(it); continue; }
    const { rows } = await client.query(
      `/* p62:release */ UPDATE backorder_allocations SET released_at = NOW()
        WHERE workorder_items_id = $1 AND released_at IS NULL RETURNING website_held_qty, website_collection_id`,
      [it.workorder_items_id]
    );
    if (withRows) {
      // The sale of units that were never there hadn't reached the website yet. Nothing sends it for a
      // cancelled item, so GS is asked to take them off.
      const missing = await client.query(
        `/* p62:missing-unsent */ UPDATE woo_stock_outbox o SET status = 'needs_human', result = '{"action":"manual"}'::jsonb, last_error = $2
          WHERE o.workorder_items_id = $1 AND o.kind = 'decrease' AND o.status IN ('pending', 'failed')
            AND EXISTS (SELECT 1 FROM woo_stock_outbox i WHERE i.reverses_id = o.id AND i.result->>'action' = 'not_in_stock')
          RETURNING o.workorder_id, o.sku, o.qty`,
        [it.workorder_items_id, 'Not in stock, and the workorder was cancelled before the website was updated — take it off the website by hand']
      );
      for (const m of missing.rows || []) {
        await log(client, { workorderId: m.workorder_id, itemId: it.workorder_items_id, type: 'WEBSITE_STOCK_SYNC', actorId: 'WB', notes: `Website stock NOT updated: ${num(m.qty)} × ${m.sku} was never in stock — take it off the website by hand` });
      }
    }
    let unrecorded = num(it.quantity);
    for (const a of rows || []) {
      const held = num(a.website_held_qty);
      if (!(held > 0)) continue;
      unrecorded = num(unrecorded - held);
      if (a.website_collection_id != null) addHold(holds, it.product_id, Number(a.website_collection_id), held);
    }
    if (withRows) {
      const sales = await client.query(
        `/* p62:line-sales */ SELECT o.qty FROM woo_stock_outbox o
          WHERE o.workorder_items_id = $1 AND o.kind = 'decrease' AND o.status <> 'cancelled'
            AND NOT EXISTS (SELECT 1 FROM woo_stock_outbox i WHERE i.reverses_id = o.id AND i.status <> 'cancelled')
          ORDER BY o.id`,
        [it.workorder_items_id]
      );
      for (const o of sales.rows || []) { websiteItems.push({ ...it, quantity: num(o.qty) }); unrecorded = num(unrecorded - num(o.qty)); }
    }
    if (unrecorded > 0) websiteItems.push({ ...it, quantity: unrecorded }); // sold while the sync was off
    await client.query(`/* p62:unclaim */ UPDATE workorder_items SET backorder_website_qty = 0 WHERE workorder_items_id = $1`, [it.workorder_items_id]);
    await client.query(
      `/* p62:free-lots */ UPDATE product_lots SET status = 'In Stock', workorder_items_id = NULL, updated_at = NOW()
        WHERE workorder_items_id = $1 AND status = 'Assigned'`,
      [it.workorder_items_id]
    );
  }
  return { websiteItems, holds };
}

function addHold(holds, sku, id, qty) {
  const list = holds.get(sku) || [];
  const same = list.find((h) => h.id === id);
  if (same) same.qty = num(same.qty + qty); else list.push({ id, qty });
  holds.set(sku, list);
}

/**
 * After a cancel and the re-allocation of its units: units that were held back from the website and that
 * no other backorder took are for sale again, but only "Apply Stock to Website" on their collection lists them.
 */
export async function noteUnitsToList(client, workorderId, holds) {
  for (const [sku, list] of holds || []) {
    for (const { id: cid, qty } of list) {
      const left = Math.min(num(qty), await unsentOnCollection(client, cid, sku));
      if (left > 0) await log(client, { workorderId, itemId: null, type: 'WEBSITE_STOCK_SYNC', actorId: 'WB', notes: `Website stock NOT updated: ${sku} was held back from the website for this backorder — ${left} now left to send on collection #${cid} (Apply Stock to Website)` });
    }
  }
}

/**
 * INSIDE a reopen: lines that were backordered go back in the queue owing everything, at their original
 * place, and are filled from what is in stock now. `lines`: [{ workorder_items_id, product_id }].
 */
export async function refillReopenedLines(client, lines, { workorderId, salesperson, actorId, env = process.env } = {}) {
  const ids = (lines || []).map((l) => Number(l.workorder_items_id));
  if (!ids.length) return { allocated: [], websiteWorkorderIds: [] };
  await client.query(
    `/* p62:requeue */ UPDATE workorder_items SET backorder_qty = quantity, backorder_website_qty = 0, status = 'Not in Workshop', in_workshop = NULL
      WHERE workorder_items_id = ANY($1::int[]) AND backordered_at IS NOT NULL`,
    [ids]
  );
  // Units these lines held back when they were cancelled are held again if they still aren't on the website.
  const holds = new Map();
  const last = await client.query(
    `/* p62:last-holds */ SELECT a.sku, a.website_collection_id AS id, a.website_held_qty AS qty FROM backorder_allocations a
      WHERE a.workorder_items_id = ANY($1::int[]) AND a.website_held_qty > 0 AND a.website_collection_id IS NOT NULL
        AND a.released_at = (SELECT MAX(b.released_at) FROM backorder_allocations b WHERE b.workorder_items_id = a.workorder_items_id)`,
    [ids]
  );
  for (const h of last.rows || []) addHold(holds, h.sku, Number(h.id), num(h.qty));
  const out = await allocateBackorders(client, lines.map((l) => l.product_id), { source: 'returned', holds, actorId, env });
  const sync = new Set(out.websiteWorkorderIds);
  for (const l of lines) {
    if (await claimListedUnits(client, { workorder_id: workorderId, workorder_items_id: l.workorder_items_id, product_id: l.product_id, salesperson }, { env })) sync.add(Number(workorderId));
  }
  return { ...out, websiteWorkorderIds: [...sync] };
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
            wi.product_id AS sku, wi.is_custom, COALESCE(NULLIF(wi.custom_description, ''), p.name, wi.product_id) AS product_name, wi.quantity::float AS quantity,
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

/**
 * Give each owed item in a workorder response the collection(s) its units are expected from, as the
 * Backorders page shows them (`backorder_expected`). Planned over everyone waiting, so places in line count.
 * Never throws: without it the note is just shorter. Not for workshop logins (G24).
 */
export async function attachExpected(client, items) {
  const owed = (items || []).filter((it) => Number(it?.backorder_qty) > 0);
  if (!owed.length) return;
  try {
    const waiting = await loadWaiting(client);
    const skus = [...new Set(waiting.filter((w) => !isCustom(w)).map((w) => w.sku))];
    const incoming = skus.length ? await loadIncoming(client, skus) : [];
    const byItem = new Map(planIncoming(waiting, incoming).map((w) => [Number(w.workorder_items_id), w.expected]));
    for (const it of owed) {
      const expected = byItem.get(Number(it.workorder_items_id));
      if (expected?.length) it.backorder_expected = expected;
    }
  } catch (err) {
    console.error('backorder expected collections:', err?.message);
  }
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
            wi.is_custom, COALESCE(NULLIF(wi.custom_description, ''), p.name, a.sku) AS product_name, a.qty::float AS quantity, wi.backorder_qty::float AS still_owed,
            a.source, a.collection_id, co.name AS collection_name, a.lot_numbers, a.allocated_at, a.allocated_by
       FROM backorder_allocations a
       JOIN workorder w ON w.workorder_id = a.workorder_id
       JOIN workorder_items wi ON wi.workorder_items_id = a.workorder_items_id
       LEFT JOIN customers c ON c.id = w.customer_id
       LEFT JOIN product p ON p.sku = a.sku
       LEFT JOIN collections co ON co.id = a.collection_id
      WHERE a.released_at IS NULL AND wi.status <> 'Canceled' AND a.allocated_at > NOW() - INTERVAL '${ALLOCATED_DAYS} days'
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
      for (const w of waiting) if (!isCustom(w)) bySku[w.sku] = num((bySku[w.sku] || 0) + w.backorder_qty);
      return res.status(200).json({ ready: true, waiting_by_sku: bySku });
    }
    const skus = [...new Set(waiting.filter((w) => !isCustom(w)).map((w) => w.sku))];
    const incoming = skus.length ? await loadIncoming(client, skus) : [];
    const suppliers = skus.length ? await loadSuppliers(client, skus) : new Map();
    return res.status(200).json({
      ready: true,
      waiting: planIncoming(waiting, incoming).map((w) => ({ ...w, supplier: (!isCustom(w) && suppliers.get(w.sku)) || null })),
      allocated: await loadAllocated(client),
    });
  } catch (err) {
    console.error('backorders error:', err);
    return res.status(500).json({ error: 'Could not load backorders' });
  } finally {
    client.release();
  }
}
