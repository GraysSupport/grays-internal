// lib/warranty/files.js — W2 (owner, 23 Dec 2026): photos, videos and documents on a warranty ticket. Spec §5.
//
// As dispatch evidence (lib/dispatchEvidence.js, whose helpers are shared): the server makes a one-off SharePoint
// upload link, the browser sends the file straight there in chunks, then `complete` re-reads it from Microsoft, checks
// it is in THIS ticket's folder, an allowed type and within the limit, and records it. File contents never pass
// through the portal, and nothing uploaded is ever served from it.
//
// Folder: <MS_EVIDENCE_FOLDER>/Warranty tickets/WT-0001 - <invoice>, remembered by id (warranty_ticket_folders).
import { randomBytes } from 'node:crypto';
import { ALLOWED_EXTENSIONS, CHUNK_BYTES, HttpError, MAX_FILE_BYTES, cleanName, evidenceFileName, iso, isAllowedFileName, viewLinkFor } from '../dispatchEvidence.js';
import { GraphError, createGraph, isGraphConfigured } from '../msgraph.js';
import { isSuperadmin } from '../rbac.js';
import { TicketRefused, ticketNumber } from './rules.js';
import { addEvents, inTransaction, toId, two } from './tickets.js';

export const WARRANTY_AREA = 'Warranty tickets';
export const DOCUMENT_EXTENSIONS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt'];
export const FILE_EXTENSIONS = [...ALLOWED_EXTENSIONS, ...DOCUMENT_EXTENSIONS];
const THUMBNAILS_MS = 8000; // the list is shown without pictures rather than late
const TIMEOUT_MS = 20000; // a slow Microsoft must not hang the ticket page
const NOT_READY = 'Files on tickets need database update 0031, which has not been applied yet';
const NOT_CONNECTED = 'SharePoint isn’t connected to the portal, so files can’t be added';

const bad = (m) => new TicketRefused(400, m);
const extension = (name) => (/\.([a-z0-9]+)$/i.exec(String(name ?? '')) || [])[1]?.toLowerCase() || '';
export const isDocument = (name) => DOCUMENT_EXTENSIONS.includes(extension(name));
export const isAllowedTicketFile = (name) => isAllowedFileName(name) || isDocument(name);
// Cutting a long name can split an emoji in half, which can't be sent to Microsoft.
const wellFormed = (s) => s.replace(/\p{Surrogate}/gu, '').trim();

export const ticketFolderName = ({ ticket_id, invoice }) => wellFormed(`${ticketNumber(ticket_id)} - ${cleanName(invoice) || 'No invoice'}`);
/** "2026-12-23 14-32-10 belt (a1b2c3).jpg": the mark makes each name unique, so a file found by name is the right one. */
export function storedFileName(original, now = new Date(), mark = randomBytes(3).toString('hex')) {
  return wellFormed(evidenceFileName(original, now).replace(/(\.[a-z0-9]+)$/i, ` (${mark})$1`));
}
/** What staff see: the name without the time and the mark. */
export const shownFileName = (name) => String(name).replace(/^\d{4}-\d\d-\d\d \d\d-\d\d-\d\d /, '').replace(/ \([0-9a-f]{6}\)(\.[a-z0-9]+)$/i, '$1');

/**
 * A database client that borrows a connection for each query and gives it straight back, so a slow SharePoint never
 * uses up the portal's few connections. A transaction keeps one connection from BEGIN to COMMIT / ROLLBACK.
 */
export function perQueryClient(getClient) {
  let held = null;
  const giveBack = () => { const c = held; held = null; c?.release(); };
  return {
    async query(text, params) {
      if (held) {
        try { return await held.query(text, params); } finally { if (/^(COMMIT|ROLLBACK)$/.test(String(text).trim())) giveBack(); }
      }
      const c = await getClient();
      if (String(text).trim() === 'BEGIN') { held = c; return c.query(text, params); }
      try { return await c.query(text, params); } finally { c.release(); }
    },
    release: giveBack,
  };
}

