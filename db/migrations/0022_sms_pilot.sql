-- 0022_sms_pilot.sql — S1/S2 pilot (owner, 11 Dec 2026): two-way texting through the office
-- Android gateway phone (SMS Gateway for Android, cloud mode). Superadmin-only pilot, limited to
-- the numbers in SMS_PILOT_ALLOWED_NUMBERS.
--
-- P1 is REVERSED for the S-family (owner approved 11 Dec 2026): the in-house inbox is the system of
-- record, so message bodies ARE stored here. P1 still applies to every Podium table.
--
-- Additive + idempotent. Rollback: 0022_sms_pilot_down.sql.

-- One conversation per customer phone number (E.164, e.g. +61412345678).
CREATE TABLE IF NOT EXISTS sms_conversations (
  id               SERIAL PRIMARY KEY,
  phone            TEXT NOT NULL UNIQUE,
  display_name     TEXT,
  opted_out_at     TIMESTAMPTZ,            -- set by a STOP reply; sends are refused while set
  unread_count     INTEGER NOT NULL DEFAULT 0,
  last_message_at  TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sms_messages (
  id                  BIGSERIAL PRIMARY KEY,
  conversation_id     INTEGER NOT NULL REFERENCES sms_conversations(id) ON DELETE CASCADE,
  direction           TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  body                TEXT NOT NULL,
  -- out: queued → pending (gateway accepted) → sent → delivered | failed.  in: received.
  status              TEXT NOT NULL,
  gateway_message_id  TEXT UNIQUE,         -- our id for outbound (sent to the gateway); the phone's id for inbound
  sent_by             VARCHAR(2) REFERENCES users(id) ON DELETE SET NULL,
  error               TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_at           TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sms_messages_conversation_idx ON sms_messages (conversation_id, created_at);

-- Webhook envelopes already handled (the gateway retries with the same envelope id).
CREATE TABLE IF NOT EXISTS sms_webhook_events (
  envelope_id  TEXT PRIMARY KEY,
  event        TEXT NOT NULL,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Single row: when the gateway phone was last heard from (system:ping / any event).
CREATE TABLE IF NOT EXISTS sms_gateway_status (
  id            INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  device_id     TEXT,
  last_seen_at  TIMESTAMPTZ,
  last_event    TEXT
);
