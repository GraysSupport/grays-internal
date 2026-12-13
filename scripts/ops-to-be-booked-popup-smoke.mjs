// scripts/ops-to-be-booked-popup-smoke.mjs — offline smoke for P43 (owner, 11 Dec 2026; queued
// 14 Dec 2026): a one-time "Recently completed — to be booked" popup for superadmin + logistics.
// Completing a workorder creates its To Be Booked delivery (date_created = completion time);
// each SA / logistics user sees it once in the popup, and opening it clears it for THAT user only.
//
//   node scripts/ops-to-be-booked-popup-smoke.mjs

import {
  TO_BE_BOOKED_POPUP_ROLES,
  canSeeToBeBookedPopup,
  listToBeBookedPopup,
  markToBeBookedSeen,
  handleToBeBookedPopup,
} from '../lib/toBeBookedPopup.js';

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const GO_LIVE = '2026-12-14T00:00:00Z';
const missingTable = () => Object.assign(new Error('relation "delivery_to_be_booked_seen" does not exist'), { code: '42P01' });

// In-memory deliveries + seen marks. Only what the module reads/writes.
function fakeDb({ migrated = true } = {}) {
  const deliveries = [
    { delivery_id: 1, workorder_id: 101, invoice_id: 'INV-1', delivery_status: 'To Be Booked', date_created: '2026-12-14T02:00:00Z', customer_name: 'A', delivery_suburb: 'Altona North', delivery_state: 'VIC', delivery_type: 'Delivery', items: [{ product_name: 'Treadmill', quantity: 1 }] },
    { delivery_id: 2, workorder_id: 102, invoice_id: 'INV-2', delivery_status: 'To Be Booked', date_created: '2026-12-13T02:00:00Z', customer_name: 'B' }, // before go-live
    { delivery_id: 3, workorder_id: 103, invoice_id: 'INV-3', delivery_status: 'Booked for Delivery', date_created: '2026-12-14T03:00:00Z', customer_name: 'C' }, // already booked
    { delivery_id: 4, workorder_id: 104, invoice_id: 'INV-4', delivery_status: 'To Be Booked', date_created: '2026-12-14T04:00:00Z', customer_name: 'D', delivery_type: 'Customer Collect' },
  ];
  const seen = []; // { delivery_id, user_id }
  const sql = [];
  return {
    deliveries, seen, sql,
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      sql.push(t);
      if (!migrated && /delivery_to_be_booked_seen|ops_popup_go_live/i.test(t)) throw missingTable();
      if (/^SELECT/i.test(t) && /FROM delivery d/i.test(t)) {
        const ok = /delivery_status = 'To Be Booked'/i.test(t) && /live_at/i.test(t) && /NOT EXISTS/i.test(t) && /s\.user_id = \$1/i.test(t);
        if (!ok) return { rows: deliveries, rowCount: deliveries.length }; // wrong filter → test notices
        const user = params[0];
        const rows = deliveries.filter((d) => d.delivery_status === 'To Be Booked' && d.date_created >= GO_LIVE
          && !seen.some((s) => s.delivery_id === d.delivery_id && s.user_id === user))
          .map((d) => ({ ...d, completed_at: d.date_created }));
        return { rows, rowCount: rows.length };
      }
      if (/^INSERT INTO delivery_to_be_booked_seen/i.test(t)) {
        const [user, deliveryId, workorderId] = params;
        let n = 0;
        for (const d of deliveries) {
          const hit = (deliveryId != null && d.delivery_id === deliveryId) || (workorderId != null && d.workorder_id === workorderId);
          if (!hit || d.delivery_status !== 'To Be Booked') continue;
          if (seen.some((s) => s.delivery_id === d.delivery_id && s.user_id === user)) continue; // ON CONFLICT DO NOTHING
          seen.push({ delivery_id: d.delivery_id, user_id: user }); n += 1;
        }
        return { rows: [], rowCount: n };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

function fakeRes() {
  return {
    statusCode: 200, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
}

console.log('who sees the popup');
check('roles are superadmin + logistics', JSON.stringify(TO_BE_BOOKED_POPUP_ROLES) === JSON.stringify(['superadmin', 'logistics']));
check('superadmin sees it', canSeeToBeBookedPopup({ id: 'NB', roles: ['superadmin'] }));
check('logistics sees it', canSeeToBeBookedPopup({ id: 'LG', roles: ['logistics'] }));
check('role names are case-insensitive', canSeeToBeBookedPopup({ id: 'LG', roles: ['Logistics'] }));
check('sales does not', !canSeeToBeBookedPopup({ id: 'SA', roles: ['sales'] }));
check('staff / admin do not', !canSeeToBeBookedPopup({ id: 'ST', roles: ['staff', 'admin'] }));
check('workshop does not', !canSeeToBeBookedPopup({ id: 'WS', roles: ['workshop'] }));
check('the WK kiosk does not, whatever its token says', !canSeeToBeBookedPopup({ id: 'WK', roles: ['superadmin'] }));
check('logistics + technician still sees it (logistics is a full-access role, G17)', canSeeToBeBookedPopup({ id: 'TL', roles: ['technician', 'logistics'] }));
check('no login → no popup', !canSeeToBeBookedPopup(null));

console.log('list');
{
  const db = fakeDb();
  const r = await listToBeBookedPopup(db, 'NB');
  check('available after the migration', r.available === true);
  check('lists only To Be Booked deliveries created after go-live', JSON.stringify(r.rows.map((x) => x.delivery_id)) === '[1,4]', JSON.stringify(r.rows.map((x) => x.delivery_id)));
  check('Customer Collect jobs are included', r.rows.some((x) => x.delivery_type === 'Customer Collect'));
  check('rows carry the completed time', r.rows[0].completed_at === '2026-12-14T02:00:00Z');
  check('query is per user ($1 = the user id)', db.sql.some((s) => /s\.user_id = \$1/.test(s)));
  check('oldest first', /ORDER BY d\.date_created ASC/i.test(db.sql[0]));
}

console.log('seen is per user');
{
  const db = fakeDb();
  const m = await markToBeBookedSeen(db, 'NB', { deliveryId: 1 });
  check('marking works', m.ok && m.marked === 1);
  check('NB no longer sees delivery 1', !(await listToBeBookedPopup(db, 'NB')).rows.some((x) => x.delivery_id === 1));
  check('LG still sees delivery 1', (await listToBeBookedPopup(db, 'LG')).rows.some((x) => x.delivery_id === 1));
  const again = await markToBeBookedSeen(db, 'NB', { deliveryId: 1 });
  check('marking twice is harmless', again.ok && again.marked === 0);
  const byWo = await markToBeBookedSeen(db, 'LG', { workorderId: 104 });
  check('opening the workorder marks its To Be Booked delivery', byWo.ok && byWo.marked === 1);
  check('… for that user only', (await listToBeBookedPopup(db, 'NB')).rows.some((x) => x.delivery_id === 4));
  const bad = await markToBeBookedSeen(db, 'NB', {});
  check('no id → 400', !bad.ok && bad.status === 400);
  const bad2 = await markToBeBookedSeen(db, 'NB', { deliveryId: 'abc' });
  check('bad id → 400', !bad2.ok && bad2.status === 400);
  const big = await markToBeBookedSeen(db, 'NB', { deliveryId: 1e12 });
  check('id beyond the Postgres int range → 400 (not a 500)', !big.ok && big.status === 400);
}

console.log('before the migration (42P01-safe)');
{
  const db = fakeDb({ migrated: false });
  const r = await listToBeBookedPopup(db, 'NB');
  check('list is empty + unavailable', r.available === false && r.rows.length === 0);
  const m = await markToBeBookedSeen(db, 'NB', { deliveryId: 1 });
  check('marking is a quiet no-op', m.ok && m.available === false && m.marked === 0);
}

console.log('handler (server re-checks roles from the token)');
{
  const db = fakeDb();
  const asUser = (auth) => ({ getAuth: () => auth });
  let res = fakeRes();
  await handleToBeBookedPopup({ method: 'GET', query: {} }, res, db, asUser(null));
  check('no login → 401', res.statusCode === 401);
  res = fakeRes();
  await handleToBeBookedPopup({ method: 'GET', query: {} }, res, db, asUser({ id: 'SA', roles: ['sales'] }));
  check('sales → 403', res.statusCode === 403);
  res = fakeRes();
  await handleToBeBookedPopup({ method: 'GET', query: {} }, res, db, asUser({ id: 'WS', roles: ['workshop'] }));
  check('workshop → 403', res.statusCode === 403);
  res = fakeRes();
  await handleToBeBookedPopup({ method: 'GET', query: {} }, res, db, asUser({ id: 'LG', roles: ['logistics'] }));
  check('logistics → 200 with rows', res.statusCode === 200 && res.body.rows.length === 2);
  res = fakeRes();
  await handleToBeBookedPopup({ method: 'POST', query: {}, body: { delivery_id: 1 } }, res, db, asUser({ id: 'LG', roles: ['logistics'] }));
  check('POST marks seen for the token user (not a body user_id)', res.statusCode === 200 && db.seen.some((s) => s.user_id === 'LG' && s.delivery_id === 1));
  res = fakeRes();
  await handleToBeBookedPopup({ method: 'POST', query: {}, body: { delivery_id: 4, user_id: 'NB' } }, res, db, asUser({ id: 'LG', roles: ['logistics'] }));
  check('a body user_id is ignored', !db.seen.some((s) => s.user_id === 'NB'));
  res = fakeRes();
  await handleToBeBookedPopup({ method: 'POST', query: { workorder_id: '101' }, body: {} }, res, db, asUser({ id: 'NB', roles: ['superadmin'] }));
  check('POST ?workorder_id= marks by workorder', res.statusCode === 200 && db.seen.some((s) => s.user_id === 'NB' && s.delivery_id === 1));
  res = fakeRes();
  await handleToBeBookedPopup({ method: 'POST', query: {}, body: { delivery_id: 1 } }, res, db, asUser({ id: 'SA', roles: ['sales'] }));
  check('sales cannot mark → 403', res.statusCode === 403);
  res = fakeRes();
  await handleToBeBookedPopup({ method: 'DELETE', query: {} }, res, db, asUser({ id: 'NB', roles: ['superadmin'] }));
  check('other methods → 405', res.statusCode === 405);
}

console.log(`\nP43 to-be-booked popup smoke: ${passed} checks passed`);