/** `promise`, or a timeout error once `ms` have passed. */
function within(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('SharePoint took too long')), ms); });
  promise.catch(() => {}); // if it fails after we stopped waiting
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

let shared = null;
export function fileStore({ graph, configured, env = process.env } = {}) {
  const on = configured ?? isGraphConfigured(env);
  if (!on) return null;
  if (graph) return graph;
  if (!shared) shared = createGraph({ env, timeoutMs: TIMEOUT_MS });
  return shared;
}
function connected(graph) { if (!graph) throw new TicketRefused(503, NOT_CONNECTED); return graph; }

/** Every failure as words staff can act on. */
async function explained(fn) {
  try { return await fn(); } catch (err) {
    if (err?.code === '42P01') throw new TicketRefused(409, NOT_READY);
    if (err instanceof HttpError) throw new TicketRefused(err.status, err.message);
    if (err instanceof GraphError || err?.name === 'TimeoutError' || (err instanceof TypeError && /fetch failed/i.test(err.message))) {
      console.error('warranty files, Microsoft:', err.status, err.code, err.message);
      throw new TicketRefused(502, err.kind === 'auth'
        ? 'The portal could not sign in to SharePoint. Its Microsoft password may have expired. The ticket itself is fine'
        : 'SharePoint isn’t answering. The ticket itself is fine, so try the file again in a few minutes');
    }
    throw err;
  }
}

async function ticketFor(client, ticketId) {
  const { rows } = await client.query(
    `/* w2:ticket */ SELECT t.ticket_id, COALESCE(w.invoice_id, t.invoice_ref) AS invoice
       FROM warranty_tickets t LEFT JOIN workorder w ON w.workorder_id = t.workorder_id WHERE t.ticket_id = $1`, [toId(ticketId)]);
  if (!rows.length) throw new TicketRefused(404, 'Ticket not found');
  return rows[0];
}
const folderOf = async (client, id) => (await client.query(`/* w2:folder */ SELECT drive_item_id, web_url FROM warranty_ticket_folders WHERE ticket_id = $1`, [id])).rows[0] || null;

/** The ticket's folder, made on its first upload. Two people at once end up with the same one. */
async function ensureFolder(client, graph, ticket, userId) {
  const have = await folderOf(client, ticket.ticket_id);
  if (have) return have;
  const area = await graph.ensureFolder((await graph.rootFolder()).id, WARRANTY_AREA);
  const name = ticketFolderName(ticket);
  const made = await graph.ensureFolder(area.id, name);
  await client.query(
    `/* w2:folder-add */ INSERT INTO warranty_ticket_folders (ticket_id, drive_item_id, name, web_url, created_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (ticket_id) DO NOTHING`,
    [ticket.ticket_id, made.id, made.name || name, made.webUrl, two(userId)]);
  return folderOf(client, ticket.ticket_id);
}

