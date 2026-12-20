-- 0023_to_be_booked_popup.sql — P43 (owner, 11 Dec 2026; queued 14 Dec 2026): one-time
-- "Recently completed — to be booked" popup for superadmin + logistics.
--
-- Completing a workorder already creates its To Be Booked delivery with date_created = NOW(),
-- so the completed time is on the delivery row — no new delivery column. This adds:
--   ops_popup_go_live            when a popup went live; P43 only lists deliveries created
--                                after its row (no flood of old jobs on the first load).
--                                The row is stamped when this migration runs.
--   delivery_to_be_booked_seen   which user has opened which delivery (seen is PER USER).
--
-- ADDITIVE + IDEMPOTENT. Apply ONLY to the Neon dev branch — prod is the owner's call at merge
-- time. The code is 42P01-safe: without these tables the popup simply has nothing to show.
-- Number 0023: 0022 is held by the unmerged texting pilot (#160).
-- Paired rollback: 0023_to_be_booked_popup_down.sql.

CREATE TABLE IF NOT EXISTS ops_popup_go_live (
  popup    VARCHAR(40) PRIMARY KEY,
  live_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ops_popup_go_live (popup, live_at) VALUES ('to_be_booked', NOW())
ON CONFLICT (popup) DO NOTHING;

CREATE TABLE IF NOT EXISTS delivery_to_be_booked_seen (
  delivery_id  INTEGER     NOT NULL REFERENCES delivery(delivery_id) ON DELETE CASCADE,
  user_id      VARCHAR(2)  NOT NULL,
  seen_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (delivery_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_delivery_tbb_seen_user ON delivery_to_be_booked_seen (user_id);
