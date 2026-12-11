// scripts/delivery-rates-admin-smoke.mjs — offline smoke for P37c (owner-approved spec 10 Dec 2026 §6
// "Rates admin"): /api/delivery-quote?resource=rates. SUPERADMIN ONLY. Editing never changes live
// prices: it saves a DRAFT version (a copy of the active one with the edits); a superadmin must
// approve a draft to make it active (the old one is retired, in one transaction). Nothing
// auto-applies. Writes only the rate tables — never deliveries, workorders or products.
//
//   node scripts/delivery-rates-admin-smoke.mjs
import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'p37c-smoke-secret';
const { handleDeliveryQuote } = await import('../lib/handlers/deliveryQuote.js');
const { validateDraftEdits } = await import('../lib/deliveryRates.js');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}
const bearer = (id, roles) => `Bearer ${jwt.sign({ id, email: `${id}@x`, roles }, process.env.JWT_SECRET)}`;
const GS = ['GS', ['superadmin']];

function makeDb({ missing = false, liveId = null } = {}) {
  const st = {
    sql: [], tx: [], released: false,
    versions: [{ id: 1, label: 'v1', status: 'active', tiers: { 2: 0.6, 3: 0.3, 4: 0.3, max_items: 4 }, notes: 'v1', jobs_used: 481, fitted_from: '2025-09-02', fitted_to: '2026-12-10', approved_by: null, approved_at: '2026-12-11' }],
    zoneRates: [
      { rate_version_id: 1, zone_key: 'melbourne-metro', mode: 'fixed', base_price: '309.00', guide_figure: null, carrier_cost_ref: '258.00', sample_jobs: 114 },
      { rate_version_id: 1, zone_key: 'northern-territory', mode: 'quote', base_price: null, guide_figure: null, carrier_cost_ref: null, sample_jobs: 0 },
    ],
    factors: [{ rate_version_id: 1, category_key: 'treadmills', factor: '1.00' }, { rate_version_id: 1, category_key: 'benches', factor: '0.70' }],
  };
  const rows = (r) => ({ rows: r, rowCount: r.length });
  const fail = (code, msg) => { const e = new Error(msg); e.code = code; throw e; };
  return {
    st,
    release() { st.released = true; },
    async query(text, params = []) {
      const t = String(text).replace(/\s+/g, ' ').trim();
      st.sql.push(t);
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(t)) { st.tx.push(t.toUpperCase()); return rows([]); }
      if (/\b(workorder|delivery|product)\b\s*(SET|\(|WHERE)/i.test(t.replace(/delivery_(zone|size|rate|category)\w*/g, ''))) throw new Error(`rates admin must not touch ${t.slice(0, 60)}`);
      if (missing && /delivery_/.test(t)) fail('42P01', 'relation "delivery_rate_version" does not exist');
      if (/dr:versions/.test(t)) return rows(st.versions.map((v) => ({ ...v })));
      if (/dr:zone-rates/.test(t)) return rows(st.zoneRates.filter((z) => params[0].includes(z.rate_version_id)).map((z) => ({ ...z, name: z.zone_key })));
      if (/dr:factors/.test(t)) return rows(st.factors.filter((f) => params[0].includes(f.rate_version_id)).map((f) => ({ ...f, label: f.category_key })));
      if (/dr:lock-active/.test(t)) return rows(liveId ? [{ id: liveId, approved_at: 'x' }] : st.versions.filter((v) => v.status === 'active'));
      if (/dr:new-version/.test(t)) {
        if (st.versions.some((v) => v.label === params[0])) fail('23505', 'duplicate key value violates unique constraint "delivery_rate_version_label_key"');
        const id = Math.max(...st.versions.map((v) => v.id)) + 1;
        st.versions.push({ id, label: params[0], notes: params[1], tiers: JSON.parse(params[2]), status: 'draft', created_by: params[3], jobs_used: null });
        return rows([{ id }]);
      }
      if (/dr:copy-zones/.test(t)) { const [to, from] = params; st.zoneRates.push(...st.zoneRates.filter((z) => z.rate_version_id === from).map((z) => ({ ...z, rate_version_id: to }))); return rows([]); }
      if (/dr:copy-factors/.test(t)) { const [to, from] = params; st.factors.push(...st.factors.filter((f) => f.rate_version_id === from).map((f) => ({ ...f, rate_version_id: to }))); return rows([]); }
      if (/dr:set-zone/.test(t)) {
        const [v, key, mode, base, guide] = params;
        const z = st.zoneRates.find((x) => x.rate_version_id === v && x.zone_key === key);
        if (!z) return rows([]);
        Object.assign(z, { mode, base_price: base, guide_figure: guide });
        return { rows: [], rowCount: 1 };
      }
      if (/dr:set-factor/.test(t)) {
        const [v, key, factor] = params;
        const f = st.factors.find((x) => x.rate_version_id === v && x.category_key === key);
        if (!f) return rows([]);
        f.factor = factor;
        return { rows: [], rowCount: 1 };
      }
      if (/dr:lock-version/.test(t)) return rows(st.versions.filter((v) => v.id === params[0]));
      if (/dr:retire/.test(t)) { st.versions.filter((v) => v.status === 'active').forEach((v) => { v.status = 'retired'; }); return rows([]); }
      if (/dr:activate/.test(t)) { const v = st.versions.find((x) => x.id === params[0]); v.status = 'active'; v.approved_by = params[1]; v.approved_at = 'now'; return { rows: [], rowCount: 1 }; }
      if (/dr:discard/.test(t)) {
        const v = st.versions.find((x) => x.id === params[0] && x.status === 'draft');
        if (!v) return { rows: [], rowCount: 0 };
        st.versions = st.versions.filter((x) => x !== v);
        st.zoneRates = st.zoneRates.filter((z) => z.rate_version_id !== v.id);
        st.factors = st.factors.filter((f) => f.rate_version_id !== v.id);
        return { rows: [], rowCount: 1 };
      }
      return rows([]);
    },
  };
}
async function call(method, who, { query = {}, body = {}, db = makeDb() } = {}) {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  await handleDeliveryQuote({ method, query: { resource: 'rates', ...query }, body, headers: who ? { authorization: bearer(...who) } : {} }, res, { getClient: async () => db });
  return { res, db };
}

