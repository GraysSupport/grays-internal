// lib/driftReportSummary.js — the counts-only read of the latest weekly website drift report (P50), shared by
// the dashboard tile (lib/websiteStockView.js) and the go-live checklist (lib/goLiveChecklist.js, P58).
// It lives on its own because websiteStockView imports the checklist, so the checklist can't import it back.
//
// READ-ONLY: one SELECT. It never asks for the whole payload, whose `rows` hold every mismatch.

export const DRIFT_EVENT = 'stock_drift_report';

/**
 * The newest stored report, or null when there is none. `counts` is null when the report has none, so a caller
 * can tell "no counts" from "zero". The table must exist: a missing one throws 42P01 for the caller to handle.
 */
export async function readDriftSummary(client) {
  const { rows } = await client.query(
    `/* p50:report-summary */ SELECT created_at, status, error, payload->'counts' AS counts,
            payload->>'checkedAt' AS checked_at, payload->>'source' AS source
       FROM integration_sync_log WHERE source = 'woocommerce' AND event_type = $1 ORDER BY id DESC LIMIT 1`,
    [DRIFT_EVENT]
  );
  const r = rows?.[0];
  if (!r) return null;
  const counts = typeof r.counts === 'string' ? JSON.parse(r.counts) : r.counts;
  return { ...r, counts: counts ?? null };
}
