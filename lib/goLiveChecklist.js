// lib/goLiveChecklist.js — P27 (owner approved 8 Dec 2026): the website stock sync "go-live
// checklist". One read-only card for superadmins that shows, from the database and the env
// switches only, everything that has to be true for the sync to run live:
//
//   migrations       database updates 0014–0018 applied (0018 = automatic E-Commerce ticks stamped)
//   sync_on          FEATURE_WOO_STOCK_SYNC is on
//   connection       the website connection is set (WOO_BASE_URL + key + secret; not the mock)
//   cron             CRON_SECRET is set (both scheduled jobs: daily retries + the Monday drift report, P25)
//   drift_report     the latest Monday drift report read every product, within the last 8 days
//   outbox_problems  no website updates that need a person, failed, or are stuck sending
//   dryrun_lines     no collection lines left over from the dry run (P22 button, or done by hand)
//   dry_run          is dry run on? (information, not a fault)
//
// STRICTLY READ-ONLY: SELECTs only, no website call, no env change. It never returns a key, a
// secret or the website address. Every query is 42P01/42703-safe: a check that can't run shows
// "unknown", never a false "ok", and the other checks still answer.

import { isWooStockSyncEnabled, isWooStockDryRun } from './wooStock.js';
import { wooConfigured } from './woocommerce.js';

const truthy = (v) => String(v ?? '').trim().toLowerCase() === 'true';
const DAY_MS = 24 * 60 * 60 * 1000;
export const REPORT_MAX_AGE_DAYS = 8; // a weekly (Monday) report, plus a day's grace
// Same as the daily job's sweep (lib/wooStockRetry.js STUCK_SENDING_MINUTES — not imported, that
// would make an import cycle through websiteStockView.js; the smoke pins the two equal). Review m1.
export const STUCK_AFTER_MINUTES = 60;