console.log('access — superadmin only');
check('no login → 401', (await call('GET', null)).res.statusCode === 401);
for (const who of [['GA', ['admin']], ['SF', ['staff']], ['BR', ['sales']], ['LG', ['logistics']], ['ED', ['technician']]]) {
  const { res, db } = await call('GET', who);
  check(`${who[1][0]} → 403, no database work`, res.statusCode === 403 && db.st.sql.length === 0, String(res.statusCode));
}
check('PUT → 405 (Allow GET, POST)', (await call('PUT', GS)).res.statusCode === 405);

console.log('\nGET rates');
{
  const { res, db } = await call('GET', GS);
  const v1 = res.body.versions.find((v) => v.label === 'v1');
  check('lists versions with zones (numbers) and factors', res.statusCode === 200 && v1.status === 'active' && v1.zones.find((z) => z.key === 'melbourne-metro').base_price === 309 && v1.factors.find((f) => f.key === 'benches').factor === 0.7, JSON.stringify(res.body).slice(0, 300));
  check('…sample sizes shown', v1.zones.find((z) => z.key === 'melbourne-metro').sample_jobs === 114);
  check('…read-only, released', !db.st.tx.length && db.st.released);
}

console.log('\nsave a draft');
{
  const db = makeDb();
  const { res } = await call('POST', GS, { db, body: { action: 'draft', notes: 'Melb up $20', zones: [{ key: 'melbourne-metro', mode: 'fixed', base_price: 329 }], factors: [{ key: 'benches', factor: 0.75 }] } });
  check('draft created (201) as a copy of the active version with the edits', res.statusCode === 201 && res.body.status === 'draft', JSON.stringify(res.body));
  const draft = db.st.versions.find((v) => v.status === 'draft');
  check('…active v1 still active and unchanged (nothing auto-applies)', db.st.versions.find((v) => v.label === 'v1').status === 'active' && db.st.zoneRates.find((z) => z.rate_version_id === 1 && z.zone_key === 'melbourne-metro').base_price === '309.00');
  check('…draft has the edited zone and factor, other values copied', db.st.zoneRates.find((z) => z.rate_version_id === draft.id && z.zone_key === 'melbourne-metro').base_price === 329
    && db.st.factors.find((f) => f.rate_version_id === draft.id && f.category_key === 'benches').factor === 0.75
    && db.st.factors.find((f) => f.rate_version_id === draft.id && f.category_key === 'treadmills').factor === '1.00');
  check('…label v2, created_by GS, in one transaction', draft.label === 'v2' && draft.created_by === 'GS' && db.st.tx.join() === 'BEGIN,COMMIT');
  const tiers = await call('POST', GS, { body: { action: 'draft', tiers: { 2: 0.5, 3: 0.25, 4: 0.25, max_items: 4 } } });
  check('tier changes are allowed in a draft', tiers.res.statusCode === 201);
}
for (const [label, body] of [
  ['unknown zone', { zones: [{ key: 'mars', mode: 'fixed', base_price: 1 }] }],
  ['fixed zone without a price', { zones: [{ key: 'melbourne-metro', mode: 'fixed', base_price: null }] }],
  ['bad mode', { zones: [{ key: 'melbourne-metro', mode: 'free', base_price: 0 }] }],
  ['negative price', { zones: [{ key: 'melbourne-metro', mode: 'fixed', base_price: -5 }] }],
  ['factor 0', { factors: [{ key: 'benches', factor: 0 }] }],
  ['factor 9', { factors: [{ key: 'benches', factor: 9 }] }],
  ['unknown category', { factors: [{ key: 'spaceship', factor: 1 }] }],
  ['tier share above 1', { tiers: { 2: 1.5, 3: 0.3, 4: 0.3, max_items: 4 } }],
  ['max_items 0', { tiers: { 2: 0.6, 3: 0.3, 4: 0.3, max_items: 0 } }],
  ['no edits at all', {}],
]) {
  const db = makeDb();
  const { res } = await call('POST', GS, { db, body: { action: 'draft', ...body } });
  check(`draft refused: ${label} → 400, nothing written`, res.statusCode === 400 && !db.st.versions.some((v) => v.status === 'draft') && db.st.tx.at(-1) !== 'COMMIT', `${res.statusCode} ${JSON.stringify(res.body)}`);
}
check('validateDraftEdits is exported and pure', typeof validateDraftEdits === 'function');
{
  const db = makeDb({ liveId: 7 });
  const { res } = await call('POST', GS, { db, body: { action: 'draft', zones: [{ key: 'melbourne-metro', base_price: 329 }] } });
  check('review I1: live version changed between read and save → 409, rolled back, nothing copied', res.statusCode === 409 && db.st.tx.at(-1) === 'ROLLBACK' && !db.st.versions.some((v) => v.status === 'draft'));
  const dec = await call('POST', GS, { body: { action: 'draft', zones: [{ key: 'melbourne-metro', base_price: 329.5 }] } });
  check('prices are whole dollars ($329.50 refused)', dec.res.statusCode === 400);
  const f3 = await call('POST', GS, { body: { action: 'draft', factors: [{ key: 'benches', factor: 0.755 }] } });
  check('factors have at most 2 decimals (0.755 refused)', f3.res.statusCode === 400);
}

