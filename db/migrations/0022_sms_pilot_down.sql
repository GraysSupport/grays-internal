-- Rollback for 0022_sms_pilot.sql. Drops the pilot's texting tables (and the texts in them).
DROP TABLE IF EXISTS sms_gateway_status;
DROP TABLE IF EXISTS sms_webhook_events;
DROP TABLE IF EXISTS sms_messages;
DROP TABLE IF EXISTS sms_conversations;
