-- 0027_customer_state_postcode.sql — P11 (owner approved 14 Dec 2026): a customer's own state and
-- postcode, edited on the customer form. Before this the portal only knew each workorder's delivery
-- state, which pickups ("Customer Collect") and odd addresses blur in the Director's "sales by state".
--
--   customers.state     VIC / NSW / ACT / TAS / QLD / WA / SA / NT (validated in the API), or NULL
--   customers.postcode  4 digits (NT starts with 0), or NULL
--
-- Both nullable; no back-fill here. The back-fill (from each customer's latest workorder delivery) runs
-- on Neon dev only; Production gets it only after the owner approves the review sheet.
-- Numbered 0027: 0022 = #160, 0023 = #161, 0024 = #166, 0025 = #170, 0026 = #171.
--
-- ADDITIVE + IDEMPOTENT. Apply ONLY to the Neon dev branch — Production is the owner's call at merge
-- time. The code is 42703-safe: before this migration the form hides the fields, the API answers 409
-- if they are sent, and the Director uses the delivery state as before.
-- Paired rollback: 0027_customer_state_postcode_down.sql.

ALTER TABLE customers ADD COLUMN IF NOT EXISTS state TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS postcode TEXT;
