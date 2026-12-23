// lib/migrationVersions.js — P51 (owner approved 16 Dec 2026): the database migrations this build of the
// portal expects (every up-migration in db/migrations, as recorded in schema_migrations.version).
//
// Kept as a list here rather than read from disk at run time, so the Vercel function needs no extra
// bundled files. scripts/ops-db-version-smoke.mjs fails CI if this list and db/migrations ever differ —
// a PR that adds a migration adds its name here too. (0022 belongs to the unmerged texting pilot #160.)
export const BUNDLED_MIGRATIONS = [
  '0001_podium',
  '0002_lead_lost_reason',
  '0003_customer_type',
  '0004_delivery_type',
  '0005_product_lots',
  '0006_user_roles_granted_by_fk',
  '0007_delivery_board_notes',
  '0008_delivery_run_order',
  '0009_lot_checklists',
  '0010_dispatch_evidence',
  '0011_free_weights',
  '0012_status_options',
  '0013_lot_photos',
  '0014_woo_stock_outbox',
  '0015_woo_outbox_claimed_at',
  '0016_woo_outbox_kind',
  '0017_woo_outbox_collection',
  '0018_ecom_auto_ticked',
  '0019_woo_outbox_item_id',
  '0020_product_condition',
  '0021_delivery_rates',
  '0023_to_be_booked_popup',
  '0024_delivery_postcode',
  '0025_supplier_products',
  '0026_supplier_stock_log',
  '0027_customer_state_postcode',
  '0029_backorders',
  '0030_warranty_tickets',
  '0031_warranty_files',
];

// Review I1: the only bundled migrations allowed to be absent from a ledger without a red warning — Neon
// dev's schema has them but its schema_migrations has no rows (applied by hand before the ledger existed;
// Production's ledger is complete). Anything else missing is red, whatever its number.
export const KNOWN_UNRECORDED = [
  '0002_lead_lost_reason',
  '0006_user_roles_granted_by_fk',
  '0007_delivery_board_notes',
  '0008_delivery_run_order',
];
