// lib/handlers/deliveryQuote.js — P37b (owner-approved spec 10 Dec 2026 §6): the delivery quote
// calculator API. ONE path segment, sub-routes by ?resource= (two-segment paths 404 on Vercel):
//   GET        /api/delivery-quote?resource=categories      size categories + factors (active version)
//   GET        /api/delivery-quote?resource=zones[&q=]      zone list, or postcode / suburb search
//   GET|POST   /api/delivery-quote?resource=quote           price a delivery (body or query params)
//   GET|POST   /api/delivery-quote?resource=rates           P37c rates admin — SUPERADMIN ONLY: list versions;
//                                                           POST {action: draft|approve|discard}
// READ-ONLY: it never writes anything — not deliveries, not workorders, not rates (P37c adds rates
// admin). No AI call; the arithmetic is lib/deliveryPricing.js. Before migration 0021 every resource
// answers 409 "needs database update 0021" (42P01/42703-safe).
import { getClientWithTimezone } from '../db.js';
import { requireRoles } from '../rbac.js';
import { isWorkshopRestricted } from '../workshopAccess.js';
import { priceQuote, quoteText, pickZone } from '../deliveryPricing.js';
import { listVersions, createDraft, approveDraft, discardDraft, RatesError } from '../deliveryRates.js'; // P37c
import { categoryForQuote } from '../deliveryCategory.js'; // P42b

// Spec §6: superadmin, staff, sales, logistics — plus admin, the role office staff hold today.
export const QUOTE_ROLES = ['superadmin', 'admin', 'staff', 'sales', 'logistics'];
const MAX_LINES = 50;
const MAX_QTY = 200;

class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

const n = (v) => (v === null || v === undefined ? null : Number(v));

async function activeVersion(client) {
  const r = await client.query(`/* dq:version */ SELECT id, label, tiers FROM delivery_rate_version WHERE status = 'active' LIMIT 1`);
  const v = r.rows?.[0];
  if (!v) throw new Bad('There is no active delivery rate version yet — a superadmin needs to approve one.', 409);
  return { id: v.id, label: v.label, tiers: typeof v.tiers === 'string' ? JSON.parse(v.tiers) : v.tiers };
}

async function categories(client, versionId) {
  const r = await client.query(
    `/* dq:categories */ SELECT c.key, c.label, c.grp, c.sort, f.factor
       FROM delivery_size_category c
       JOIN delivery_category_factor f ON f.category_key = c.key AND f.rate_version_id = $1
      ORDER BY c.sort`, [versionId]);
  return r.rows.map((c) => ({ key: c.key, label: c.label, group: c.grp, factor: n(c.factor) }));
}

async function zones(client, versionId) {
  const r = await client.query(
    `/* dq:zones */ SELECT z.key, z.name, z.sort, r.mode, r.base_price, r.guide_figure, r.sample_jobs
       FROM delivery_zone z JOIN delivery_zone_rate r ON r.zone_key = z.key AND r.rate_version_id = $1
      WHERE z.active ORDER BY z.sort`, [versionId]);
  return r.rows.map((z) => ({ key: z.key, name: z.name, mode: z.mode, base_price: n(z.base_price), guide_figure: n(z.guide_figure), sample_jobs: n(z.sample_jobs) }));
}

async function search(client, versionId, q) {
  const s = String(q || '').trim();
  if (/^\d{4}$/.test(s)) return lookupPostcode(client, versionId, s, null);
  if (s.length < 3) return [];
  const r = await client.query(
    `/* dq:search */ SELECT p.postcode, p.state, p.zone_key, p.localities, z.name AS zone_name, r.mode
       FROM delivery_zone_postcode p
       JOIN delivery_zone z ON z.key = p.zone_key
       JOIN delivery_zone_rate r ON r.zone_key = p.zone_key AND r.rate_version_id = $2
      WHERE p.localities ILIKE $1 OR ($3::text IS NOT NULL AND p.postcode LIKE $3)
      -- Review I2 (owner request 11 Dec 2026): a suburb that STARTS with the text ranks first, so a
      -- common name never pushes the wanted state off the list.
      ORDER BY (', ' || p.localities) ILIKE $4 DESC, p.state, p.postcode LIMIT 40`,
      [`%${s.replace(/[%_\\]/g, '')}%`, versionId, /^\d+$/.test(s) ? `${s}%` : null, `%, ${s.replace(/[%_\\]/g, '')}%`]);
  return r.rows.map((m) => ({ postcode: m.postcode, state: m.state, zone_key: m.zone_key, zone_name: m.zone_name, mode: m.mode, localities: m.localities }));
}

