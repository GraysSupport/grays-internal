// src/components/WarrantyFiles.js — W2 (owner, 23 Dec 2026): photos, videos and documents on a warranty ticket.
// Uploads run in utils/warrantyUploads.js. Photos and videos open in the evidence viewer; documents open in a new tab
// from a short-lived Microsoft link, never from the portal itself.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import toast from 'react-hot-toast';
import { FileText, Film, Image as ImageIcon, Paperclip, Trash2 } from 'lucide-react';
import EvidenceViewer from './EvidenceViewer';
import { formatBytes } from '../utils/dispatchEvidence';
import { FILE_ACCEPT, SECONDARY, dateTime, warrantyApi } from '../utils/warranty';
import { addFiles, canRemove, currentUser, finishLeftovers, onRecorded, removeUpload, retryUpload, uploads, watchUploads } from '../utils/warrantyUploads';

export function FileButton({ onPick, disabled = false }) {
  return (
    <label className={`${SECONDARY} inline-flex min-h-[44px] cursor-pointer items-center gap-2 focus-within:ring-2 focus-within:ring-offset-2`}>
      <Paperclip size={16} aria-hidden="true" /> Add files
      <input
        type="file" multiple accept={FILE_ACCEPT} className="sr-only" aria-label="Add photos, videos or documents" disabled={disabled}
        onChange={(e) => { const picked = Array.from(e.target.files || []); e.target.value = ''; if (picked.length) onPick(picked); }}
      />
    </label>
  );
}

