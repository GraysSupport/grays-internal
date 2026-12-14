// lib/brandNew.js — P35 (owner approved 14 Dec 2026): the "Brand New" tab on Products.
// Brand New products stay in `product` (workorders, website stock sync and reports all key on
// product.sku); this tab lists condition = 'New' products and keeps SUPPLIER stock separate from our
// warehouse stock in `supplier_products` (migration 0025).
//
//   GET /api/brand-new          → { ready, can_change, products: [{ sku, name, brand, stock (warehouse),
//                                   price, condition, supplier, supplier_code, supplier_stock,
//                                   last_supplier_update, lead_time_text, lead_time }] }
//   PUT /api/brand-new?sku=     → upsert that product's supplier row
//
// One path segment (two-segment /api/a/b paths 404 on this Vercel setup). Same roles as Products:
// any login except workshop logins (G17). Never touches product.stock and never the website.
// Lead time is always shown "… from first payment" (preparation starts at first payment).
import { getAuthUser } from './rbac.js';
import { isWorkshopRestricted } from './workshopAccess.js';

const MAX_TEXT = 80;
const FROM_FIRST_PAYMENT = /\s*from first payment\.?\s*$/i;

/** "1–2 weeks" → "1–2 weeks from first payment" (never doubled). '' / null → ''. */
export function leadTimeLabel(text) {
  const t = String(text ?? '').trim().replace(FROM_FIRST_PAYMENT, '');
  return t ? `${t} from first payment` : '';
}

function bad(message) {
  const e = new Error(message);
  e.code = 'BAD_SUPPLIER';
  return e;
}
const textOrNull = (v, label) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (s.length > MAX_TEXT) throw bad(`${label} must be ${MAX_TEXT} characters or fewer`);
  return s;
};

/** Validate a supplier row from the screen. Throws BAD_SUPPLIER with a plain-English message. */
export function normaliseSupplierRow(body = {}) {
  const supplier = textOrNull(body.supplier, 'Supplier');
  if (!supplier) throw bad('Supplier is required');
  const supplier_code = textOrNull(body.supplier_code, 'Supplier code');
  let supplier_stock = null;
  if (body.supplier_stock !== undefined && body.supplier_stock !== null && String(body.supplier_stock).trim() !== '') {
    const n = Number(body.supplier_stock);
    if (!Number.isInteger(n) || n < 0 || n > 1000000) throw bad('Supplier stock must be a whole number, 0 or more');
    supplier_stock = n;
  }
  let lead_time_text = textOrNull(body.lead_time_text, 'Lead time');
  if (lead_time_text) {
    if (/\b(ship|ships|shipping|shipped|dispatch|dispatched|delivered in)\b/i.test(lead_time_text)) {
      throw bad('Lead time is preparation time from first payment — not shipping or dispatch time (e.g. "1–2 weeks")');
    }
    lead_time_text = lead_time_text.replace(FROM_FIRST_PAYMENT, '').trim() || null;
  }
  return { supplier, supplier_code, supplier_stock, lead_time_text };
}

/** Does supplier_products exist yet? (Migration 0025 — Production gets it when the owner migrates.) */
async function isReady(client) {
  const r = await client.query(`/* p35:ready */ SELECT to_regclass('public.supplier_products') IS NOT NULL AS ready`);
  return r.rows?.[0]?.ready === true;
}

async function list(client, ready) {
  const sql = ready
    ? `/* p35:list */ SELECT p.sku, p.brand, p.name, p.stock, p.price, p.condition::text AS condition,
              s.supplier, s.supplier_code, s.supplier_stock, s.last_supplier_update, s.lead_time_text
         FROM product p LEFT JOIN supplier_products s ON s.sku = p.sku
        WHERE p.condition = 'New' ORDER BY p.brand NULLS LAST, p.name`
    : `/* p35:list */ SELECT p.sku, p.brand, p.name, p.stock, p.price, p.condition::text AS condition
         FROM product p WHERE p.condition = 'New' ORDER BY p.brand NULLS LAST, p.name`;
  const { rows } = await client.query(sql);
  return rows.map((r) => ({
    supplier: null, supplier_code: null, supplier_stock: null, last_supplier_update: null, lead_time_text: null,
    ...r,
    lead_time: leadTimeLabel(r.lead_time_text),
  }));
}

export async function handleBrandNew(req, res, { getClient }) {
  const auth = getAuthUser(req);
  if (!auth || !auth.id) return res.status(401).json({ error: 'Please sign in again' });
  const { method } = req;
  if (!['GET', 'PUT'].includes(method)) {
    res.setHeader('Allow', ['GET', 'PUT']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  if (isWorkshopRestricted(auth)) return res.status(403).json({ error: 'Brand New stock is not available to workshop logins' });

  let row = null;
  const sku = String(req.query?.sku || '').trim();
  if (method === 'PUT') {
    if (!sku) return res.status(400).json({ error: 'SKU is required' });
    try { row = normaliseSupplierRow(req.body || {}); }
    catch (e) { return res.status(400).json({ error: e.message }); }
  }

  const client = await getClient();
  try {
    const ready = await isReady(client);
    if (method === 'GET') {
      return res.status(200).json({ ready, can_change: true, products: await list(client, ready) });
    }
    if (!ready) return res.status(409).json({ error: 'Supplier stock needs database update 0025, which has not been applied yet' });
    const p = await client.query(`/* p35:product */ SELECT sku, condition::text AS condition FROM product WHERE sku = $1`, [sku]);
    if (!p.rows.length) return res.status(404).json({ error: 'Product not found' });
    if (p.rows[0].condition !== 'New') return res.status(409).json({ error: 'Only Brand New products (condition New) have supplier stock' });
    const cur = await client.query(`/* p35:current */ SELECT supplier_stock FROM supplier_products WHERE sku = $1`, [sku]);
    // A new supplier stock figure stamps last_supplier_update; an unchanged one keeps the old date.
    const stockChanged = !cur.rows.length ? row.supplier_stock !== null : cur.rows[0].supplier_stock !== row.supplier_stock;
    try {
      await client.query(
        `INSERT INTO supplier_products (sku, supplier, supplier_code, supplier_stock, lead_time_text, last_supplier_update, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() END, now(), $7)
         ON CONFLICT (sku) DO UPDATE SET supplier = EXCLUDED.supplier, supplier_code = EXCLUDED.supplier_code,
           supplier_stock = EXCLUDED.supplier_stock, lead_time_text = EXCLUDED.lead_time_text,
           last_supplier_update = CASE WHEN $6 THEN now() ELSE supplier_products.last_supplier_update END,
           updated_at = now(), updated_by = EXCLUDED.updated_by
         RETURNING sku /* p35:upsert */`,
        [sku, row.supplier, row.supplier_code, row.supplier_stock, row.lead_time_text, stockChanged, String(auth.id).slice(0, 2)]
      );
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: `Supplier code ${row.supplier_code} is already used for another ${row.supplier} product` });
      throw e;
    }
    return res.status(200).json({ message: 'Supplier details saved', ...row, lead_time: leadTimeLabel(row.lead_time_text) });
  } finally {
    client.release();
  }
}