/** What the file area shows. Without a ticket id: only whether files can be added (the New ticket form). */
export async function listFiles(client, ticketId, { graph, roles }) {
  const out = { off_because: graph ? '' : NOT_CONNECTED, problem: '', can_delete: isSuperadmin(roles), folder_url: null, files: [] };
  const ready = await client.query(`/* w2:ready */ SELECT to_regclass('public.warranty_ticket_files') IS NOT NULL AS ready`);
  if (ready.rows?.[0]?.ready !== true) return { ...out, off_because: NOT_READY };
  if (ticketId == null || ticketId === '') return out;
  const ticket = await ticketFor(client, ticketId);
  const folder = await folderOf(client, ticket.ticket_id);
  const { rows } = await client.query(
    `/* w2:files */ SELECT f.id, f.drive_item_id, f.file_name, f.mime_type, f.size_bytes, f.uploaded_by, f.uploaded_at, u.name AS uploaded_by_name
       FROM warranty_ticket_files f LEFT JOIN users u ON u.id = f.uploaded_by WHERE f.ticket_id = $1 AND f.deleted_at IS NULL ORDER BY f.uploaded_at, f.id`, [ticket.ticket_id]);
  const thumbs = new Map();
  if (graph && folder && rows.length) {
    try {
      for (const c of await within(graph.childrenWithThumbnails(folder.drive_item_id), THUMBNAILS_MS)) thumbs.set(c.id, c.thumbnail);
    } catch (err) {
      console.error('warranty file thumbnails:', err?.message);
      out.problem = err?.status === 404
        ? 'This ticket’s folder is missing from SharePoint, so its files may not open. Check the SharePoint recycle bin'
        : 'SharePoint isn’t answering, so files may not open right now. The ticket itself is fine';
    }
  }
  return {
    ...out, folder_url: folder?.web_url || null,
    files: rows.map((f) => ({
      id: f.id, file_name: f.file_name, mime_type: f.mime_type || null, size_bytes: f.size_bytes == null ? null : Number(f.size_bytes),
      document: isDocument(f.file_name), uploaded_by: f.uploaded_by, uploaded_by_name: f.uploaded_by_name || null, uploaded_at: iso(f.uploaded_at),
      thumbnail_url: thumbs.get(f.drive_item_id) || null,
    })),
  };
}

/** A one-off SharePoint link for one file. The name (and so the type) is fixed here, not by the browser. */
export const uploadSession = (client, ticketId, body, { graph, userId }) => explained(async () => {
  const name = typeof body?.file_name === 'string' ? body.file_name.trim() : '';
  if (!name || name.length > 200) throw bad('Give the file a name of up to 200 characters');
  if (!isAllowedTicketFile(name)) throw bad(`That type of file can’t be added. Allowed: ${FILE_EXTENSIONS.join(', ')}`);
  const size = Number(body.size);
  if (!Number.isInteger(size) || size <= 0) throw bad('The file is empty');
  if (size > MAX_FILE_BYTES) throw bad('Files can be up to 300 MB each');
  connected(graph);
  const ticket = await ticketFor(client, ticketId);
  const stored = storedFileName(name);
  let folder = await ensureFolder(client, graph, ticket, userId);
  let session;
  try {
    session = await graph.createUploadSession(folder.drive_item_id, stored);
  } catch (err) {
    if (!(err instanceof GraphError) || err.status !== 404) throw err;
    // Someone deleted the folder in SharePoint: forget that one (never a newer one) and make another, once.
    await client.query(`/* w2:folder-gone */ DELETE FROM warranty_ticket_folders WHERE ticket_id = $1 AND drive_item_id = $2`, [ticket.ticket_id, folder.drive_item_id]);
    folder = await ensureFolder(client, graph, ticket, userId);
    session = await graph.createUploadSession(folder.drive_item_id, stored);
  }
  return { upload_url: session.uploadUrl, expires_at: session.expiresAt, chunk_bytes: CHUNK_BYTES, file_name: stored };
});

/**
 * Record a finished upload: `drive_item_id`, or `file_name` + `size` when SharePoint's last reply was lost.
 * Safe to repeat. A file that fails a check is refused, never deleted: only a superadmin removes files.
 */
