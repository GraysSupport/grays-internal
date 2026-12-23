-- 0031_warranty_files.sql — W2 (owner, 23 Dec 2026): photos, videos and documents on warranty tickets.
-- Spec: docs/superpowers/specs/2026-12-23-warranty-tickets-design.md §5
--
-- The files live in SharePoint, never here. These tables only remember where they are:
--   warranty_ticket_folders  the one SharePoint folder of a ticket, by id, so a later invoice change never splits it.
--   warranty_ticket_files    one row per file: who, when, size. A deleted file keeps its row (deleted_at / deleted_by);
--                            the file itself goes to the SharePoint recycle bin.
--
-- Needs 0030 (warranty_tickets). ADDITIVE + IDEMPOTENT. Neon dev only — Production is the owner's call at merge time.
-- The code is 42P01-safe: before this migration tickets work as before and the file area says it is not ready.
-- Paired rollback: 0031_warranty_files_down.sql.

CREATE TABLE IF NOT EXISTS warranty_ticket_folders (
  ticket_id     INTEGER PRIMARY KEY REFERENCES warranty_tickets(ticket_id) ON DELETE CASCADE,
  drive_item_id TEXT NOT NULL,
  name          TEXT NOT NULL,
  web_url       TEXT,
  created_by    VARCHAR(2),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS warranty_ticket_files (
  id            SERIAL PRIMARY KEY,
  ticket_id     INTEGER NOT NULL REFERENCES warranty_tickets(ticket_id) ON DELETE CASCADE,
  drive_item_id TEXT NOT NULL UNIQUE,      -- one row per SharePoint file, so finishing an upload twice records it once
  file_name     TEXT NOT NULL,
  mime_type     TEXT,
  size_bytes    BIGINT,
  uploaded_by   VARCHAR(2),
  uploaded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_by    VARCHAR(2),
  deleted_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS warranty_ticket_files_ticket_idx ON warranty_ticket_files (ticket_id) WHERE deleted_at IS NULL;
