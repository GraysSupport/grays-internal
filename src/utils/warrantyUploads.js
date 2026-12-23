// src/utils/warrantyUploads.js — W2: files on their way to a warranty ticket.
//
// Kept outside React so an upload carries on while the user moves around the portal (including from the New ticket
// form to the ticket it just made). One file at a time, straight from this browser to SharePoint, using dispatch
// evidence's resumable upload. Closing or reloading the tab is warned about while anything is still going.
//
// Never lose a file that reached SharePoint: just before its last piece goes it is noted in this browser for this
// user, and crossed off when the portal has recorded it. Anything left over is recorded the next time this user opens
// a ticket. The list has its own key: dispatch evidence must never see (and drop) one of these.
import toast from 'react-hot-toast';
import { getStoredUser } from './auth';
import { PENDING_DAYS, uploadInChunks } from './dispatchEvidence';
import { keepSessionAlive } from './session';
import { fileProblem, warrantyApi } from './warranty';

const ACTIVE = ['queued', 'uploading', 'recording'];
let jobs = []; // replaced, never edited, so React sees each change
let nextKey = 1;
let queue = Promise.resolve();
const watchers = new Set();
const recorded = new Set();

export const uploads = () => jobs;
export function watchUploads(fn) { watchers.add(fn); return () => watchers.delete(fn); }
/** While a ticket's page is open: `fn()` after each of its files is recorded. */
export function onRecorded(ticketId, fn) { const r = { ticketId, fn }; recorded.add(r); return () => recorded.delete(r); }
const openPages = (ticketId) => [...recorded].filter((r) => r.ticketId === ticketId);
const tell = (ticketId) => openPages(ticketId).forEach((r) => r.fn());

const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
function publish(next) {
  jobs = next;
  // A failed file that can be retried exists only in this tab, so leaving would lose it too.
  if (jobs.some((j) => ACTIVE.includes(j.status) || (j.status === 'error' && j.canRetry))) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
  watchers.forEach((fn) => fn());
}
const find = (key) => jobs.find((j) => j.key === key);
const patch = (key, p) => publish(jobs.map((j) => (j.key === key ? { ...j, ...p } : j)));
const drop = (key) => publish(jobs.filter((j) => j.key !== key));
export const currentUser = () => String(getStoredUser()?.id || '').toUpperCase();

