-- 0030_warranty_tickets.sql — W1 (owner, 23 Dec 2026): warranty tickets.
-- Spec: docs/superpowers/specs/2026-12-23-warranty-tickets-design.md
--
--   warranty_tickets        one row per ticket. Shown as WT-0001 (from ticket_id). Contact details are COPIED from
--                           the customer, so editing them here never changes the customer record.
--   warranty_ticket_items   the affected equipment, copied from the order (or typed in), so a later change to the
--                           order never rewrites a ticket.
--   warranty_ticket_emails  staff alerts waiting to be sent or sent ("assigned to you"). Never customers.
--   warranty_ticket_events  the history. Append-only: the code never updates or deletes a row.
--
-- Links to workorder / customer are ON DELETE SET NULL: a ticket outlives them. The legacy `service` table (0 rows)
-- is not used and not touched.
-- Numbered 0030: 0022 (#160), 0028 (#186) and 0029 (#188) are held by unmerged PRs; no dependency on any of them.
-- ADDITIVE + IDEMPOTENT. Neon dev only — Production is the owner's call at merge time. The code is 42P01-safe:
-- before this migration the Warranty menu is hidden and the API answers "not ready".
-- Paired rollback: 0030_warranty_tickets_down.sql.

CREATE TABLE IF NOT EXISTS warranty_tickets (
  ticket_id       SERIAL PRIMARY KEY,
  create_key      TEXT UNIQUE,                       -- one per open form, so a double press makes one ticket
  title           VARCHAR(120) NOT NULL CHECK (title <> ''),
  description     TEXT NOT NULL CHECK (description <> ''),
  status          TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'In progress', 'Waiting on customer', 'Waiting on parts', 'Resolved')),
  priority        TEXT NOT NULL DEFAULT 'Normal' CHECK (priority IN ('Urgent', 'High', 'Normal')),
  coverage        TEXT NOT NULL DEFAULT 'Not decided' CHECK (coverage IN ('Not decided', 'Covered', 'Not covered', 'Goodwill')),
  coverage_reason TEXT,
  resolution      TEXT,
  workorder_id    INTEGER REFERENCES workorder(workorder_id) ON DELETE SET NULL,
  customer_id     INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  invoice_ref     TEXT,
  contact_name    TEXT NOT NULL CHECK (contact_name <> ''),
  contact_phone   TEXT,
  contact_email   TEXT,
  site_address    TEXT,
  assigned_to     VARCHAR(2) REFERENCES users(id) ON DELETE SET NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  created_by      VARCHAR(2),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_by     VARCHAR(2),
  resolved_at     TIMESTAMPTZ,
  CHECK ((status = 'Resolved') = (resolved_at IS NOT NULL)),
  CHECK (coverage = 'Not decided' OR coverage_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS warranty_tickets_open_idx ON warranty_tickets (assigned_to) WHERE status <> 'Resolved';
CREATE INDEX IF NOT EXISTS warranty_tickets_workorder_idx ON warranty_tickets (workorder_id);
CREATE INDEX IF NOT EXISTS warranty_tickets_customer_idx ON warranty_tickets (customer_id);

CREATE TABLE IF NOT EXISTS warranty_ticket_items (
  id                 SERIAL PRIMARY KEY,
  ticket_id          INTEGER NOT NULL REFERENCES warranty_tickets(ticket_id) ON DELETE CASCADE,
  workorder_items_id INTEGER REFERENCES workorder_items(workorder_items_id) ON DELETE SET NULL,
  sku                VARCHAR,
  name               TEXT NOT NULL CHECK (name <> ''),
  condition          TEXT,
  quantity           NUMERIC NOT NULL CHECK (quantity > 0),
  serial_number      TEXT,
  lot_numbers        TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS warranty_ticket_items_ticket_idx ON warranty_ticket_items (ticket_id);
CREATE INDEX IF NOT EXISTS warranty_ticket_items_woitem_idx ON warranty_ticket_items (workorder_items_id);

CREATE TABLE IF NOT EXISTS warranty_ticket_events (
  id         BIGSERIAL PRIMARY KEY,
  ticket_id  INTEGER NOT NULL REFERENCES warranty_tickets(ticket_id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,          -- note | call | email | created | status | assigned | priority | coverage | resolution | details | item
  body       TEXT,
  old_value  TEXT,
  new_value  TEXT,
  user_id    VARCHAR(2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS warranty_ticket_events_ticket_idx ON warranty_ticket_events (ticket_id, id DESC);

CREATE TABLE IF NOT EXISTS warranty_ticket_emails (
  id          BIGSERIAL PRIMARY KEY,
  ticket_id   INTEGER NOT NULL REFERENCES warranty_tickets(ticket_id) ON DELETE CASCADE,
  to_user     VARCHAR(2) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by VARCHAR(2),
  status      TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sending', 'sent', 'failed', 'dropped')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  tried_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS warranty_ticket_emails_waiting_idx ON warranty_ticket_emails (id) WHERE status IN ('waiting', 'sending');
