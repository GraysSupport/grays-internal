// lib/products.js — /api/products (SEC1, 27 Nov 2026: moved out of api/[...path].js).
// Was open to anyone and showed cost to any request carrying "x-user-access: superadmin".
// Now: a login is required (router gate + this check); cost (avg_cost) only for a SIGNED superadmin;
// workshop logins (technician / workshop / WK kiosk) may read the list but never change it (G17).
import { getAuthUser, hasRole } from './rbac.js';
import { isWorkshopRestricted } from './workshopAccess.js';
import { normaliseCondition, productHasCondition } from './productCondition.js'; // P34

const COLS = 'sku, brand, name, stock, price';

export async function handleProducts(req, res, subSku, { getClient }) {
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
  const client = await getClient();
  try {
    // P34: product.condition arrives with migration 0020 — never name it before then (42703).
    const hasCondition = await productHasCondition(client);
    const cols = hasCondition ? `${baseCols}, condition::text AS condition` : baseCols;
    if (method !== 'GET' && sentCondition && condition !== null && !hasCondition) {
      return res.status(409).json({ error: 'Saving a condition needs database update 0020, which has not been applied yet' });
    }
    const writeCondition = hasCondition && sentCondition;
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
      if (writeCondition && condition !== null) {
        await client.query('INSERT INTO product (sku, brand, name, stock, price, condition) VALUES ($1,$2,$3,$4,$5,$6)', [newSku, brand, name, stock, price, condition]);
      } else {
        await client.query('INSERT INTO product (sku, brand, name, stock, price) VALUES ($1,$2,$3,$4,$5)', [newSku, brand, name, stock, price]);
      }
      return res.status(201).json({ message: 'Product created' });
    }
    if (!sku) return res.status(400).json({ error: 'SKU is required' });
    const { name, brand, stock, price } = body || {};
    if (!writeCondition) {
      await client.query('UPDATE product SET name=$1, brand=$2, stock=$3, price=$4 WHERE sku=$5', [name, brand, stock, price, sku]);
      return res.status(200).json({ message: 'Product updated' });
    }
    await client.query('BEGIN');
    try {
      await client.query('UPDATE product SET name=$1, brand=$2, stock=$3, price=$4 WHERE sku=$5', [name, brand, stock, price, sku]);
      await client.query('UPDATE product SET condition = $1::condition_enum WHERE sku = $2 /* p34:set-condition */', [condition, sku]);
      await client.query('COMMIT');
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch {}
      throw e;
    }
    return res.status(200).json({ message: 'Product updated' });
  } finally {
    client.release();
  }
}
