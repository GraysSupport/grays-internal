-- 0031_warranty_files_down.sql — rollback of W2. Refuses while any file is recorded (deleted ones too: they are the
-- record of who removed what). The files in SharePoint are never touched.

DO $$ DECLARE has_rows BOOLEAN := FALSE; BEGIN
  IF to_regclass('public.warranty_ticket_files') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM warranty_ticket_files)' INTO has_rows;
    IF has_rows THEN RAISE EXCEPTION 'W2 rollback refused: there are files on warranty tickets'; END IF;
  END IF;
END $$;

DROP TABLE IF EXISTS warranty_ticket_files;
DROP TABLE IF EXISTS warranty_ticket_folders;
