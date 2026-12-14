-- 0024_delivery_postcode.sql — P41 (owner approved 14 Dec 2026): the delivery address is picked from
-- the postcode reference list (delivery_zone_postcode, migration 0021) and the postcode is kept, for
-- future rate refits and zone reporting.
--
--   workorder.delivery_postcode  set on Create Workorder (the delivery is created from the workorder
--                                when it is completed, so the postcode has to travel with it)
--   delivery.postcode            copied from the workorder when the To Be Booked delivery is created;
--                                also accepted by the delivery API
--
-- Both nullable, plain 4-digit text (NT postcodes start with 0). Existing rows are untouched — no
-- back-fill. Numbered 0024: 0022 is held by the unmerged texting pilot (#160), 0023 by P43 (#161).
--
-- ADDITIVE + IDEMPOTENT. Apply ONLY to the Neon dev branch — Production is the owner's call at merge
-- time. The code is 42703-safe: before this migration the postcode is ignored and workorders and
-- deliveries save exactly as before.
-- Paired rollback: 0024_delivery_postcode_down.sql.

ALTER TABLE workorder ADD COLUMN IF NOT EXISTS delivery_postcode TEXT;
ALTER TABLE delivery ADD COLUMN IF NOT EXISTS postcode TEXT;
