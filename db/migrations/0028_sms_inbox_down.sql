-- 0028_sms_inbox_down.sql — reverses 0028_sms_inbox.sql. Loses assignments, closed state, customer
-- links and the conversation activity lines; texts themselves (sms_messages) are untouched.
DROP TABLE IF EXISTS sms_conversation_events;
DROP INDEX IF EXISTS sms_conversations_assigned_idx;
DROP INDEX IF EXISTS sms_conversations_status_idx;
ALTER TABLE sms_conversations DROP COLUMN IF EXISTS customer_id;
ALTER TABLE sms_conversations DROP COLUMN IF EXISTS closed_by;
ALTER TABLE sms_conversations DROP COLUMN IF EXISTS closed_at;
ALTER TABLE sms_conversations DROP COLUMN IF EXISTS assigned_to;
ALTER TABLE sms_conversations DROP CONSTRAINT IF EXISTS sms_conversations_status_check;
ALTER TABLE sms_conversations DROP COLUMN IF EXISTS status;
