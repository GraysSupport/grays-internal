// scripts/woo-collection-sent-by-smoke.mjs — offline smoke for P21 (owner approved 8 Dec 2026):
// per-line "Sent 2 by GS, 20 Nov" on the collection's Website stock panel.
//
// Who pressed Apply (result.by) and when (created_at) are already stored per outbox row; they
// weren't shown. Read-only display of stored data: GET ?resource=website adds `sentBy` per line
// (that SKU's sends for this collection, oldest first); the panel prints them.
//
//   node scripts/woo-collection-sent-by-smoke.mjs

import { getCollectionWebsite } from '../lib/wooCollection.js';
import { sentByText } from '../src/utils/collectionWebsite.js';

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const ON = { FEATURE_WOO_STOCK_SYNC: 'true', WOO_STOCK_SYNC_DRY_RUN: 'false' };

const ITEMS = [
  { collection_items_id: 1, product_sku: 'TEC-TR600', quantity: 3, name: 'Technogym Run 600' },
  { collection_items_id: 2, product_sku: 'LFT-BN1', quantity: 1, name: 'Life Fitness Bench' },
  { collection_items_id: 3, product_sku: 'OTHER', quantity: 4 },
];
const OUTBOX = [
  { id: 1, collection_id: 30, sku: 'TEC-TR600', qty: 2, status: 'sent', result: { by: 'GS', action: 'restock', before: 0, after: 2 }, last_error: null, created_at: '2026-11-20T03:10:00Z' },
  { id: 2, collection_id: 30, sku: 'TEC-TR600', qty: 1, status: 'dry_run', result: { by: 'GM', action: 'increase', before: 2, after: 3 }, last_error: null, created_at: '2026-11-22T05:00:00Z' },
  { id: 3, collection_id: 30, sku: 'TEC-TR600', qty: 5, status: 'cancelled', result: { by: 'GS' }, last_error: 'x', created_at: '2026-11-23T05:00:00Z' },
  { id: 4, collection_id: 30, sku: 'LFT-BN1', qty: 1, status: 'pending', result: { by: null }, last_error: null, created_at: '2026-11-24T23:30:00Z' },
];

function fakeDb({ items = ITEMS, outbox = OUTBOX } = {}) {
  const ITEMS_ = items; const OUTBOX_ = outbox;
  const res = (rows) => ({ rows, rowCount: rows.length });
  return {
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      if (/^(INSERT|UPDATE|DELETE)/i.test(t)) throw new Error(`read-only: ${t.slice(0, 50)}`);
      if (/attname = 'collection_id'/i.test(t) || /attname = 'kind'/i.test(t)) return res([{ has: true }]);
      if (/g25e2:collection/.test(t)) return res([{ id: 30, name: 'Fernwood', status: 'Completed', inventory_applied_at: null }]);
      if (/g25e2:items/.test(t)) return res(ITEMS_.map((x) => ({ ...x })));
      if (/g25e2:sent-by-sku/.test(t)) {
        const m = new Map();
        for (const o of OUTBOX_) if (o.status !== 'cancelled') m.set(o.sku, (m.get(o.sku) || 0) + o.qty);
        return res([...m].map(([sku, qty]) => ({ sku, qty })));
      }
      if (/g25e2:rows/.test(t)) return res(OUTBOX_.map((o) => ({ ...o })));
      return res([]);
    },
  };
}

console.log('GET adds who sent each line and when (read-only)');
{
  const r = await getCollectionWebsite(fakeDb(), 30, { env: ON });
  const tr = r.items.find((x) => x.sku === 'TEC-TR600');
  check('each send for the SKU, oldest first, with qty / who / when / status', JSON.stringify(tr.sentBy) === JSON.stringify([
    { qty: 2, by: 'GS', at: '2026-11-20T03:10:00Z', status: 'sent' },
    { qty: 1, by: 'GM', at: '2026-11-22T05:00:00Z', status: 'dry_run' },
  ]), JSON.stringify(tr.sentBy));
  check('cancelled rows are not "sent"', !tr.sentBy.some((s) => s.qty === 5));
  const bn = r.items.find((x) => x.sku === 'LFT-BN1');
  check('a waiting send with no recorded person → by null', bn.sentBy.length === 1 && bn.sentBy[0].by === null && bn.sentBy[0].status === 'pending');
  check('OTHER is still never listed', !r.items.some((x) => x.sku === 'OTHER'));
}