export const completeUpload = (client, ticketId, body, { graph, userId }) => explained(async () => {
  const itemId = typeof body?.drive_item_id === 'string' ? body.drive_item_id.trim() : '';
  const name = typeof body?.file_name === 'string' ? body.file_name.trim() : '';
  if ((!itemId && !name) || itemId.length > 200 || name.length > 250 || /[/\\]/.test(name)) throw bad('Say which file was uploaded');
  connected(graph);
  const { ticket_id: id } = await ticketFor(client, ticketId);
  const folder = await folderOf(client, id);
  if (!folder) throw bad('Nothing has been uploaded to this ticket yet');
  let item;
  try {
    item = itemId ? await graph.getItem(itemId) : await graph.getChild(folder.drive_item_id, name);
  } catch (err) {
    if (err instanceof GraphError && (err.status === 404 || err.status === 400)) throw bad('That file did not reach SharePoint');
    throw err;
  }
  if (!item?.file || item.parentReference?.id !== folder.drive_item_id) throw bad('That file is not in this ticket’s folder');
  // Office files can change size in SharePoint (it writes its own details into them); their name is unique anyway.
  if (!itemId && !isDocument(item.name) && Number(item.size) !== Number(body.size)) throw bad('That file did not reach SharePoint');
  const size = Number(item.size);
  if (!isAllowedTicketFile(item.name) || !(size > 0 && size <= MAX_FILE_BYTES)) throw bad('That file can’t be added: it is not an allowed type, or it is empty or over 300 MB');
  const shown = shownFileName(item.name);
  await inTransaction(client, async () => {
    const ins = await client.query(
      `/* w2:file-add */ INSERT INTO warranty_ticket_files (ticket_id, drive_item_id, file_name, mime_type, size_bytes, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (drive_item_id) DO NOTHING RETURNING id`,
      [id, item.id, shown, item.file.mimeType || null, size, two(userId)]);
    if (!ins.rows.length) {
      // Already recorded (a repeat), or put back from the recycle bin after a superadmin deleted it.
      const was = (await client.query(`/* w2:file-known */ SELECT deleted_at FROM warranty_ticket_files WHERE drive_item_id = $1`, [item.id])).rows[0];
      if (was?.deleted_at) throw bad('That file was deleted from this ticket');
      return;
    }
    await client.query(`/* w1:touch */ UPDATE warranty_tickets SET updated_at = now() WHERE ticket_id = $1`, [id]);
    await addEvents(client, id, userId, [{ kind: 'file', new_value: shown }]);
  });
  return { recorded: true, file_name: shown };
});

async function recordedFile(client, ticketId, fileId) {
  const { rows } = await client.query(
    `/* w2:file */ SELECT id, ticket_id, drive_item_id, file_name FROM warranty_ticket_files WHERE id = $1 AND ticket_id = $2 AND deleted_at IS NULL`, [toId(fileId), toId(ticketId)]);
  if (!rows.length) throw new TicketRefused(404, 'That file is not on this ticket, or was deleted');
  return rows[0];
}

/** A short-lived Microsoft link: { kind: 'image' | 'video' | 'document', url, file_name }. */
export const fileLink = (client, ticketId, fileId, { graph }) => explained(async () => {
  connected(graph);
  const f = await recordedFile(client, ticketId, fileId);
  if (!isDocument(f.file_name)) return viewLinkFor(graph, f);
  let url;
  try { url = (await graph.viewLinks(f.drive_item_id)).downloadUrl; } catch (err) {
    if (!(err instanceof GraphError) || err.status !== 404) throw err;
  }
  if (!url) throw new TicketRefused(404, 'That file is no longer in SharePoint');
  return { kind: 'document', url, file_name: f.file_name };
});

/** Superadmin only (checked again here). SharePoint first: if that fails nothing changes, and a repeat finishes the job. */
export const deleteFile = (client, ticketId, fileId, { graph, userId, roles }) => explained(async () => {
  if (!isSuperadmin(roles)) throw new TicketRefused(403, 'Only a superadmin can delete a file');
  connected(graph);
  const f = await recordedFile(client, ticketId, fileId);
  await graph.deleteItem(f.drive_item_id); // to the SharePoint recycle bin
  await inTransaction(client, async () => {
    const done = await client.query(`/* w2:file-delete */ UPDATE warranty_ticket_files SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id`, [f.id, two(userId)]);
    if (!done.rows.length) return; // someone else deleted it at the same moment
    await client.query(`/* w1:touch */ UPDATE warranty_tickets SET updated_at = now() WHERE ticket_id = $1`, [f.ticket_id]);
    await addEvents(client, f.ticket_id, userId, [{ kind: 'file', old_value: f.file_name }]);
  });
  return { deleted: true };
});
