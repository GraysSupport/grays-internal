// lib/ecomCancelledNeedsYou.js — P19 (owner approved 8 Dec 2026, from the G25e1 review #5):
// GS's "Ecommerce checks pending" popup also lists CANCELLED workorders whose website add-back
// is waiting for a person (woo_stock_outbox kind 'increase', status 'needs_human').
//
// The popup reads Work Ordered workorders only, so before this a flagged add-back on a whole-
// cancelled workorder showed only on that workorder's Website panel and log. A flagged add-back
// unticks E-Commerce (lib/wooRestock.js); GS ticks "Check Ecommerce" once it's done by hand, which
// takes the workorder off this list again.
//
// READ-ONLY. 42P01/42703-safe: before migration 0014 (no outbox) or 0016 (no `kind`) there can be
// no add-backs, so the list is empty.

import { outboxHasKind } from './wooStock.js';

async function outboxReady(client) {
  const r = await client.query(`SELECT to_regclass('public.woo_stock_outbox') AS t`);
  return Boolean(r.rows?.[0]?.t);
}

/** Cancelled workorders, E-Commerce unticked, with an add-back that needs a person. Newest first. */
export async function listCancelledNeedingYou(client) {
  if (!(await outboxReady(client))) return [];
  if (!(await outboxHasKind(client))) return [];
  const { rows } = await client.query(
    `/* p19:list */ SELECT wo.workorder_id, wo.invoice_id, wo.status::text AS status, wo.ecommerce,
            wo.delivery_state, wo.estimated_completion, wo.date_created, c.name AS customer_name
       FROM workorder wo
       JOIN customers c ON c.id = wo.customer_id
      WHERE wo.status::text = 'Cancelled'
        AND wo.ecommerce IS NOT TRUE
        AND EXISTS (SELECT 1 FROM woo_stock_outbox o
                     WHERE o.workorder_id = wo.workorder_id AND o.kind = 'increase' AND o.status = 'needs_human')
      ORDER BY wo.date_created DESC`
  );
  return rows || [];
}
