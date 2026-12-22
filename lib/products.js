// lib/products.js — /api/products (SEC1, 27 Nov 2026: moved out of api/[...path].js).
// Was open to anyone and showed cost to any request carrying "x-user-access: superadmin".
// Now: a login is required (router gate + this check); cost (avg_cost) only for a SIGNED superadmin;
// workshop logins (technician / workshop / WK kiosk) may read the list but never change it (G17).
import { getAuthUser, hasRole } from './rbac.js';
import { isWorkshopRestricted } from './workshopAccess.js';
import { backordersReady, allocateBackorders, syncAllocatedWorkorders } from './backorders.js'; // P62
import { normaliseCondition, productHasCondition } from './productCondition.js'; // P34
import { normaliseDeliveryCategory, productHasDeliveryCategory, categoriseName } from './deliveryCategory.js'; // P42

const COLS = 'sku, brand, name, stock, price';
// Review M2: only the delivery-category foreign key (migration 0021) means "unknown category".
const isCategoryFkError = (e) => e?.code === '23503' && e.constraint === 'fk_product_delivery_category';

export async function handleProducts(req, res, subSku, { getClient, env = process.env, retried = false }) {
  const auth = getAuthUser(req);
  if (!auth || !auth.id) return res.status(401).json({ error: 'Please sign in again' });
  const { method, query, body } = req;
  if (!['GET', 'POST', 'PUT'].includes(method)) {
    res.setHeader('Allow', ['GET', 'POST', 'PUT']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  if (method !== 'GET' && isWorkshopRestricted(auth)) {
    return res.status(403).json({ error: 'Workshop logins cannot change products' });
  }
  const baseCols = hasRole(auth.roles, 'superadmin') ? `${COLS}, avg_cost` : COLS;
  const sku = subSku ?? query?.sku;
  // P34: validate a sent condition before touching the database ('' / null clears it).
  const sentCondition = body && Object.prototype.hasOwnProperty.call(body, 'condition') && body.condition !== undefined;
  let condition = null;
  if (method !== 'GET' && sentCondition) {
    try { condition = normaliseCondition(body.condition); }
    catch (e) { return res.status(400).json({ error: e.message }); }
  }
  // P42: same for a sent delivery category ('' / null clears it; on create, blank = work it out from the name).
  const sentCategory = body && Object.prototype.hasOwnProperty.call(body, 'delivery_category') && body.delivery_category !== undefined;
  let category = null;
  if (method !== 'GET' && sentCategory) {
    try { category = normaliseDeliveryCategory(body.delivery_category); }
    catch (e) { return res.status(400).json({ error: e.message }); }
  }
  const client = await getClient();
  try {
    // P34: product.condition arrives with migration 0020 — never name it before then (42703).
    const hasCondition = await productHasCondition(client);
    // P42: product.delivery_category arrives with migration 0021 — same rule.
    const hasCategory = await productHasDeliveryCategory(client);
    let cols = hasCondition ? `${baseCols}, condition::text AS condition` : baseCols;
    if (hasCategory) cols = `${cols}, delivery_category`;
    if (method !== 'GET' && sentCondition && condition !== null && !hasCondition) {
      return res.status(409).json({ error: 'Saving a condition needs database update 0020, which has not been applied yet' });
    }
    if (method !== 'GET' && sentCategory && category !== null && !hasCategory) {
      return res.status(409).json({ error: 'Saving a delivery category needs database update 0021, which has not been applied yet' });
    }
    const writeCondition = hasCondition && sentCondition;
    const writeCategory = hasCategory && sentCategory;
    if (method === 'GET') {
      if (sku) {
        const r = await client.query(`SELECT ${cols} FROM product WHERE sku = $1`, [sku]);
        if (!r.rows.length) return res.status(404).json({ error: 'Product not found' });
        return res.status(200).json(r.rows[0]);
      }
      const r = await client.query(`SELECT ${cols} FROM product`);
      return res.status(200).json(r.rows);
    }
    if (method === 'POST') {
      const { sku: newSku, brand, name, stock, price } = body || {};
      const names = ['sku', 'brand', 'name', 'stock', 'price'];
      const values = [newSku, brand, name, stock, price];
      if (writeCondition && condition !== null) { names.push('condition'); values.push(condition); }
      // P42b: a new product always gets a category once 0021 is applied — the one chosen, else the
      // name rules (categoriseName); a name no rule matches stays blank for staff to set.
      const chosen = hasCategory ? category : null;
      const newCategory = hasCategory ? (chosen ?? categoriseName(name)) : null;
      const insert = (withCategory) => {
        const n = withCategory ? [...names, 'delivery_category'] : names;
        const v = withCategory ? [...values, newCategory] : values;
        return client.query(`INSERT INTO product (${n.join(', ')}) VALUES (${v.map((_, i) => `$${i + 1}`).join(',')})`, v);
      };
      try {
        await insert(Boolean(newCategory));
      } catch (e) {
        if (!isCategoryFkError(e) || !newCategory) throw e;
        // Review M1: a category the server guessed must never block creating the product.
        if (!chosen) await insert(false);
        else return res.status(400).json({ error: `Unknown delivery category: ${newCategory}` });
      }
      return res.status(201).json({ message: 'Product created' });
    }
    if (!sku) return res.status(400).json({ error: 'SKU is required' });
    const { name, brand, price, loaded_stock: loadedStock } = body || {};
    let { stock } = body || {};
    // P62: the Edit screen says what stock it loaded. Unchanged → the stock is left alone (someone may have sold
    // one since); changed while someone else changed it too → refused, never overwritten.
    const checksStock = loadedStock !== undefined && loadedStock !== null;
    // P62: stock entered by hand goes to waiting backorders first (this is how Brand New stock arrives).
    const hasBackorders = Number(stock) > 0 && await backordersReady(client);
    let filled = { allocated: [], websiteWorkorderIds: [] };
    if (!writeCondition && !writeCategory && !hasBackorders && !checksStock) {
      await client.query('UPDATE product SET name=$1, brand=$2, stock=$3, price=$4 WHERE sku=$5', [name, brand, stock, price, sku]);
      return res.status(200).json({ message: 'Product updated' });
    }
    await client.query('BEGIN');
    try {
      let rose = false;
      if (hasBackorders || checksStock) {
        const cur = await client.query('SELECT stock FROM product WHERE sku = $1 FOR UPDATE /* p62:current-stock */', [sku]);
        const now = Number(cur.rows?.[0]?.stock ?? 0);
        if (checksStock && Number(stock) === Number(loadedStock)) stock = now;
        else if (checksStock && now !== Number(loadedStock)) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: `Stock changed from ${Number(loadedStock)} to ${now} since you opened this page — reload it and try again` });
        }
        rose = Number(stock) > now;
      }
      await client.query('UPDATE product SET name=$1, brand=$2, stock=$3, price=$4 WHERE sku=$5', [name, brand, stock, price, sku]);
      if (writeCondition) await client.query('UPDATE product SET condition = $1::condition_enum WHERE sku = $2 /* p34:set-condition */', [condition, sku]);
      if (writeCategory) await client.query('UPDATE product SET delivery_category = $1 WHERE sku = $2 /* p42:set-delivery-category */', [category, sku]);
      if (hasBackorders && rose) filled = await allocateBackorders(client, [sku], { source: 'stock_edit', actorId: auth.id, env });
      await client.query('COMMIT');
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch {}
      if (writeCategory && isCategoryFkError(e)) return res.status(400).json({ error: `Unknown delivery category: ${category}` });
      if (e?.code === '40P01' && !retried) return await handleProducts(req, res, subSku, { getClient, env, retried: true }); // P62: see workorder.js
      throw e;
    }
    await syncAllocatedWorkorders(client, filled.websiteWorkorderIds, { env });
    return res.status(200).json({ message: 'Product updated', ...(filled.allocated.length ? { backordersFilled: filled.allocated } : {}) });
  } finally {
    client.release();
  }
}
