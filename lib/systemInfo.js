// lib/systemInfo.js — P51 (owner approved 16 Dec 2026): "Database version NNNN · code expects NNNN" for the
// superadmin on Settings. On 15 Dec 2026 Production migrations were applied by hand and the only way to see
// where Production stood was to ask; this answers it on screen, and goes red when the live code expects a
// migration the database hasn't got (as with 0026 before #174).
//
// GET /api/system?resource=db-version (one segment). Superadmin only, re-checked here from the signed
// login (others 403). Read-only: one SELECT on schema_migrations. No migration.
import { requireRoles } from './rbac.js';
import { BUNDLED_MIGRATIONS } from './migrationVersions.js';

const numberOf = (v) => String(v || '').slice(0, 4);
const highest = (list) => (list.length ? numberOf([...list].sort().at(-1)) : null);

/**
 * applied = schema_migrations versions; bundled = what this build expects.
 *   behind     — the code's newest migration is newer than the database's (the red case).
 *   missing    — bundled migrations newer than the database's newest (what "behind" is waiting for).
 *   unrecorded — older bundled migrations with no ledger row (e.g. applied by hand before the ledger;
 *                Neon dev has four). Shown as a note, not as red: the database is not behind for them.
 *   extra      — in the database but not in this build (e.g. 0022, the unmerged texting pilot).
 * @returns {{ database: string|null, code_expects: string|null, behind: boolean, missing: string[], unrecorded: string[], extra: string[] }}
 */
export function dbVersionReport(applied = [], bundled = BUNDLED_MIGRATIONS) {
  const have = new Set(applied);
  const want = new Set(bundled);
  const database = highest([...have]);
  const codeExpects = highest(bundled);
  const notApplied = bundled.filter((v) => !have.has(v));
  const missing = notApplied.filter((v) => !database || numberOf(v) > database);
  const unrecorded = notApplied.filter((v) => database && numberOf(v) <= database);
  const extra = [...have].filter((v) => !want.has(v)).sort();
  return {
    database,
    code_expects: codeExpects,
    behind: missing.length > 0,
    missing,
    unrecorded,
    extra,
  };
}

export async function handleSystem(req, res, { getClient }) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', ['GET']);
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const gate = requireRoles(req, ['superadmin']);
  if (!gate.ok) return res.status(gate.status).json({ error: gate.error });
  if (String(req.query?.resource || '') !== 'db-version') return res.status(400).json({ error: 'Unknown resource' });

  const client = await getClient();
  try {
    let applied = [];
    try {
      const r = await client.query('SELECT version FROM schema_migrations');
      applied = (r.rows || []).map((row) => String(row.version));
    } catch (err) {
      if (err?.code !== '42P01') throw err; // no ledger table at all → nothing recorded
    }
    return res.status(200).json(dbVersionReport(applied));
  } finally {
    client.release();
  }
}