console.log('\napprove / discard');
{
  const db = makeDb();
  await call('POST', GS, { db, body: { action: 'draft', zones: [{ key: 'melbourne-metro', mode: 'fixed', base_price: 329 }] } });
  const draft = db.st.versions.find((v) => v.status === 'draft');
  const { res } = await call('POST', GS, { db, body: { action: 'approve', id: draft.id } });
  check('approve: draft → active, old active → retired, approved_by GS, one transaction', res.statusCode === 200 && draft.status === 'active' && draft.approved_by === 'GS'
    && db.st.versions.find((v) => v.label === 'v1').status === 'retired' && db.st.tx.slice(-2).join() === 'BEGIN,COMMIT', JSON.stringify(db.st.versions));
  const again = await call('POST', GS, { db, body: { action: 'approve', id: draft.id } });
  check('approving a non-draft → 409, rolled back', again.res.statusCode === 409 && db.st.tx.at(-1) === 'ROLLBACK');
  const v1 = await call('POST', GS, { db, body: { action: 'approve', id: 1 } });
  check('re-activating a retired version is refused (409) — make a new draft instead', v1.res.statusCode === 409);
  const db2 = makeDb();
  await call('POST', GS, { db: db2, body: { action: 'draft', zones: [{ key: 'melbourne-metro', mode: 'fixed', base_price: 329 }] } });
  const stale = db2.st.versions.find((v) => v.status === 'draft');
  stale.created_at = '2026-12-10T00:00:00Z';
  db2.st.versions.find((v) => v.label === 'v1').approved_at = '2026-12-11T00:00:00Z';
  const old = await call('POST', GS, { db: db2, body: { action: 'approve', id: stale.id } });
  check('review I2: a draft made before the live version was approved → 409, live unchanged', old.res.statusCode === 409 && db2.st.versions.find((v) => v.label === 'v1').status === 'active' && stale.status === 'draft');
  const missing = await call('POST', GS, { db, body: { action: 'approve', id: 999 } });
  check('approving an unknown id → 404', missing.res.statusCode === 404);
}
{
  const db = makeDb();
  await call('POST', GS, { db, body: { action: 'draft', zones: [{ key: 'melbourne-metro', mode: 'fixed', base_price: 329 }] } });
  const draft = db.st.versions.find((v) => v.status === 'draft');
  const { res } = await call('POST', GS, { db, body: { action: 'discard', id: draft.id } });
  check('discard removes a draft (and only a draft)', res.statusCode === 200 && !db.st.versions.some((v) => v.id === draft.id));
  const active = await call('POST', GS, { db, body: { action: 'discard', id: 1 } });
  check('discarding the active version → 409', active.res.statusCode === 409 && db.st.versions.find((v) => v.id === 1).status === 'active');
}
check('unknown action → 400', (await call('POST', GS, { body: { action: 'publish' } })).res.statusCode === 400);
check('non-superadmin cannot approve', (await call('POST', ['LG', ['logistics']], { body: { action: 'approve', id: 1 } })).res.statusCode === 403);
{
  const m = await call('GET', GS, { db: makeDb({ missing: true }) });
  check('before 0021 → 409', m.res.statusCode === 409 && /0021/.test(m.res.body.error));
}

