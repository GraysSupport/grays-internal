-- 0021_delivery_rates_down.sql — rollback of P37a. Drops only the delivery-calculator objects.
-- Deliveries, workorders and delivery.installation_cost are untouched. Any rate versions and the
-- products' delivery categories are lost.

ALTER TABLE product DROP CONSTRAINT IF EXISTS fk_product_delivery_category;
ALTER TABLE product DROP COLUMN IF EXISTS delivery_category;
DROP TABLE IF EXISTS delivery_category_factor;
DROP TABLE IF EXISTS delivery_zone_rate;
DROP TABLE IF EXISTS delivery_rate_version;
DROP TABLE IF EXISTS delivery_size_category;
DROP TABLE IF EXISTS delivery_zone_postcode;
DROP TABLE IF EXISTS delivery_zone;
