-- 0029_backorders_down.sql — rollback of P62. Refuses while any live line is still owed units: stock was
-- never taken for those, so dropping the column would make them look fulfilled. Cancel or fill them first.
-- Otherwise drops the queue columns and the allocation history. The two enum labels stay (Postgres cannot
-- drop an enum value; unused labels are harmless — same as 0012 / 0014).

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'workorder_items' AND column_name = 'backorder_qty') THEN
    IF EXISTS (SELECT 1 FROM workorder_items WHERE backorder_qty > 0 AND status <> 'Canceled') THEN
      RAISE EXCEPTION 'P62 rollback refused: some workorder items are still on backorder — fill or cancel them first';
    END IF;
  END IF;
END $$;

DROP TABLE IF EXISTS backorder_allocations;
DROP INDEX IF EXISTS workorder_items_backorder_idx;
ALTER TABLE workorder_items DROP CONSTRAINT IF EXISTS workorder_items_backorder_qty_chk;
ALTER TABLE workorder_items DROP COLUMN IF EXISTS backordered_by;
ALTER TABLE workorder_items DROP COLUMN IF EXISTS backordered_at;
ALTER TABLE workorder_items DROP COLUMN IF EXISTS backorder_website_qty;
ALTER TABLE workorder_items DROP COLUMN IF EXISTS backorder_qty;
