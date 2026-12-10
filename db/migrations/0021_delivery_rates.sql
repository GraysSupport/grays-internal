-- 0021_delivery_rates.sql — P37a (owner-approved spec 10 Dec 2026, feature-plan-2026-12-10-delivery-
-- calculator-p37.md): tables for the delivery quote calculator.
--
-- Stable reference lists:
--   delivery_zone            the 19 region-group zones (D2/D3)
--   delivery_zone_postcode   postcode (+ state) → zone, with locality names for suburb search
--   delivery_size_category   the 14 size categories (D5); product.delivery_category points here
-- Versioned rates (old quotes stay explainable; P37c edits make a DRAFT version a superadmin approves):
--   delivery_rate_version    one row per version; tiers JSON {"2":0.60,"3":0.30,"4":0.30,"max_items":4} (D6);
--                            status draft | active | retired, at most one active
--   delivery_zone_rate       per version: zone mode (fixed/guide/quote, D7), base price inc-GST (D4/D8),
--                            guide figure, carrier-cost reference, sample size
--   delivery_category_factor per version: size factor per category (set B, D5)
-- Plus product.delivery_category (nullable). delivery.installation_cost already exists (0004, D9).
--
-- No data here: the v1 rates are loaded by db/seeds/0021_delivery_rates_v1_seed.sql (generated from
-- db/seeds/delivery/*.csv by scripts/build-delivery-seed.mjs). Nothing writes deliveries or workorders.
--
-- ADDITIVE + IDEMPOTENT. Apply ONLY to the Neon dev branch — prod is the owner's call at merge time.
-- The calculator code is 42P01/42703-safe until then. Paired rollback: 0021_delivery_rates_down.sql.

CREATE TABLE IF NOT EXISTS delivery_zone (
  key    TEXT PRIMARY KEY,
  name   TEXT NOT NULL UNIQUE,
  sort   INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS delivery_zone_postcode (
  postcode   CHAR(4) NOT NULL,
  state      VARCHAR(3) NOT NULL,
  zone_key   TEXT NOT NULL REFERENCES delivery_zone(key) ON UPDATE CASCADE,
  localities TEXT,
  CONSTRAINT uq_delivery_zone_postcode UNIQUE (postcode, state)
);
CREATE INDEX IF NOT EXISTS idx_delivery_zone_postcode_zone ON delivery_zone_postcode (zone_key);

CREATE TABLE IF NOT EXISTS delivery_size_category (
  key   TEXT PRIMARY KEY,
  label TEXT NOT NULL UNIQUE,
  grp   TEXT NOT NULL,
  sort  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS delivery_rate_version (
  id          SERIAL PRIMARY KEY,
  label       TEXT NOT NULL UNIQUE,
  fitted_from DATE,
  fitted_to   DATE,
  jobs_used   INTEGER,
  notes       TEXT,
  tiers       JSONB NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'retired')),
  CHECK (jsonb_typeof(tiers) = 'object' AND tiers ? 'max_items'),
  created_by  VARCHAR(2),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by VARCHAR(2),
  approved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_delivery_rate_version_active ON delivery_rate_version ((status)) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS delivery_zone_rate (
  rate_version_id  INTEGER NOT NULL REFERENCES delivery_rate_version(id) ON DELETE CASCADE,
  zone_key         TEXT NOT NULL REFERENCES delivery_zone(key) ON UPDATE CASCADE,
  mode             TEXT NOT NULL CHECK (mode IN ('fixed', 'guide', 'quote')),
  base_price       NUMERIC(10,2) CHECK (base_price IS NULL OR base_price >= 0),
  guide_figure     NUMERIC(10,2) CHECK (guide_figure IS NULL OR guide_figure >= 0),
  carrier_cost_ref NUMERIC(10,2),
  sample_jobs      INTEGER,
  PRIMARY KEY (rate_version_id, zone_key),
  CHECK (mode = 'quote' OR base_price IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS delivery_category_factor (
  rate_version_id INTEGER NOT NULL REFERENCES delivery_rate_version(id) ON DELETE CASCADE,
  category_key    TEXT NOT NULL REFERENCES delivery_size_category(key) ON UPDATE CASCADE,
  factor          NUMERIC(5,2) NOT NULL CHECK (factor > 0),
  PRIMARY KEY (rate_version_id, category_key)
);

ALTER TABLE product ADD COLUMN IF NOT EXISTS delivery_category TEXT;
DO $$ BEGIN
  ALTER TABLE product ADD CONSTRAINT fk_product_delivery_category
    FOREIGN KEY (delivery_category) REFERENCES delivery_size_category(key) ON UPDATE CASCADE ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
