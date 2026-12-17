// lib/supplierImport.js — P36 (owner approved 14 Dec 2026): supplier stock import for the Brand New tab.
// The screen reads the supplier's Excel/CSV in the browser and sends plain rows { code, stock, line }.
//   POST /api/brand-new?resource=import-preview  → plan only (writes nothing)
//   POST /api/brand-new?resource=import-apply    → re-plan under row locks; refuse if anything changed
//                                                  since the preview; update + log every change
// Portal only: supplier_products.supplier_stock changes. product.stock (our warehouse) and the website
// never do. PDFs are turned into this same spreadsheet by Claude in a session (not built here).

export const MAX_IMPORT_ROWS = 5000;
const CANONICAL_SUPPLIERS = new Map([['masterkraft', 'MasterKraft']]);

/** One spelling per supplier ("masterkraft" → "MasterKraft"); others kept as typed (trimmed). */
export function canonicalSupplier(name) {
  const s = String(name ?? '').trim();
  return CANONICAL_SUPPLIERS.get(s.toLowerCase()) || s;
}

const codeKey = (c) => String(c ?? '').trim().toUpperCase();

/** "6" → 6, "1,234" → 1234, "5.0" → 5, " 3 " → 3; anything else (5.5, -1, ten) → null. */
export function parseStock(value) {
  const s = String(value ?? '').trim().replace(/,(?=\d{3}\b)/g, '').replace(/\.0+$/, '');
  if (!/^\d{1,7}$/.test(s)) return null;
  return Number(s);
}

/**
 * Pure plan. fileRows: [{ code, stock, line }]; dbRows: this supplier's rows
 * [{ sku, name, supplier_code, supplier_stock }].
 * P46: `confirmSkus` = the products whose file figure equals the stored one (stamped "confirmed" on Apply).
 * @returns {{ changes: {sku,name,code,old,new,line}[], unchanged: number, confirmSkus: string[], unknown: {code,line}[],
 *             invalid: {code,value,line}[], duplicates: {code,lines:number[]}[], ambiguous: {code,skus}[],
 *             blankStock: {code,line}[], blank: number, notInFile: number }}
 */
export function planImport(fileRows = [], dbRows = []) {
  // Review I1: codes compare ignoring case; two products whose codes differ only by case are
  // ambiguous — reported, never applied.
  const byCode = new Map();
  const clash = new Map();
  for (const r of dbRows) {
    if (!r.supplier_code) continue;
    const k = codeKey(r.supplier_code);
    if (byCode.has(k)) clash.set(k, [...(clash.get(k) || [byCode.get(k).sku]), r.sku]);
    else byCode.set(k, r);
  }
  const seen = new Map();
  let blank = 0;
  for (const r of fileRows) {
    const k = codeKey(r.code);
    if (!k) { blank += 1; continue; }
    if (!seen.has(k)) seen.set(k, []);
    seen.get(k).push(r);
  }
  const plan = { changes: [], unchanged: 0, confirmSkus: [], unknown: [], invalid: [], duplicates: [], ambiguous: [], blankStock: [], blank, notInFile: 0 };
  for (const [k, list] of seen) {
    if (list.length > 1) { plan.duplicates.push({ code: list[0].code.trim(), lines: list.map((x) => x.line) }); continue; }
    const r = list[0];
    if (clash.has(k)) { plan.ambiguous.push({ code: String(r.code).trim(), skus: clash.get(k) }); continue; }
    // A blank stock cell is not 0 — skipped and counted on its own (review m).
    if (!String(r.stock ?? '').trim()) { plan.blankStock.push({ code: String(r.code).trim(), line: r.line }); continue; }
    if (String(r.code).length > 80) { plan.invalid.push({ code: String(r.code).slice(0, 80), value: 'code longer than 80 characters', line: r.line }); continue; }
    const stock = parseStock(r.stock);
    if (stock === null) { plan.invalid.push({ code: String(r.code).trim(), value: String(r.stock ?? ''), line: r.line }); continue; }
    const db = byCode.get(k);
    if (!db) { plan.unknown.push({ code: String(r.code).trim(), line: r.line }); continue; }
    const old = db.supplier_stock == null ? null : Number(db.supplier_stock);
    if (old === stock) { plan.unchanged += 1; plan.confirmSkus.push(db.sku); }
    else plan.changes.push({ sku: db.sku, name: db.name, code: db.supplier_code, old, new: stock, line: r.line });
  }
  for (const k of byCode.keys()) if (!seen.has(k)) plan.notInFile += 1;
  return plan;
}

const err = (res, status, error) => res.status(status).json({ error });

