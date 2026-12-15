-- 0024_delivery_postcode_down.sql — rollback of P41. Drops only the two postcode columns; any
-- postcodes recorded on workorders and deliveries are lost (suburb and state stay).
-- Safe at any time: the code (42703-safe) goes back to ignoring the postcode.

ALTER TABLE delivery DROP COLUMN IF EXISTS postcode;
ALTER TABLE workorder DROP COLUMN IF EXISTS delivery_postcode;
