// lib/deliveryRates.js — P37c (owner-approved spec 10 Dec 2026 §6 "Rates admin", §7): superadmin-only
// view and edit of the delivery rate versions.
//   - list: every version with its zone rates, size factors and tiers (sample sizes included).
//   - draft: a NEW draft version = a copy of the active one with the edits applied. Live prices do
//     not change.
//   - approve: draft becomes active; the previous active version is retired. One transaction.
//   - discard: remove a draft (never an active or retired version).
// Nothing auto-applies. Only the three rate tables are ever written.

const MODES = ['fixed', 'guide', 'quote'];

class RatesError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
export { RatesError };

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** Pure validation of a draft's edits against the active version. Returns merged edit lists. */
export function validateDraftEdits(body, active) {
  const zones = Array.isArray(body?.zones) ? body.zones : [];
  const factors = Array.isArray(body?.factors) ? body.factors : [];
  const tiers = body?.tiers ?? null;
  if (!zones.length && !factors.length && !tiers) throw new RatesError('Change at least one price, factor or tier');
  const zoneByKey = new Map(active.zones.map((z) => [z.key, z]));
  const outZones = zones.map((e) => {
    const cur = zoneByKey.get(e?.key);
    if (!cur) throw new RatesError(`Unknown zone: ${e?.key}`);
    const m = { key: cur.key, mode: e.mode ?? cur.mode,
      base_price: 'base_price' in e ? num(e.base_price) : cur.base_price,
      guide_figure: 'guide_figure' in e ? num(e.guide_figure) : cur.guide_figure };
    if (!MODES.includes(m.mode)) throw new RatesError(`${cur.name || cur.key}: mode must be fixed, guide or quote`);
    for (const f of ['base_price', 'guide_figure']) {
      if (m[f] !== null && (!Number.isInteger(m[f]) || m[f] < 0 || m[f] > 100000)) throw new RatesError(`${cur.name || cur.key}: ${f.replace('_', ' ')} must be a whole-dollar price from $0`);
    }
    if (m.mode !== 'quote' && m.base_price === null) throw new RatesError(`${cur.name || cur.key}: a ${m.mode} zone needs a base price`);
    return m;
  });
  const factorKeys = new Set(active.factors.map((f) => f.key));
  const outFactors = factors.map((e) => {
    if (!factorKeys.has(e?.key)) throw new RatesError(`Unknown size category: ${e?.key}`);
    const f = num(e.factor);
    if (!Number.isFinite(f) || f <= 0 || f > 5 || Math.round(f * 100) !== Math.round(f * 100 * 1e6) / 1e6) throw new RatesError(`${e.key}: factor must be above 0 and at most 5, with up to 2 decimals`);
    return { key: e.key, factor: f };
  });
  let outTiers = null;
  if (tiers) {
    const max = Number(tiers.max_items);
    if (!Number.isInteger(max) || max < 1 || max > 10) throw new RatesError('max_items must be a whole number from 1 to 10');
    outTiers = { max_items: max };
    for (let i = 2; i <= max; i += 1) {
      const s = Number(tiers[String(i)]);
      if (!Number.isFinite(s) || s < 0 || s > 1) throw new RatesError(`Tier share for item ${i} must be from 0 to 1`);
      outTiers[String(i)] = s;
    }
  }
  return { zones: outZones, factors: outFactors, tiers: outTiers };
}

export async function listVersions(client) {
  const vs = (await client.query(
    `/* dr:versions */ SELECT id, label, status, tiers, notes, jobs_used, fitted_from, fitted_to, created_by, created_at, approved_by, approved_at
       FROM delivery_rate_version ORDER BY id DESC`)).rows; // a handful of versions a year — no limit, so the active one is never cut off
  const ids = vs.map((v) => v.id);
  const zr = ids.length ? (await client.query(
    `/* dr:zone-rates */ SELECT r.rate_version_id, r.zone_key, z.name, z.sort, r.mode, r.base_price, r.guide_figure, r.carrier_cost_ref, r.sample_jobs
       FROM delivery_zone_rate r JOIN delivery_zone z ON z.key = r.zone_key
      WHERE r.rate_version_id = ANY($1) ORDER BY z.sort`, [ids])).rows : [];
  const cf = ids.length ? (await client.query(
    `/* dr:factors */ SELECT f.rate_version_id, f.category_key, c.label, c.sort, f.factor
       FROM delivery_category_factor f JOIN delivery_size_category c ON c.key = f.category_key
      WHERE f.rate_version_id = ANY($1) ORDER BY c.sort`, [ids])).rows : [];
  return vs.map((v) => ({
    ...v,
    tiers: typeof v.tiers === 'string' ? JSON.parse(v.tiers) : v.tiers,
    zones: zr.filter((z) => z.rate_version_id === v.id).map((z) => ({ key: z.zone_key, name: z.name, mode: z.mode,
      base_price: num(z.base_price), guide_figure: num(z.guide_figure), carrier_cost_ref: num(z.carrier_cost_ref), sample_jobs: num(z.sample_jobs) })),
    factors: cf.filter((f) => f.rate_version_id === v.id).map((f) => ({ key: f.category_key, label: f.label, factor: num(f.factor) })),
  }));
}

