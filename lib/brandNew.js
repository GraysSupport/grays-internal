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
import { canonicalSupplier, handleSupplierImport, MAX_IMPORT_ROWS } from './supplierImport.js'; // P36

const MAX_TEXT = 80;
// Review m: a lead time is a duration ("1–2 weeks", "3 days") — never "In stock" / shipping wording.
const DURATION = /^\d+(\s*[–-]\s*\d+)?\s*(business\s+)?(day|days|week|weeks|month|months)$/i;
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
  const rawSupplier = textOrNull(body.supplier, 'Supplier');
  if (!rawSupplier) throw bad('Supplier is required');
  const supplier = canonicalSupplier(rawSupplier); // one spelling per supplier (P36 shares it)
  const supplier_code = textOrNull(body.supplier_code, 'Supplier code');
  let supplier_stock = null;
  if (body.supplier_stock !== undefined && body.supplier_stock !== null && String(body.supplier_stock).trim() !== '') {
    const t = String(body.supplier_stock).trim();
    const n = /^\d{1,7}$/.test(t) ? Number(t) : NaN; // review m: no 0x10 / 1e3 / true
    if (!Number.isInteger(n) || n < 0 || n > 1000000) throw bad('Supplier stock must be a whole number, 0 or more');
    supplier_stock = n;
  }
  let lead_time_text = textOrNull(body.lead_time_text, 'Lead time');
  if (lead_time_text) {
    if (/\b(ship|ships|shipping|shipped|dispatch|dispatched|delivered in)\b/i.test(lead_time_text)) {
      throw bad('Lead time is preparation time from first payment — not shipping or dispatch time (e.g. "1–2 weeks")');
    }
    lead_time_text = lead_time_text.replace(FROM_FIRST_PAYMENT, '').trim() || null;
    if (lead_time_text && !DURATION.test(lead_time_text)) throw bad('Lead time must be a time span such as "1–2 weeks" or "3 days" (it is shown "… from first payment")');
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
  // P36: the supplier stock import (POST only, ?resource=import-preview | import-apply).
  const resource = String(req.query?.resource || '');
  const isImport = resource === 'import-preview' || resource === 'import-apply';
  const allowed = isImport ? ['POST'] : ['GET', 'PUT'];
  if (!allowed.includes(method)) {
    res.setHeader('Allow', allowed);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  if (isWorkshopRestricted(auth)) return res.status(403).json({ error: 'Brand New stock is not available to workshop logins' });
  if (isImport) {
    // Validate before taking a connection (the import module re-checks; it is the authority).
    const sup = canonicalSupplier(req.body?.supplier);
    const n = Array.isArray(req.body?.rows) ? req.body.rows.length : 0;
    if (!sup || sup.length > 80 || !n || n > MAX_IMPORT_ROWS) {
      return res.status(400).json({ error: !sup ? 'Choose the supplier this file is from' : sup.length > 80 ? 'Supplier must be 80 characters or fewer' : !n ? 'The file has no rows to import' : `The file has more than ${MAX_IMPORT_ROWS} rows — split it` });
    }
    const client = await getClient();
    try {
      return await handleSupplierImport(req, res, client, { resource, auth, ready: await isReady(client) });
    } finally {
      client.release();
    }
  }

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
    // Review I5: one statement — a NEW, non-blank supplier stock figure stamps last_supplier_update;
    // an unchanged or cleared one keeps the old date. No read-then-write race between two editors.
    // P46 (owner approved 16 Dec 2026): a hand edit that changes the supplier stock figure is logged too
    // (supplier_stock_log.source = 'edit', after migration 0026) in the same transaction as the save.
    const logReady = (await client.query(`/* p46:log-ready */ SELECT to_regclass('public.supplier_stock_log') IS NOT NULL AS ready`)).rows?.[0]?.ready === true;
    await client.query('BEGIN');
    try {
      // Review m1: a FOR UPDATE read locks nothing when the row doesn't exist yet — serialise saves of the
      // same SKU for this transaction so two first saves can't both log "old = blank".
      await client.query(`/* p46:sku-lock */ SELECT pg_advisory_xact_lock(hashtext($1))`, ['supplier_products:' + sku]);
      const before = await client.query(`/* p46:before */ SELECT supplier_stock FROM supplier_products WHERE sku = $1 FOR UPDATE`, [sku]);
      const oldStock = before.rows.length && before.rows[0].supplier_stock != null ? Number(before.rows[0].supplier_stock) : null;
      await client.query(
        `INSERT INTO supplier_products (sku, supplier, supplier_code, supplier_stock, lead_time_text, last_supplier_update, updated_at, updated_by)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $4::int IS NOT NULL THEN now() END, now(), $6)
         ON CONFLICT (sku) DO UPDATE SET supplier = EXCLUDED.supplier, supplier_code = EXCLUDED.supplier_code,
           supplier_stock = EXCLUDED.supplier_stock, lead_time_text = EXCLUDED.lead_time_text,
           last_supplier_update = CASE WHEN EXCLUDED.supplier_stock IS NOT NULL AND EXCLUDED.supplier_stock IS DISTINCT FROM supplier_products.supplier_stock
                                       THEN now() ELSE supplier_products.last_supplier_update END,
           updated_at = now(), updated_by = EXCLUDED.updated_by
         RETURNING sku /* p35:upsert */`,
        [sku, row.supplier, row.supplier_code, row.supplier_stock, row.lead_time_text, String(auth.id).slice(0, 2)]
      );
      const newStock = row.supplier_stock == null ? null : Number(row.supplier_stock);
      if (logReady && oldStock !== newStock) {
        await client.query(
          `INSERT INTO supplier_stock_log (sku, supplier, supplier_code, old_stock, new_stock, source, changed_by)
           VALUES ($1, $2, $3, $4, $5, 'edit', $6) /* p46:edit-log */`,
          [sku, row.supplier, row.supplier_code, oldStock, newStock, String(auth.id).slice(0, 2)]
        );
      }
      await client.query('COMMIT');
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { /* connection already broken */ }
      if (e.code === '23505') return res.status(409).json({ error: `Supplier code ${row.supplier_code} is already used for another ${row.supplier} product` });
      throw e;
    }
    return res.status(200).json({ message: 'Supplier details saved', ...row, lead_time: leadTimeLabel(row.lead_time_text) });
  } finally {
    client.release();
  }
}
