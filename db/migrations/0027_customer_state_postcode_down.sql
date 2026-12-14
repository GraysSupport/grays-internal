-- 0027_customer_state_postcode_down.sql — rollback of P11. Drops only the two columns; any states and
-- postcodes recorded on customers are lost (the free-text address stays).
-- Safe at any time: the code (42703-safe) goes back to the delivery state everywhere.

ALTER TABLE customers DROP COLUMN IF EXISTS postcode;
ALTER TABLE customers DROP COLUMN IF EXISTS state;