export async function createDraft(client, body, actorId) {
  const versions = await listVersions(client);
  const active = versions.find((v) => v.status === 'active');
  if (!active) throw new RatesError('There is no active rate version to copy', 409);
  const edits = validateDraftEdits(body, active);
  const nextNo = 1 + Math.max(0, ...versions.map((v) => Number(/^v(\d+)$/.exec(v.label)?.[1] || 0)));
  const label = `v${nextNo}`;
  const notes = body?.notes ? String(body.notes).slice(0, 500) : null;
  await client.query('BEGIN');
  try {
    // Review I1: the live version may have changed since we read it — never copy a retired one.
    const live = (await client.query(`/* dr:lock-active */ SELECT id, approved_at FROM delivery_rate_version WHERE status = 'active' FOR UPDATE`)).rows[0];
    if (!live || live.id !== active.id) throw new RatesError('The live rates changed while you were editing — reload and make your changes again', 409);
    const id = (await client.query(
      `/* dr:new-version */ INSERT INTO delivery_rate_version (label, notes, tiers, status, created_by, fitted_from, fitted_to, jobs_used)
       SELECT $1, $2, $3::jsonb, 'draft', $4, fitted_from, fitted_to, jobs_used FROM delivery_rate_version WHERE id = $5
       RETURNING id`, [label, notes, JSON.stringify(edits.tiers || active.tiers), actorId, active.id])).rows[0].id;
    await client.query(`/* dr:copy-zones */ INSERT INTO delivery_zone_rate (rate_version_id, zone_key, mode, base_price, guide_figure, carrier_cost_ref, sample_jobs)
       SELECT $1, zone_key, mode, base_price, guide_figure, carrier_cost_ref, sample_jobs FROM delivery_zone_rate WHERE rate_version_id = $2`, [id, active.id]);
    await client.query(`/* dr:copy-factors */ INSERT INTO delivery_category_factor (rate_version_id, category_key, factor)
       SELECT $1, category_key, factor FROM delivery_category_factor WHERE rate_version_id = $2`, [id, active.id]);
    for (const z of edits.zones) {
      await client.query(`/* dr:set-zone */ UPDATE delivery_zone_rate SET mode = $3, base_price = $4, guide_figure = $5 WHERE rate_version_id = $1 AND zone_key = $2`,
        [id, z.key, z.mode, z.base_price, z.guide_figure]);
    }
    for (const f of edits.factors) {
      await client.query(`/* dr:set-factor */ UPDATE delivery_category_factor SET factor = $3 WHERE rate_version_id = $1 AND category_key = $2`, [id, f.key, f.factor]);
    }
    await client.query('COMMIT');
    return { id, label, status: 'draft' };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  }
}

async function lockVersion(client, id) {
  const v = (await client.query(`/* dr:lock-version */ SELECT id, status, created_at FROM delivery_rate_version WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!v) throw new RatesError('No such rate version', 404);
  return v;
}

export async function approveDraft(client, id, actorId) {
  await client.query('BEGIN');
  try {
    const v = await lockVersion(client, id);
    if (v.status !== 'draft') throw new RatesError(`Only a draft can be approved (this version is ${v.status}) — save a new draft instead`, 409);
    const live = (await client.query(`/* dr:lock-active */ SELECT id, approved_at FROM delivery_rate_version WHERE status = 'active' FOR UPDATE`)).rows[0];
    // Review I2: a draft copied from an older live version would silently undo the newer changes.
    if (live?.approved_at && v.created_at && new Date(v.created_at) < new Date(live.approved_at)) {
      throw new RatesError('This draft was made before the current live rates were approved — discard it and save a new draft', 409);
    }
    await client.query(`/* dr:retire */ UPDATE delivery_rate_version SET status = 'retired' WHERE status = 'active'`);
    await client.query(`/* dr:activate */ UPDATE delivery_rate_version SET status = 'active', approved_by = $2, approved_at = now() WHERE id = $1`, [id, actorId]);
    await client.query('COMMIT');
    return { id, status: 'active' };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  }
}

export async function discardDraft(client, id) {
  await client.query('BEGIN');
  try {
    const v = await lockVersion(client, id);
    if (v.status !== 'draft') throw new RatesError(`Only a draft can be discarded (this version is ${v.status})`, 409);
    await client.query(`/* dr:discard */ DELETE FROM delivery_rate_version WHERE id = $1 AND status = 'draft'`, [id]);
    await client.query('COMMIT');
    return { id, discarded: true };
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  }
}
