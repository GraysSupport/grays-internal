-- 0028_sms_inbox.sql — S3 (owner, interactive 21 Dec 2026: "continue building the chatting feature
-- based on PR 160"): work a texting conversation as a team — assign it, close / reopen it, and link it
-- to a portal customer. Builds on 0022_sms_pilot (#160).
--
--   sms_conversations.status       'open' (default) | 'closed'. A customer's reply or a staff send
--                                  reopens a closed conversation.
--   sms_conversations.assigned_to  the user working it (NULL = unassigned)
--   sms_conversations.closed_at / closed_by
--   sms_conversations.customer_id  the portal customer this number belongs to (NULL = not linked)
--   sms_conversation_events        who assigned / closed / reopened / linked, and when (shown in the
--                                  thread as grey lines). Append-only from the API.
--
-- ADDITIVE + IDEMPOTENT. Neon dev only — Production is the owner's call at merge (after 0022).
-- The code is 42703/42P01-safe: before this migration the inbox lists conversations as the pilot did
-- and the assign / close / link buttons answer 409 "run migration 0028".
-- Paired rollback: 0028_sms_inbox_down.sql.

ALTER TABLE sms_conversations ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open';
DO $$ BEGIN
  ALTER TABLE sms_conversations ADD CONSTRAINT sms_conversations_status_check CHECK (status IN ('open', 'closed'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER TABLE sms_conversations ADD COLUMN IF NOT EXISTS assigned_to VARCHAR(2) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sms_conversations ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE sms_conversations ADD COLUMN IF NOT EXISTS closed_by VARCHAR(2) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sms_conversations ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS sms_conversations_status_idx ON sms_conversations (status, last_message_at DESC);
CREATE INDEX IF NOT EXISTS sms_conversations_assigned_idx ON sms_conversations (assigned_to) WHERE assigned_to IS NOT NULL;

CREATE TABLE IF NOT EXISTS sms_conversation_events (
  id               BIGSERIAL PRIMARY KEY,
  conversation_id  INTEGER NOT NULL REFERENCES sms_conversations(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('assigned', 'unassigned', 'closed', 'reopened', 'customer_linked', 'customer_unlinked')),
  detail           TEXT,                    -- e.g. the assignee's or customer's name at the time
  by_user          VARCHAR(2) REFERENCES users(id) ON DELETE SET NULL,  -- NULL = the customer (a reply reopened it)
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sms_conversation_events_idx ON sms_conversation_events (conversation_id, created_at);
