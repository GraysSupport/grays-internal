// src/utils/warranty.js — W1: the warranty screens' words, colours and requests. The server decides the rules
// (lib/warranty/rules.js).
import { identityHeaders } from './workshopAccess.js';

export const STATUSES = ['New', 'In progress', 'Waiting on customer', 'Waiting on parts', 'Resolved'];
export const PRIORITIES = ['Urgent', 'High', 'Normal'];
export const COVERAGE = ['Not decided', 'Covered', 'Not covered', 'Goodwill'];
export const VIEWS = [
  { key: 'mine', label: 'My tickets', count: 'mine' },
  { key: 'unassigned', label: 'Unassigned', count: 'unassigned' },
  { key: 'urgent', label: 'Urgent', count: 'urgent' },
  { key: 'open', label: 'All open', count: 'open' },
  { key: 'resolved', label: 'Resolved' },
];

const PRIORITY_CLS = { Urgent: 'bg-red-100 text-red-800', High: 'bg-amber-100 text-amber-800', Normal: 'bg-gray-100 text-gray-700' };
const STATUS_CLS = {
  New: 'bg-purple-100 text-purple-800', 'In progress': 'bg-indigo-100 text-indigo-800', 'Waiting on customer': 'bg-amber-100 text-amber-800',
  'Waiting on parts': 'bg-amber-100 text-amber-800', Resolved: 'bg-green-100 text-green-800',
};
const CHIP = 'inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium';
export const priorityChip = (p) => `${CHIP} ${PRIORITY_CLS[p] || PRIORITY_CLS.Normal}`;
export const statusChip = (s) => `${CHIP} ${STATUS_CLS[s] || PRIORITY_CLS.Normal}`;
export const PRIMARY = 'rounded bg-[#B50B1D] px-4 py-2 font-medium text-white hover:bg-[#930917] disabled:cursor-not-allowed disabled:opacity-50';
export const SECONDARY = 'rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 hover:bg-gray-50 disabled:opacity-50';
export const INPUT = 'w-full rounded border bg-white p-2 font-normal';

// W2: what can be attached. lib/warranty/files.js decides; the smoke pins the two lists equal.
export const FILE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'mp4', 'mov', 'm4v', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt'];
export const FILE_ACCEPT = `image/*,video/*,${FILE_EXTENSIONS.map((e) => `.${e}`).join(',')}`;
/** Why this file can't be added, or ''. */
export function fileProblem(file) {
  const ext = (/\.([a-z0-9]+)$/i.exec(file.name.trim()) || [])[1]?.toLowerCase();
  if (!FILE_EXTENSIONS.includes(ext)) return 'This type of file can’t be added. Use a photo, video, PDF, Word, Excel, CSV or text file';
  if (file.name.trim().length > 200) return 'The file name is too long. Shorten it, then add the file again';
  if (!file.size) return 'This file is empty';
  if (file.size > 300 * 1024 * 1024) return 'This file is over 300 MB';
  return '';
}

/** One request to the warranty API. Throws an Error with the server's own words (`missing` / `status` attached). */
export async function warrantyApi(resource, { method = 'GET', params = {}, body } = {}) {
  const qs = new URLSearchParams({ resource, ...Object.fromEntries(Object.entries(params).filter(([, v]) => v != null && v !== '')) });
  const r = await fetch(`/api/warranty?${qs}`, {
    method, headers: identityHeaders(body ? { 'Content-Type': 'application/json' } : {}), ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d?.error || 'Something went wrong. Try again'), { status: r.status, missing: d?.missing, ticket: d?.ticket, clash: d?.clash });
  return d;
}

export function shortDate(v) {
  if (!v) return '—';
  const s = String(v);
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00` : s);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}
export const dateTime = (v) => (v ? new Date(v).toLocaleString('en-AU', { timeZone: 'Australia/Melbourne', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

/** "Delivered 4 Jan 2027", every date for a split delivery, or that it hasn't been delivered. */
export function deliveredText(deliveries) {
  const done = (deliveries || []).filter((d) => d.status === 'Delivery Completed');
  if (!done.length) return 'Not delivered yet';
  return `Delivered ${done.map((d) => (d.delivery_date ? shortDate(d.delivery_date) : 'date not recorded')).join(' and ')}`;
}

const KIND = { note: 'Note', call: 'Call', email: 'Email' };
/** One history entry → { title, body }. `who(id)` gives a person's name. */
export function eventText(e, who = (id) => id) {
  const from = e.old_value || 'blank';
  const to = e.new_value || 'blank';
  switch (e.kind) {
    case 'created': return { title: 'Ticket created' };
    case 'assigned': return { title: e.new_value ? `Assigned to ${who(e.new_value)}` : 'Unassigned' };
    case 'status': return e.old_value === 'Resolved' ? { title: 'Reopened', body: e.body } : { title: `Status: ${from} → ${to}` };
    case 'priority': return { title: `Importance: ${from} → ${to}` };
    case 'coverage': return { title: `Warranty decision: ${to}`, body: e.body };
    case 'resolution': return { title: 'Outcome', body: e.body || 'Cleared' };
    case 'file': return { title: e.new_value ? `File added: ${e.new_value}` : `File deleted: ${e.old_value}` };
    case 'item': return { title: e.body, body: `${from} → ${to}` };
    case 'details': return { title: e.body, body: e.body === 'Description changed' ? `Was: ${from}` : `${from} → ${to}` };
    default: return { title: KIND[e.kind] || e.kind, body: e.body };
  }
}
