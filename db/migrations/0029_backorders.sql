-- 0029_backorders.sql — P62 (owner request 23 Dec 2026): backordered workorder items.
--
-- "Mark an item as a backordered item … when the next lot comes in it will automatically be allocated
--  to that workorder … whichever [workorder] is placed first will get the next coming items."
--
--   workorder_items.backorder_qty   units of this line still OWED (0 = nothing owed). Stock is only ever
--                                   taken for quantity − backorder_qty, so cancelling gives back exactly that.
--   workorder_items.backorder_website_qty  of those owed units, how many were already taken off the website
--                                   (their collection was listed online before its stock was applied).
--   workorder_items.backordered_at  when the line joined the queue (first come, first served). Kept after
--                                   it is filled: it marks the line as one that was backordered.
--   workorder_items.backordered_by  who ticked it.
--   backorder_allocations           one row each time units are given to a line: how many, where they came
--                                   from (a collection, a stock edit, stock returned by a cancel), the lots.
--                                   website_held_qty = units of a collection that must NOT be sent to the
--                                   website because they were promised here before they were sent.
--                                   released_at = the line was cancelled and the units went back.
--
-- Numbered 0029: 0022 is held by #160 and 0028 by #186 (both unmerged). No dependency on either.
-- ADDITIVE + IDEMPOTENT. Existing rows get backorder_qty 0. Apply ONLY to the Neon dev branch —
-- Production is the owner's call at merge time. The code is 42703/42P01-safe: before this migration the
-- Backorder tick is hidden and workorders, collections and products save exactly as before.
-- Paired rollback: 0029_backorders_down.sql.

ALTER TABLE workorder_items ADD COLUMN IF NOT EXISTS backorder_qty NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE workorder_items ADD COLUMN IF NOT EXISTS backorder_website_qty NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE workorder_items ADD COLUMN IF NOT EXISTS backordered_at TIMESTAMPTZ;
ALTER TABLE workorder_items ADD COLUMN IF NOT EXISTS backordered_by VARCHAR(2);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workorder_items_backorder_qty_chk') THEN
    ALTER TABLE workorder_items ADD CONSTRAINT workorder_items_backorder_qty_chk
      CHECK (backorder_website_qty >= 0 AND backorder_website_qty <= backorder_qty AND backorder_qty <= GREATEST(quantity, 0) AND (backorder_qty = 0 OR backordered_at IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS workorder_items_backorder_idx
  ON workorder_items (product_id, backordered_at, workorder_items_id) WHERE backorder_qty > 0;

CREATE TABLE IF NOT EXISTS backorder_allocations (
  id                    BIGSERIAL PRIMARY KEY,
  workorder_items_id    INTEGER NOT NULL REFERENCES workorder_items(workorder_items_id) ON DELETE CASCADE,
  workorder_id          INTEGER NOT NULL REFERENCES workorder(workorder_id) ON DELETE CASCADE,
  sku                   VARCHAR NOT NULL,
  qty                   NUMERIC NOT NULL CHECK (qty > 0),
  source                TEXT NOT NULL CHECK (source IN ('collection', 'stock_edit', 'returned')),
  collection_id         INTEGER REFERENCES collections(id) ON DELETE SET NULL,
  lot_numbers           TEXT[] NOT NULL DEFAULT '{}',
  website_held_qty      NUMERIC NOT NULL DEFAULT 0 CHECK (website_held_qty >= 0),
  website_collection_id INTEGER REFERENCES collections(id) ON DELETE SET NULL,
  allocated_by          VARCHAR(2),
  allocated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS backorder_allocations_item_idx ON backorder_allocations (workorder_items_id);
CREATE INDEX IF NOT EXISTS backorder_allocations_website_idx
  ON backorder_allocations (website_collection_id) WHERE released_at IS NULL AND website_held_qty > 0;

ALTER TYPE workorder_log_event ADD VALUE IF NOT EXISTS 'ITEM_BACKORDERED';
ALTER TYPE workorder_log_event ADD VALUE IF NOT EXISTS 'BACKORDER_ALLOCATED';