const parse = (v) => {
  if (v == null) return null;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return v;
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const melDate = (d) => {
  try {
    return new Date(d).toLocaleDateString('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return String(d);
  }
};
const item = (key, label, state, detail) => ({ key, label, state, detail });
const unknown = (key, label) => item(key, label, 'unknown', "Couldn't check this from the database");

async function readSchema(client) {
  const has = (table, col) => `EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('${table}') AND attname = '${col}' AND NOT attisdropped)`;
  const { rows } = await client.query(
    `/* p27:schema */ SELECT to_regclass('woo_stock_outbox') IS NOT NULL AS outbox,
            ${has('woo_stock_outbox', 'claimed_at')} AS claimed_at,
            ${has('woo_stock_outbox', 'kind')} AND ${has('woo_stock_outbox', 'reverses_id')} AS kind,
            ${has('woo_stock_outbox', 'collection_id')} AS collection_id,
            ${has('workorder', 'ecommerce_auto_ticked_at')} AS auto_ticked,
            to_regclass('integration_sync_log') IS NOT NULL AS sync_log`
  );
  const r = rows?.[0] || {};
  return {
    outbox: Boolean(r.outbox), claimed_at: Boolean(r.claimed_at), kind: Boolean(r.kind),
    collection_id: Boolean(r.collection_id), auto_ticked: Boolean(r.auto_ticked), sync_log: Boolean(r.sync_log),
  };
}

function migrationsItem(schema) {
  const label = 'Database updates 0014–0018 applied';
  if (!schema) return unknown('migrations', label);
  const missing = [];
  if (!schema.outbox) missing.push('0014 (website update queue)');
  if (!schema.claimed_at) missing.push('0015 (stuck-send recovery)');
  if (!schema.kind) missing.push('0016 (cancellations back in stock)');
  if (!schema.collection_id) missing.push('0017 (collections to the website)');
  if (!schema.auto_ticked) missing.push('0018 (automatic E-Commerce ticks stamped)');
  return missing.length
    ? item('migrations', label, 'warn', `Missing: ${missing.join(', ')}`)
    : item('migrations', label, 'ok', 'All applied');
}

async function driftItem(client, schema, now) {
  const label = 'Latest Monday drift report read every product';
  if (schema && !schema.sync_log) return unknown('drift_report', label);
  const { rows } = await client.query(
    `/* p27:drift */ SELECT created_at, status, payload FROM integration_sync_log
      WHERE source = 'woocommerce' AND event_type = 'stock_drift_report' ORDER BY id DESC LIMIT 1`
  );
  const r = rows?.[0];
  if (!r) return item('drift_report', label, 'warn', 'No drift report yet (it runs on Mondays)');
  const payload = parse(r.payload) || {};
  const c = payload.counts;
  const checked = Number(c?.checked) || 0;
  const unread = Number(c?.unknown) || 0;
  const when = melDate(r.created_at);
  const ageDays = (now.getTime() - new Date(r.created_at).getTime()) / DAY_MS;
  if (ageDays > REPORT_MAX_AGE_DAYS) return item('drift_report', label, 'warn', `The last report is from ${when} — older than a week`);
  // Never a false ✅ (review I1, I2): a sample-data (mock) report, or one that read nothing.
  if (payload.source && payload.source !== 'live') return item('drift_report', label, 'warn', `The last report (${when}) used sample website data, not the real website`);
  if (!c || typeof c !== 'object') return item('drift_report', label, 'unknown', `The last report (${when}) has no product counts`);
  if (checked <= 0) return item('drift_report', label, 'warn', `The last report (${when}) checked no products`);
  if (unread > 0 || r.status !== 'ok') return item('drift_report', label, 'warn', `Report of ${when} read ${Math.max(0, checked - unread)} of ${checked} products`);
  return item('drift_report', label, 'ok', `Report of ${when} read all ${checked} products (${plural(Number(c.mismatches) || 0, 'difference', 'differences')})`);
}

async function problemsItem(client, schema) {
  const label = 'No website updates that need you, failed or are stuck';
  if (!schema?.outbox) return unknown('outbox_problems', label);
  const since = schema.claimed_at ? 'COALESCE(claimed_at, created_at)' : 'created_at';
  const { rows } = await client.query(
    `/* p27:problems */ SELECT CASE WHEN status = 'sending' THEN 'stuck' ELSE status END AS status, COUNT(*)::int AS n
       FROM woo_stock_outbox
      WHERE status IN ('needs_human', 'failed')
         OR (status = 'sending' AND ${since} < NOW() - make_interval(mins => $1::int))
      GROUP BY 1`,
    [STUCK_AFTER_MINUTES]
  );
  const n = Object.fromEntries((rows || []).map((x) => [x.status, Number(x.n) || 0]));
  const parts = [n.needs_human && `${n.needs_human} need you`, n.failed && `${n.failed} failed`, n.stuck && `${n.stuck} stuck sending`].filter(Boolean);
  return parts.length
    ? item('outbox_problems', label, 'warn', `${parts.join(', ')} — see the workorder / collection Website panels`)
    : item('outbox_problems', label, 'ok', 'None');
}

async function dryRunLinesItem(client, schema) {
  const label = 'No collection lines left over from the dry run';
  if (!schema?.outbox) return unknown('dryrun_lines', label);
  if (!schema.collection_id) return item('dryrun_lines', label, 'ok', 'None');
  const { rows } = await client.query(
    `/* p27:dryrun-lines */ SELECT COUNT(*)::int AS rows, COALESCE(SUM(qty), 0)::numeric AS units, COUNT(DISTINCT collection_id)::int AS collections
       FROM woo_stock_outbox
      WHERE collection_id IS NOT NULL AND status = 'dry_run' AND NOT (COALESCE(result, '{}'::jsonb) ? 'live_from_dry_run')`
  );
  const r = rows?.[0] || {};
  const lines = Number(r.rows) || 0;
  if (!lines) return item('dryrun_lines', label, 'ok', 'None');
  return item('dryrun_lines', label, 'warn',
    `${plural(lines, 'line', 'lines')} (${plural(Number(r.units) || 0, 'unit', 'units')}) on ${plural(Number(r.collections) || 0, 'collection', 'collections')} were recorded as dry run — check they were added by hand, or use "Send dry-run lines live" on each collection`);
}

/** Run one check; a failing query only makes that check "unknown". */
async function safe(fn, key, label) {
  try { return await fn(); } catch (err) {
    console.error(`go-live checklist: ${key} failed:`, err?.code || '', err?.message || err);
    return unknown(key, label);
  }
}

/**
 * GET /api/website-stock?resource=golive — the checklist. Read-only.
 * @returns {{ items: Array<{key,label,state:'ok'|'warn'|'info'|'unknown',detail}>, ready: boolean, live: boolean }}
 */
export async function buildGoLiveChecklist(client, { env = process.env, now = new Date() } = {}) {
  const schema = await readSchema(client).catch((err) => { console.error('go-live checklist: schema failed:', err?.message || err); return null; });
  const enabled = isWooStockSyncEnabled(env);
  const dry = isWooStockDryRun(env);
  const mock = truthy(env?.WOO_MOCK);
  // Review I3: the env checks only see the deployment serving the card — say which one.
  const environment = ({ production: 'Production', preview: 'Preview', development: 'Development' })[String(env?.VERCEL_ENV || '').toLowerCase()] || 'this environment';
  const inEnv = environment === 'this environment' ? 'in this environment' : `in ${environment}`;

  const items = [
    migrationsItem(schema),
    enabled
      ? item('sync_on', 'Website stock sync switched on', 'ok', 'On')
      : item('sync_on', 'Website stock sync switched on', 'warn', 'Off — nothing is sent to the website'),
    mock
      ? item('connection', 'Website connection set up', 'warn', `Using sample website data (mock) ${inEnv}, not the real website`)
      : wooConfigured(env)
        ? item('connection', 'Website connection set up', 'ok', `Set ${inEnv}`)
        : item('connection', 'Website connection set up', 'warn', `Address, key or secret missing ${inEnv}`),
    String(env?.CRON_SECRET || '').trim()
      ? item('cron', 'Scheduled jobs secret set (daily retries + Monday report)', 'ok', `Set ${inEnv}`)
      : item('cron', 'Scheduled jobs secret set (daily retries + Monday report)', 'warn', `CRON_SECRET is not set ${inEnv}`),
    await safe(() => driftItem(client, schema, now), 'drift_report', 'Latest Monday drift report read every product'),
    await safe(() => problemsItem(client, schema), 'outbox_problems', 'No website updates that need you, failed or are stuck'),
    await safe(() => dryRunLinesItem(client, schema), 'dryrun_lines', 'No collection lines left over from the dry run'),
    dry
      ? item('dry_run', 'Dry run', 'info', 'Dry run is on — nothing is written to the website')
      : item('dry_run', 'Dry run', 'ok', 'Off — the website is updated live'),
  ];
  const ready = items.every((x) => x.state === 'ok' || x.state === 'info');
  return { items, ready, live: enabled && !dry, environment };
}
