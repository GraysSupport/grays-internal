-- 0019_woo_outbox_item_id_down.sql — rollback of P20. The website is untouched.
-- Safe at any time: the code (42703-safe) goes back to matching rows by SKU only. The line each
-- row recorded is forgotten.

DROP INDEX IF EXISTS idx_woo_stock_outbox_item;
ALTER TABLE woo_stock_outbox DROP COLUMN IF EXISTS workorder_items_id;