function Upload({ j }) {
  const percent = Math.round(j.progress * 100);
  const state = { queued: 'Waiting', uploading: `${percent}%`, recording: 'Saving' }[j.status];
  return (
    <li className="space-y-1 py-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 break-words">{j.file.name} <span className="text-gray-600">({formatBytes(j.file.size)}){state ? ` · ${state}` : ''}</span></span>
        <span className="flex shrink-0 gap-2">
          {j.status === 'error' && j.canRetry && <button type="button" aria-label={`Retry ${j.file.name}`} className={SECONDARY} onClick={() => retryUpload(j.key)}>Retry</button>}
          {canRemove(j) && <button type="button" aria-label={`${j.status === 'error' ? 'Remove' : 'Cancel'} ${j.file.name}`} className={SECONDARY} onClick={() => removeUpload(j.key)}>{j.status === 'error' ? 'Remove' : 'Cancel'}</button>}
        </span>
      </div>
      {j.status === 'error' ? <p role="alert" className="text-red-700">{j.error}</p> : (
        <div role="progressbar" aria-label={`Uploading ${j.file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-2 overflow-hidden rounded bg-gray-200">
          <div className="h-full bg-gray-600" style={{ width: `${percent}%` }} />
        </div>
      )}
    </li>
  );
}

export default function WarrantyFiles({ ticketId, onChanged }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState(null); // the files as they were when opened, so a new upload never restarts a playing video
  const [deleting, setDeleting] = useState(null);
  const [said, setSaid] = useState(0); // files added while this page is open, for screen readers
  const latest = useRef(0);
  const thumbsRetried = useRef(false);
  const me = currentUser();
  const mine = useSyncExternalStore(watchUploads, uploads).filter((j) => j.ticketId === ticketId && j.userId === me);

  const load = useCallback(async () => {
    const n = ++latest.current;
    try {
      const d = await warrantyApi('files', { params: { id: ticketId } });
      if (n === latest.current) { setInfo(d); setError(''); }
    } catch (e) { if (n === latest.current) setError(e.message); }
  }, [ticketId]);

  useEffect(() => {
    const stop = onRecorded(ticketId, () => { setSaid((n) => n + 1); load(); onChanged?.(); });
    load();
    finishLeftovers();
    return stop;
  }, [ticketId, load, onChanged]);

  const link = useCallback((f) => warrantyApi('file-link', { params: { id: ticketId, file: f.id } }), [ticketId]);
  const openDocument = async (f) => {
    const tab = window.open('', '_blank'); // now, during the click, or the browser blocks it
    if (!tab) { toast.error('Your browser blocked the new tab. Allow pop-ups for the portal, then try again', { duration: 9000 }); return; }
    tab.opener = null;
    try {
      const { url } = await link(f);
      if (!/^https:\/\//i.test(url)) throw new Error('SharePoint gave no link for that file');
      tab.location.assign(url);
    } catch (e) { tab.close(); toast.error(e.message); }
  };
  const remove = async (f) => {
    if (!window.confirm(`Delete ${f.file_name}? It goes to the SharePoint recycle bin.`)) return;
    setDeleting(f.id);
    try {
      await warrantyApi('file', { method: 'DELETE', params: { id: ticketId, file: f.id } });
      toast.success('File deleted');
    } catch (e) { toast.error(e.message); }
    setDeleting(null);
    load();
    onChanged?.();
  };
  const thumbFailed = () => { if (!thumbsRetried.current) { thumbsRetried.current = true; load(); } }; // its link ran out: ask once for new ones

  const files = info?.files || [];
  const media = files.filter((f) => !f.document);
  const about = (f) => `${f.uploaded_by_name || f.uploaded_by || 'Unknown'}, ${dateTime(f.uploaded_at)}`;
  const bin = (f) => info.can_delete && (
    <button type="button" aria-label={`Delete ${f.file_name}`} disabled={deleting === f.id} onClick={() => remove(f)} className="shrink-0 rounded p-2 text-gray-600 hover:bg-gray-100 hover:text-red-700 disabled:opacity-50">
      <Trash2 size={16} aria-hidden="true" />
    </button>
  );
  return (
    <section aria-labelledby="t-files" className="space-y-3 rounded-xl border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="t-files" className="font-semibold">Photos, videos and documents</h2>
        {info && !info.off_because && <FileButton onPick={(picked) => addFiles(ticketId, picked)} />}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error} <button type="button" className="underline" onClick={load}>Try again</button></p>}
      {!info && !error && <p className="text-sm text-gray-600">Loading…</p>}
      {info?.off_because && <p className="text-sm text-gray-600">{info.off_because}.</p>}
      {info?.problem && <p className="text-sm text-amber-800">{info.problem}.</p>}
      {info && !info.off_because && !files.length && !mine.length && <p className="text-sm text-gray-600">Nothing added yet. Up to 300 MB each.</p>}

      <p role="status" className="sr-only">{said ? `${said} ${said === 1 ? 'file' : 'files'} added to this ticket` : ''}</p>
      {mine.length > 0 && <ul className="divide-y" aria-label="Uploading">{mine.map((j) => <Upload key={j.key} j={j} />)}</ul>}

      {media.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Photos and videos">
          {media.map((f, i) => {
            const Icon = /\.(mp4|mov|m4v)$/i.test(f.file_name) ? Film : ImageIcon;
            return (
              <li key={f.id} className="text-xs text-gray-600">
                <button type="button" aria-label={`View ${f.file_name}`} onClick={() => setViewing({ files: media, index: i })} className="block aspect-square w-full overflow-hidden rounded border bg-gray-50">
                  {f.thumbnail_url ? <img src={f.thumbnail_url} alt="" className="h-full w-full object-cover" loading="lazy" onError={thumbFailed} />
                    : <span className="flex h-full w-full items-center justify-center"><Icon size={28} aria-hidden="true" /></span>}
                </button>
                <div className="flex items-start justify-between gap-1"><span className="min-w-0 break-words pt-1">{f.file_name}<span className="block">{about(f)}</span></span>{bin(f)}</div>
              </li>
            );
          })}
        </ul>
      )}
      {files.length > media.length && (
        <ul className="divide-y text-sm" aria-label="Documents">
          {files.filter((f) => f.document).map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-2 py-2">
              <button type="button" onClick={() => openDocument(f)} className="flex min-w-0 items-start gap-2 text-left">
                <FileText size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
                <span className="min-w-0"><span className="block break-words underline">{f.file_name}</span><span className="block text-gray-600">{formatBytes(f.size_bytes)} · {about(f)}</span></span>
              </button>
              {bin(f)}
            </li>
          ))}
        </ul>
      )}
      {viewing && <EvidenceViewer files={viewing.files} index={viewing.index} fetchLink={link} onClose={() => setViewing(null)} />}
    </section>
  );
}
