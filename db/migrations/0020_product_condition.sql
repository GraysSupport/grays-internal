-- 0020_product_condition.sql — P34 (owner approved 10 Dec 2026): every portal product can carry a
-- condition, using the SAME enum as workorder lines (condition_enum: New, Reco, CS, AT, CCG, NA).
--
-- Nullable: no condition = not set yet (the create-workorder line stays blank, as today).
-- No data is loaded here. The website-extracted codes go to the owner as a review sheet first
-- (p34-condition-review-2026-12-11.xlsx); only an approved sheet is ever loaded.
-- The condition is never written to the website.
--
-- ADDITIVE + IDEMPOTENT. Apply ONLY to the Neon dev branch — prod is the owner's call at merge
-- time. The code is 42703-safe: without the column, Products load as before and a condition edit
-- answers 409 "needs database update 0020".
-- Paired rollback: 0020_product_condition_down.sql.

ALTER TABLE product ADD COLUMN IF NOT EXISTS condition condition_enum;
