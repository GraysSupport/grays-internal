-- 0025_supplier_products.sql — P35 (owner approved 14 Dec 2026): Brand New (supplier) stock, kept
-- SEPARATE from our warehouse stock (product.stock). Brand New products stay in `product` (workorders,
-- the website stock sync and reports all key on product.sku); this table adds what the supplier has.
--
--   sku                   the portal product (renames cascade; deleting the product removes its row)
--   supplier              e.g. MasterKraft
--   supplier_code         the supplier's own code, typed by staff (P36 imports match on it)
--   supplier_stock        what the supplier has available (never negative; NULL = not known)
--   last_supplier_update  when supplier_stock last changed
--   lead_time_text        e.g. "1–2 weeks" — always shown "… from first payment"
--
-- No data is loaded here. The MasterKraft review sheet goes to the owner first; Production is loaded
-- only from an approved sheet. Nothing here is ever written to the website.
-- Numbered 0025: 0022 = #160 (texting pilot), 0023 = #161 (P43), 0024 = #166 (P41).
--
-- ADDITIVE + IDEMPOTENT. Apply ONLY to the Neon dev branch — Production is the owner's call at merge
-- time. The code is 42P01-safe: before this migration the Brand New tab lists products without supplier
-- columns and saving answers 409 "needs database update 0025".
-- Paired rollback: 0025_supplier_products_down.sql.

CREATE TABLE IF NOT EXISTS supplier_products (
  sku                  VARCHAR PRIMARY KEY REFERENCES product (sku) ON UPDATE CASCADE ON DELETE CASCADE,
  supplier             TEXT NOT NULL,
  supplier_code        TEXT,
  supplier_stock       INTEGER CHECK (supplier_stock IS NULL OR supplier_stock >= 0),
  last_supplier_update TIMESTAMPTZ,
  lead_time_text       TEXT,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by           VARCHAR(2)
);

CREATE UNIQUE INDEX IF NOT EXISTS supplier_products_code_uq ON supplier_products (supplier, supplier_code) WHERE supplier_code IS NOT NULL;
