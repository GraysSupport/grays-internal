-- 0023_to_be_booked_popup_down.sql — rollback of the P43 popup tables. Deliveries are untouched;
-- the portal only forgets who opened what and when the popup went live. Safe with the code still
-- deployed (it is 42P01-safe — the popup just shows nothing).

DROP INDEX IF EXISTS idx_delivery_tbb_seen_user;
DROP TABLE IF EXISTS delivery_to_be_booked_seen;
DROP TABLE IF EXISTS ops_popup_go_live;