function readBody(body) {
  const supplier = canonicalSupplier(body?.supplier);
  if (!supplier) return { error: 'Choose the supplier this file is from' };
  if (supplier.length > 80) return { error: 'Supplier must be 80 characters or fewer' };
  const rows = Array.isArray(body?.rows) ? body.rows : [];
  if (!rows.length) return { error: 'The file has no rows to import' };
  if (rows.length > MAX_IMPORT_ROWS) return { error: `The file has more than ${MAX_IMPORT_ROWS} rows — split it` };
  const clean = rows.map((r, i) => ({ code: String(r?.code ?? '').slice(0, 200), stock: String(r?.stock ?? '').slice(0, 20), line: Number.isInteger(r?.line) ? r.line : i + 2 }));
  return { supplier, rows: clean };
}

const SUPPLIER_ROWS = `SELECT s.sku, p.name, s.supplier_code, s.supplier_stock
     FROM supplier_products s JOIN product p ON p.sku = s.sku
    WHERE s.supplier = $1 AND s.supplier_code IS NOT NULL
    ORDER BY s.sku`;

/** POST import-preview / import-apply. `ready` = migration 0025 applied; auth already checked. */
export async function handleSupplierImport(req, res, client, { resource, auth, ready }) {
  const input = readBody(req.body);
  if (input.error) return err(res, 400, input.error);
  if (!ready) return err(res, 409, 'Supplier stock needs database update 0025, which has not been applied yet');

  if (resource === 'import-preview') {
    const { rows } = await client.query(`/* p36:supplier-rows */ ${SUPPLIER_ROWS}`, [input.supplier]);
    return res.status(200).json({ supplier: input.supplier, ...planImport(input.rows, rows) });
  }

  // import-apply
  const expected = Array.isArray(req.body?.expected) ? req.body.expected : null;
  if (!expected) return err(res, 400, 'Preview the file first, then Apply');
  const logReady = await client.query(`/* p36:log-ready */ SELECT to_regclass('public.supplier_stock_log') IS NOT NULL AS ready`);
  // Review m3 (P46): only CHANGES need the change log (0026); confirming unchanged figures writes no log.
  if (logReady.rows?.[0]?.ready !== true && expected.length > 0) return err(res, 409, 'Applying an import needs database update 0026 (the change log), which has not been applied yet');
  const fileName = String(req.body?.file_name ?? '').trim().slice(0, 200) || null;
  const who = String(auth.id).slice(0, 2);

  await client.query('BEGIN');
  try {
    const { rows } = await client.query(`/* p36:supplier-rows */ ${SUPPLIER_ROWS} FOR UPDATE OF s`, [input.supplier]);
    const plan = planImport(input.rows, rows);
    // Refuse if the plan is not exactly what the person previewed (someone changed stock meanwhile).
    const want = new Map(expected.map((e) => [String(e?.sku), e]));
    const same = plan.changes.length === want.size && plan.changes.every((c) => {
      const e = want.get(c.sku);
      return e && (e.old ?? null) === c.old && Number(e.new) === c.new;
    });
    if (!same) {
      await client.query('ROLLBACK');
      return err(res, 409, 'Supplier stock changed since your preview — preview again before applying');
    }
    // Review I2: two statements for the whole import (not two per row) — stays well inside the 60 s function.
    if (plan.changes.length) {
      const skus = plan.changes.map((c) => c.sku);
      await client.query(
        `UPDATE supplier_products s SET supplier_stock = v.stock, last_supplier_update = now(), updated_at = now(), updated_by = $3
           FROM unnest($1::varchar[], $2::int[]) AS v(sku, stock) WHERE s.sku = v.sku /* p36:apply */`,
        [skus, plan.changes.map((c) => c.new), who]
      );
      await client.query(
        `INSERT INTO supplier_stock_log (sku, supplier, supplier_code, old_stock, new_stock, source, file_name, changed_by)
         SELECT v.sku, $1, v.code, v.old, v.new, 'import', $2, $3 FROM unnest($4::varchar[], $5::text[], $6::int[], $7::int[]) AS v(sku, code, old, new) /* p36:log */`,
        [input.supplier, fileName, who, skus, plan.changes.map((c) => c.code), plan.changes.map((c) => c.old), plan.changes.map((c) => c.new)]
      );
    }
    // P46 (owner approved 16 Dec 2026): a figure the supplier re-states is "confirmed unchanged" — its
    // Supplier stock updated date moves to now (stock itself untouched; not logged, nothing changed).
    if (plan.confirmSkus.length) {
      await client.query(
        `UPDATE supplier_products SET last_supplier_update = now(), updated_at = now(), updated_by = $2
          WHERE sku = ANY($1::varchar[]) /* p46:confirm */`,
        [plan.confirmSkus, who]
      );
    }
    await client.query('COMMIT');
    return res.status(200).json({ applied: plan.changes.length, unchanged: plan.unchanged, confirmed: plan.confirmSkus.length, unknown: plan.unknown.length, invalid: plan.invalid.length });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  }
}
