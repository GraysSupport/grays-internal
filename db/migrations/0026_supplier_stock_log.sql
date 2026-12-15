-- 0026_supplier_stock_log.sql — P36 (owner approved 14 Dec 2026): every supplier stock change made by an
-- import is logged (who, when, which file, old → new). Supplier stock only — our warehouse stock
-- (product.stock) and the website are never changed by imports.
--
-- No foreign key to product on purpose: the history survives a renamed or deleted product.
-- 'edit' is reserved for logging manual edits on the Brand New tab (not written yet).
-- Numbered 0026: 0022 = #160, 0023 = #161, 0024 = #166, 0025 = #170 (P35, which this builds on).
--
-- ADDITIVE + IDEMPOTENT. Apply ONLY to the Neon dev branch — Production is the owner's call at merge
-- time (after 0025). The code is 42P01-safe: before this migration Preview works and Apply answers 409.
-- Paired rollback: 0026_supplier_stock_log_down.sql.

CREATE TABLE IF NOT EXISTS supplier_stock_log (
  id            BIGSERIAL PRIMARY KEY,
  sku           VARCHAR NOT NULL,
  supplier      TEXT NOT NULL,
  supplier_code TEXT,
  old_stock     INTEGER,
  new_stock     INTEGER,
  source        TEXT NOT NULL CHECK (source IN ('import', 'edit')),
  file_name     TEXT,
  changed_by    VARCHAR(2),
  changed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS supplier_stock_log_sku_idx ON supplier_stock_log (sku, changed_at DESC);
