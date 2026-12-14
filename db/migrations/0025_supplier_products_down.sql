-- 0025_supplier_products_down.sql — rollback of P35. Drops only supplier_products (and its index);
-- any supplier codes / supplier stock recorded are lost. product (our warehouse stock) is untouched.
-- Safe at any time: the code (42P01-safe) goes back to listing Brand New products without supplier data.

DROP TABLE IF EXISTS supplier_products;
