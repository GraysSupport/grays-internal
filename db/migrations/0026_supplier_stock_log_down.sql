-- 0026_supplier_stock_log_down.sql — rollback of P36. Drops only the import change log (the history of
-- supplier stock imports is lost; current supplier stock in supplier_products stays as it is).
-- Safe at any time: the code (42P01-safe) goes back to refusing Apply with "needs database update 0026".

DROP TABLE IF EXISTS supplier_stock_log;