async function lookupPostcode(client, versionId, postcode, state) {
  const r = await client.query(
    `/* dq:postcode */ SELECT p.postcode, p.state, p.zone_key, p.localities, z.name AS zone_name, r.mode, r.base_price, r.guide_figure
       FROM delivery_zone_postcode p
       JOIN delivery_zone z ON z.key = p.zone_key
       JOIN delivery_zone_rate r ON r.zone_key = p.zone_key AND r.rate_version_id = $3
      WHERE p.postcode = $1 AND ($2::text IS NULL OR p.state = $2)`, [postcode, state, versionId]);
  return r.rows.map((m) => ({ postcode: m.postcode, state: m.state, zone_key: m.zone_key, zone_name: m.zone_name, mode: m.mode,
    base_price: n(m.base_price), guide_figure: n(m.guide_figure), localities: m.localities }));
}

function readQuoteInput(req) {
  const src = req.method === 'POST' ? (req.body || {}) : (req.query || {});
  let items = src.items;
  if (typeof items === 'string') { try { items = JSON.parse(items); } catch { throw new Bad('items must be a JSON list'); } }
  const postcode = String(src.postcode ?? '').trim();
  if (!/^\d{4}$/.test(postcode)) throw new Bad('Enter a 4-digit postcode');
  const state = src.state ? String(src.state).trim().toUpperCase() : null;
  if (state && !/^[A-Z]{2,3}$/.test(state)) throw new Bad('State must be like VIC or NSW');
  if (!Array.isArray(items) || !items.length) throw new Bad('Add at least one item');
  if (items.length > MAX_LINES) throw new Bad(`At most ${MAX_LINES} item lines per quote`);
  const clean = items.map((it, i) => {
    const qty = it?.qty === undefined || it?.qty === null || it?.qty === '' ? 1 : Number(it.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) throw new Bad(`Line ${i + 1}: quantity must be a whole number from 1 to ${MAX_QTY}`);
    const sku = it?.sku ? String(it.sku).trim() : null;
    const category = it?.category ? String(it.category).trim() : null;
    if (!sku && !category) throw new Bad(`Line ${i + 1}: pick a product or a category`);
    return { sku, category, qty, label: it?.label ? String(it.label).slice(0, 120) : null };
  });
  const v = src.installation;
  const installation = v === true || v === 1 || v === '1' || v === 'true';
  return { postcode, state, items: clean, installation };
}

async function quote(client, req) {
  const input = readQuoteInput(req);
  const version = await activeVersion(client);
  const cats = await categories(client, version.id);
  const factorOf = new Map(cats.map((c) => [c.key, c]));
  const skus = [...new Set(input.items.filter((i) => i.sku).map((i) => i.sku))];
  const products = new Map();
  if (skus.length) {
    const r = await client.query(`/* dq:products */ SELECT sku, name, delivery_category FROM product WHERE sku = ANY($1)`, [skus]);
    for (const p of r.rows) products.set(p.sku, p);
    const missing = skus.filter((s) => !products.has(s));
    if (missing.length) throw new Bad(`Unknown product SKU: ${missing.join(', ')}`);
  }
  const items = input.items.map((it) => {
    if (it.sku) {
      const p = products.get(it.sku);
      // P42b: a product with no category yet is priced from its name (same rules as the seed load).
      const { key, guessed } = categoryForQuote(p);
      const c = key ? factorOf.get(key) : null;
      return { label: it.label || `${p.sku} — ${p.name ?? ''}`.trim(), sku: p.sku, category: c?.key ?? null, category_label: c?.label ?? null, factor: c ? c.factor : null, qty: it.qty, guessed: Boolean(c && guessed) };
    }
    const c = factorOf.get(it.category);
    if (!c) throw new Bad(`Unknown category: ${it.category}`);
    return { label: it.label || c.label, sku: null, category: c.key, category_label: c.label, factor: c.factor, qty: it.qty };
  });
  const matches = await lookupPostcode(client, version.id, input.postcode, input.state);
  const key = pickZone(matches);
  const m = key ? matches.find((x) => x.zone_key === key) : null;
  const zone = m ? { key: m.zone_key, name: m.zone_name, mode: m.mode, base_price: m.base_price, guide_figure: m.guide_figure } : null;
  const q = priceQuote({ zone, items, tiers: version.tiers, installation: input.installation });
  const label = new Map(cats.map((c) => [c.key, c.label]));
  q.lines = q.lines.map((l) => ({ ...l, category_label: l.category ? label.get(l.category) ?? null : null }));
  return {
    quote: q,
    zone: zone ? { key: zone.key, name: zone.name, mode: zone.mode } : null,
    postcode: input.postcode,
    state: m?.state ?? input.state,
    text: quoteText(q, { zoneName: zone?.name, postcode: input.postcode }),
    version: { id: version.id, label: version.label },
  };
}

