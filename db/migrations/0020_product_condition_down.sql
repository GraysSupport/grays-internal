-- 0020_product_condition_down.sql — rollback of P34. Drops only product.condition; the shared
-- condition_enum stays (workorder lines use it). Any conditions recorded on products are lost.
-- Safe at any time: the code (42703-safe) goes back to showing no condition.

ALTER TABLE product DROP COLUMN IF EXISTS condition;
