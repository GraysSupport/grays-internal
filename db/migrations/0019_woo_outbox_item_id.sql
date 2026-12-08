-- 0019_woo_outbox_item_id.sql — P20 (owner approved 8 Dec 2026): each website-stock row records
-- its workorder line.
--
-- Rows were matched to workorder lines by SKU only, so two lines of the same SKU on one workorder
-- could be mis-paired in rare cancel / reopen orders (the website one out). A sale, an add-back and
-- a reopen's take-off now write the line here, and matching prefers it (lib/wooRestock.js); rows
-- written before this migration (NULL) still match by SKU.
--
-- No foreign key on purpose: outbox rows outlive their lines (and workorders), like workorder_id.
--
-- ADDITIVE + IDEMPOTENT. Apply ONLY to the Neon dev branch — prod is the owner's call at merge
-- time. The code is 42703-safe: without the column it writes and matches exactly as before.
-- Paired rollback: 0019_woo_outbox_item_id_down.sql.

ALTER TABLE woo_stock_outbox ADD COLUMN IF NOT EXISTS workorder_items_id INTEGER NULL;

CREATE INDEX IF NOT EXISTS idx_woo_stock_outbox_item
  ON woo_stock_outbox (workorder_items_id) WHERE workorder_items_id IS NOT NULL;