console.log('wording (Melbourne dates, Australian style)');
{
  check('one send', sentByText([{ qty: 2, by: 'GS', at: '2026-11-20T03:10:00Z', status: 'sent' }], { now: new Date('2026-12-09T00:00:00Z') }) === 'Sent 2 by GS, 20 Nov');
  check('several sends; dry run and waiting say so', sentByText([
    { qty: 2, by: 'GS', at: '2026-11-20T03:10:00Z', status: 'sent' },
    { qty: 1, by: 'GM', at: '2026-11-22T05:00:00Z', status: 'dry_run' },
    { qty: 1, by: null, at: '2026-11-24T23:30:00Z', status: 'pending' },
  ], { now: new Date('2026-12-09T00:00:00Z') }) === 'Sent 2 by GS, 20 Nov · 1 by GM, 22 Nov (dry run) · 1, 25 Nov (waiting)', sentByText([
    { qty: 2, by: 'GS', at: '2026-11-20T03:10:00Z', status: 'sent' },
    { qty: 1, by: 'GM', at: '2026-11-22T05:00:00Z', status: 'dry_run' },
    { qty: 1, by: null, at: '2026-11-24T23:30:00Z', status: 'pending' },
  ], { now: new Date('2026-12-09T00:00:00Z') }));
  check('Melbourne date, not UTC (23:30 UTC 24 Nov = 25 Nov in Melbourne)', /25 Nov/.test(sentByText([{ qty: 1, by: 'GS', at: '2026-11-24T23:30:00Z', status: 'sent' }])));
  check('nothing sent → empty', sentByText([]) === '' && sentByText(undefined) === '');
}

console.log('code review fixes (9 Dec 2026)');
{
  // #1: a SKU on two lines — the history goes on the first line only, labelled for the SKU.
  const items = [
    { collection_items_id: 1, product_sku: 'TEC-TR600', quantity: 2, name: 'Run 600' },
    { collection_items_id: 5, product_sku: 'TEC-TR600', quantity: 1, name: 'Run 600' },
  ];
  const r = await getCollectionWebsite(fakeDb({ items }), 30, { env: ON });
  const [a, b] = r.items;
  check('#1 first line carries the SKU history, marked as the SKU\'s', a.sentBy.length === 2 && a.sentBySku === true);
  check('#1 second line shows none (never contradicts its own Sent count)', b.sentBy.length === 0 && b.sentBySku === false);
  check('#1 wording for a shared SKU', sentByText(a.sentBy, { sku: true, now: new Date('2026-12-09T00:00:00Z') }).startsWith('This SKU: sent 2 by GS, 20 Nov'));
  // #3: pg returns a Date for created_at.
  const r2 = await getCollectionWebsite(fakeDb({ outbox: [{ id: 9, collection_id: 30, sku: 'LFT-BN1', qty: 1, status: 'sent', result: { by: 'GS' }, created_at: new Date('2026-11-20T03:10:00Z') }] }), 30, { env: ON });
  check('#3 a Date created_at becomes an ISO string', r2.items.find((x) => x.sku === 'LFT-BN1').sentBy[0].at === '2026-11-20T03:10:00.000Z');
  // #4: the year when it isn't this year.
  check('#4 last year shows the year', /20 Nov 2025/.test(sentByText([{ qty: 1, by: 'GS', at: '2025-11-20T03:10:00Z', status: 'sent' }], { now: new Date('2026-12-09T00:00:00Z') })));
  check('#4 this year has no year', sentByText([{ qty: 1, by: 'GS', at: '2026-11-20T03:10:00Z', status: 'sent' }], { now: new Date('2026-12-09T00:00:00Z') }) === 'Sent 1 by GS, 20 Nov');
  // #6: the other states are said so.
  check('#6 failed and needs-you wording', sentByText([{ qty: 1, by: 'GS', at: '2026-11-20T03:10:00Z', status: 'failed' }, { qty: 1, by: 'GS', at: '2026-11-21T03:10:00Z', status: 'needs_human' }], { now: new Date('2026-12-09T00:00:00Z') })
    === 'Sent 1 by GS, 20 Nov (failed — will retry) · 1 by GS, 21 Nov (needs you)');
}

console.log(`\nwoo-collection-sent-by smoke: ${passed} checks passed`);