// ---- uploaded, not yet recorded ----
const PENDING = 'grays.warrantyFiles.pending';
function readPending() {
  try { const v = JSON.parse(localStorage.getItem(PENDING) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
function writePending(list) { try { localStorage.setItem(PENDING, JSON.stringify(list)); } catch { /* storage full or blocked */ } }
const forget = (fileName) => writePending(readPending().filter((p) => p.file_name !== fileName));
function remember(job) {
  const { file_name } = job.session;
  writePending([...readPending().filter((p) => p.file_name !== file_name), { user_id: job.userId, ticket_id: job.ticketId, file_name, size: job.file.size, saved_at: Date.now() }]);
}

let finishing = null;
/** Record this user's leftovers from an earlier visit. */
export function finishLeftovers() {
  finishing = finishing || (async () => {
    const me = currentUser();
    const cutoff = Date.now() - PENDING_DAYS * 24 * 60 * 60 * 1000;
    writePending(readPending().filter((p) => p.saved_at >= cutoff));
    for (const p of readPending().filter((x) => me && x.user_id === me)) {
      if (jobs.some((j) => j.session?.file_name === p.file_name)) continue; // still being handled here
      if (currentUser() !== me) return;
      try {
        await warrantyApi('complete', { method: 'POST', params: { id: p.ticket_id }, body: { file_name: p.file_name, size: p.size } });
        forget(p.file_name);
        tell(p.ticket_id);
      } catch (e) {
        // It never arrived, or was deleted. Not decided in the first hour: another tab may still be sending the last piece.
        if ((e.status === 400 || e.status === 404) && Date.now() - p.saved_at > 60 * 60 * 1000) forget(p.file_name);
      }
    }
  })().finally(() => { finishing = null; });
  return finishing;
}

// ---- uploading ----
function stillMe(job) {
  if (currentUser() !== job.userId) throw new Error('You were signed out. Sign in again, then retry');
}

async function send(key) {
  const job = () => find(key);
  const ask = (resource, body) => { stillMe(job()); return warrantyApi(resource, { method: 'POST', params: { id: job().ticketId }, body }); };
  const put = (resume) => uploadInChunks({
    file: job().file, uploadUrl: job().session.upload_url, chunkBytes: job().session.chunk_bytes, signal: job().abort.signal, resume, finalSent: job().finalSent,
    onProgress: (progress) => { if (job()) { if (currentUser() === job().userId) keepSessionAlive(); patch(key, { progress }); } },
    onFinalSent: () => { patch(key, { finalSent: true }); remember(job()); },
  });
  const linkWorks = () => Date.parse(job().session?.expires_at) > Date.now() + 60 * 1000;
  let item = null;
  try {
    if (job().session && linkWorks()) {
      try { item = await put(true); } catch (e) { if (e.code !== 'expired') throw e; patch(key, { session: null }); }
    }
    // The last piece went but its link has run out: look for the file by name rather than send it twice.
    if (!item && !job().finalSent) {
      patch(key, { session: await ask('upload-session', { file_name: job().file.name, size: job().file.size }) });
      item = await put(false);
    }
  } catch (e) {
    // It probably arrived and only the reply was lost, or the last piece was refused: look by name. If it isn't there,
    // Retry starts afresh (see run), so a refused file is never stuck.
    if (e.code !== 'maybe-committed' && !(e.code === 'refused' && job()?.finalSent)) throw e;
  }
  return item?.id ? { drive_item_id: item.id } : { file_name: job().session.file_name, size: job().file.size };
}

async function run(key) {
  const job = () => find(key);
  if (job()?.status !== 'queued') return;
  patch(key, { status: 'uploading', error: '' });
  try {
    const ref = job().ref || await send(key);
    if (!job()) return;
    patch(key, { status: 'recording', progress: 1, ref });
    remember(job()); // again: another tab may have crossed it off before it had landed
    stillMe(job());
    await warrantyApi('complete', { method: 'POST', params: { id: job().ticketId }, body: ref });
    const { ticketId, session } = job();
    forget(session.file_name);
    drop(key);
    tell(ticketId);
  } catch (e) {
    const j = job();
    if (!j || e.code === 'aborted') return;
    const p = { status: 'error', canRetry: true, error: e.status || e.code || !(e instanceof TypeError) ? e.message : 'No connection. Check the signal, then retry' };
    if (j.ref && (e.status === 400 || e.status === 404)) {
      forget(j.session.file_name);
      if (e.status === 400 && !j.ref.drive_item_id) Object.assign(p, { ref: null, session: null, finalSent: false, progress: 0, error: 'This file didn’t reach SharePoint. Retry sends it again' });
      else p.canRetry = false;
    } else if (e.code === 'refused') p.session = null; // a fresh link next time
    patch(key, p);
    if (!openPages(j.ticketId).length) toast.error(`${j.file.name} wasn’t added to its warranty ticket. Open the ticket to retry`, { duration: 9000 });
  }
}
const enqueue = (key) => { queue = queue.then(() => run(key)); };

/** Add files to a ticket that exists. Files that can't be added are listed with the reason. */
export function addFiles(ticketId, files) {
  const added = files.map((file) => {
    const error = fileProblem(file);
    return { key: nextKey++, ticketId: Number(ticketId), userId: currentUser(), file, status: error ? 'error' : 'queued', error, canRetry: false, progress: 0, session: null, finalSent: false, ref: null, abort: new AbortController() };
  });
  if (!added.length) return;
  publish([...jobs, ...added]);
  added.filter((j) => j.status === 'queued').forEach((j) => enqueue(j.key));
}
export function retryUpload(key) {
  patch(key, { status: 'queued', error: '' });
  enqueue(key);
}
/** Can this be taken off the list? Not once it may be in SharePoint: it has to be recorded, not forgotten. */
export const canRemove = (j) => (j.status === 'error' ? !(j.canRetry && (j.ref || j.finalSent)) : !j.ref && !j.finalSent);
export function removeUpload(key) {
  const j = find(key);
  if (!j || !canRemove(j)) return;
  j.abort.abort();
  if (j.session && !j.finalSent) fetch(j.session.upload_url, { method: 'DELETE' }).catch(() => {}); // SharePoint drops the half file
  drop(key);
}
