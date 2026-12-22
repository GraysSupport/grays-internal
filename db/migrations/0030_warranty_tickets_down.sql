-- 0030_warranty_tickets_down.sql — rollback of W1. Refuses while any ticket exists: tickets are customer history
-- and are never deleted by a rollback. Export and clear them on purpose first.

DO $$ DECLARE has_rows BOOLEAN := FALSE; BEGIN
  IF to_regclass('public.warranty_tickets') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM warranty_tickets)' INTO has_rows;
    IF has_rows THEN RAISE EXCEPTION 'W1 rollback refused: there are warranty tickets'; END IF;
  END IF;
END $$;

DROP TABLE IF EXISTS warranty_ticket_emails;
DROP TABLE IF EXISTS warranty_ticket_events;
DROP TABLE IF EXISTS warranty_ticket_items;
DROP TABLE IF EXISTS warranty_tickets;