console.log('\nwiring');
{
  const src = readFileSync(new URL('../lib/deliveryRates.js', import.meta.url), 'utf8');
  const sqlTargets = [...src.matchAll(/(?:INSERT INTO|UPDATE|DELETE FROM)\s+(\w+)/g)].map((m) => m[1]);
  check('rates admin writes only delivery_rate_version / delivery_zone_rate / delivery_category_factor', sqlTargets.length > 0 && sqlTargets.every((t) => ['delivery_rate_version', 'delivery_zone_rate', 'delivery_category_factor'].includes(t)), sqlTargets.join(','));
  const h = readFileSync(new URL('../lib/handlers/deliveryQuote.js', import.meta.url), 'utf8');
  check("'rates' is superadmin-only in the handler", /requireRoles\(req, \['superadmin'\]\)/.test(h));
  const sched = readFileSync(new URL('../src/pages/delivery_operations/schedule.js', import.meta.url), 'utf8');
  check('review I3: the Schedule install-cost label stops row navigation (clicking it never opens the workorder)', /<label[^>]*\{\.\.\.stopRowNav\}>\s*Install cost \(ours\)/.test(sched));
  for (const f of ['to-be-booked.js', 'schedule.js']) {
    const page = readFileSync(new URL(`../src/pages/delivery_operations/${f}`, import.meta.url), 'utf8');
    check(`${f}: labelled "Install cost (ours)" bound to installation_cost for Standard + Installation (D9)`,
      /Standard \+ Installation'[\s\S]{0,400}Install cost \(ours\)[\s\S]{0,400}installation_cost/.test(page));
  }
}

console.log(`\ndelivery-rates-admin smoke: ${passed} checks passed`);