async function rates(req, res, getClient) {
  // P37c: superadmin only, checked before any database work.
  const gate = requireRoles(req, ['superadmin']);
  if (!gate.ok) return res.status(gate.status).json({ error: gate.status === 403 ? 'Only a superadmin can change delivery rates' : gate.error });
  const method = String(req.method || '').toUpperCase();
  if (!['GET', 'POST'].includes(method)) { res.setHeader('Allow', ['GET', 'POST']); return res.status(405).json({ error: 'Method Not Allowed' }); }
  const action = method === 'POST' ? String(req.body?.action || '') : 'list';
  if (!['list', 'draft', 'approve', 'discard'].includes(action)) return res.status(400).json({ error: 'action must be draft, approve or discard' });
  const id = Number(req.body?.id);
  if ((action === 'approve' || action === 'discard') && !Number.isInteger(id)) return res.status(400).json({ error: 'Which version? (id)' });
  const client = await getClient();
  try {
    if (action === 'list') return res.status(200).json({ versions: await listVersions(client) });
    if (action === 'draft') return res.status(201).json(await createDraft(client, req.body, gate.auth.id));
    if (action === 'approve') return res.status(200).json(await approveDraft(client, id, gate.auth.id));
    return res.status(200).json(await discardDraft(client, id));
  } catch (e) {
    if (e instanceof RatesError) return res.status(e.status).json({ error: e.message });
    if (e?.code === '42P01' || e?.code === '42703') return res.status(409).json({ error: 'The delivery calculator needs database update 0021, which has not been applied yet' });
    if (e?.code === '23505') return res.status(409).json({ error: 'Someone saved a draft at the same moment — reload and try again' });
    console.error('delivery-quote rates error:', e);
    return res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
}

export async function handleDeliveryQuote(req, res, { getClient = getClientWithTimezone } = {}) {
  if (String(req.query?.resource || '') === 'rates') return rates(req, res, getClient);
  const gate = requireRoles(req, QUOTE_ROLES);
  if (!gate.ok) return res.status(gate.status).json({ error: gate.status === 403 ? 'The quote calculator is for office, sales and logistics logins' : gate.error });
  if (isWorkshopRestricted(gate.auth)) return res.status(403).json({ error: 'Workshop logins cannot use the quote calculator' });
  const resource = String(req.query?.resource || '');
  const method = String(req.method || '').toUpperCase();
  if (!['categories', 'zones', 'quote'].includes(resource)) return res.status(400).json({ error: 'Unknown resource (categories, zones, quote or rates)' });
  const allowed = resource === 'quote' ? ['GET', 'POST'] : ['GET'];
  if (!allowed.includes(method)) { res.setHeader('Allow', allowed); return res.status(405).json({ error: 'Method Not Allowed' }); }
  if (resource === 'quote') {
    try { readQuoteInput(req); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
  }
  const client = await getClient();
  try {
    if (resource === 'quote') return res.status(200).json(await quote(client, req));
    const version = await activeVersion(client);
    if (resource === 'categories') return res.status(200).json({ version: { id: version.id, label: version.label }, categories: await categories(client, version.id) });
    if (req.query?.q !== undefined) return res.status(200).json({ matches: await search(client, version.id, req.query.q) });
    return res.status(200).json({ version: { id: version.id, label: version.label }, zones: await zones(client, version.id) });
  } catch (e) {
    if (e instanceof Bad) return res.status(e.status).json({ error: e.message });
    if (e?.code === '42P01' || e?.code === '42703') return res.status(409).json({ error: 'The delivery calculator needs database update 0021, which has not been applied yet' });
    console.error('delivery-quote error:', e);
    return res.status(500).json({ error: 'Server error' });
  } finally {
    client.release();
  }
}
