import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import BackButton from '../components/backbutton';
import HomeButton from '../components/homebutton';
import { authHeaders, getRoles, hasAnyRole } from '../utils/auth';
import { endExpiredSession } from '../utils/session';
import { formatWhen } from '../utils/lotTracker';

// S1/S2 texting pilot (owner, 11 Dec 2026) — two-way texts through the office Android gateway
// phone. Superadmin only, and only to the numbers on the pilot list (the server enforces both;
// the checks here only decide what to show). Polls every 5 s while open.

const PRIMARY = 'rounded bg-[#B50B1D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#8f0917] disabled:opacity-50';
const SECONDARY = 'rounded border border-gray-400 bg-white px-3 py-2 text-sm hover:bg-gray-50 disabled:opacity-50';
const POLL_MS = 5000;

export const STATUS_LABELS = {
  queued: 'Queued',
  pending: 'Sent to the office phone',
  sent: 'Sent',
  delivered: 'Delivered',
  failed: 'Failed',
  received: 'Received',
};

/** "Office phone last seen 2 min ago" style label from an ISO time (null-safe). */
export function lastSeenLabel(at, now = Date.now()) {
  if (!at) return 'Office phone not heard from yet';
  const mins = Math.floor((now - new Date(at).getTime()) / 60000);
  if (Number.isNaN(mins)) return 'Office phone not heard from yet';
  if (mins < 1) return 'Office phone online (just now)';
  if (mins < 60) return `Office phone last seen ${mins} min ago`;
  return `Office phone last seen ${formatWhen(at)}`;
}

async function api(path, navigate, init = {}) {
  const res = await fetch(path, { ...init, headers: authHeaders(init.body ? { 'Content-Type': 'application/json' } : {}) });
  if (res.status === 401) { endExpiredSession(navigate); return null; }
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export default function TextingPage() {
  const navigate = useNavigate();
  const isSuperadmin = hasAnyRole(getRoles(), ['superadmin']);
  const [status, setStatus] = useState(null);
  const [disabled, setDisabled] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [selected, setSelected] = useState(null); // conversation id, or 'new'
  const [thread, setThread] = useState({ conversation: null, messages: [] });
  const [newTo, setNewTo] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const bottomRef = useRef(null);
  const selectedRef = useRef(null);
  useEffect(() => { selectedRef.current = selected; }, [selected]);

  const loadStatus = useCallback(async () => {
    const r = await api('/api/sms?resource=status', navigate);
    if (!r) return;
    if (r.status === 404 && r.data.code === 'SMS_PILOT_DISABLED') { setDisabled(true); return; }
    if (r.ok) setStatus(r.data);
  }, [navigate]);

  const loadConversations = useCallback(async () => {
    const r = await api('/api/sms?resource=conversations', navigate);
    if (r?.ok) setConversations(r.data.conversations || []);
  }, [navigate]);

  const loadThread = useCallback(async (id) => {
    if (!id || id === 'new') return;
    const r = await api(`/api/sms?resource=messages&conversation=${encodeURIComponent(id)}`, navigate);
    // Drop a late reply for a conversation that is no longer open (a poll racing a click).
    if (r?.ok && String(selectedRef.current) === String(id)) setThread({ conversation: r.data.conversation, messages: r.data.messages || [] });
  }, [navigate]);

  useEffect(() => {
    if (!isSuperadmin) return undefined;
    loadStatus();
    loadConversations();
    const t = setInterval(() => { loadConversations(); loadStatus(); }, POLL_MS);
    return () => clearInterval(t);
  }, [isSuperadmin, loadStatus, loadConversations]);

  useEffect(() => {
    if (!selected || selected === 'new') return undefined;
    loadThread(selected);
    const t = setInterval(() => loadThread(selected), POLL_MS);
    return () => clearInterval(t);
  }, [selected, loadThread]);

  const messageCount = thread.messages.length;
  useEffect(() => { bottomRef.current?.scrollIntoView?.({ block: 'end' }); }, [messageCount, selected]);

  const send = async (e) => {
    e.preventDefault();
    if (sending || !text.trim()) return;
    setSending(true);
    setError(null);
    const body = selected === 'new' ? { to: newTo, text } : { conversation_id: selected, text };
    const r = await api('/api/sms?resource=send', navigate, { method: 'POST', body: JSON.stringify(body) });
    setSending(false);
    if (!r) return;
    if (!r.ok) setError(r.data.error || 'The text was not sent');
    if (r.ok || r.data.message) setText('');
    if (r.data.conversation_id) {
      selectedRef.current = r.data.conversation_id;
      setSelected(r.data.conversation_id);
      setNewTo('');
      loadThread(r.data.conversation_id);
    }
    loadConversations();
  };

  const registerWebhooks = async () => {
    setNotice(null);
    setError(null);
    const r = await api('/api/sms?resource=register-webhooks', navigate, { method: 'POST' });
    if (!r) return;
    if (!r.ok) { setError(r.data.error || 'Could not connect the office phone'); return; }
    if (r.data.mock) { setNotice('Mock mode: the gateway username/password are not set, so nothing was registered.'); return; }
    setNotice(`Office phone connected. New: ${r.data.registered.length}, already set: ${r.data.kept.length}, moved from an old address: ${r.data.removed.length}.`);
  };

  const current = selected && selected !== 'new' ? thread.conversation : null;

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      <div className="min-h-screen bg-gray-100 p-6 max-sm:pt-16">
        <h1 className="mb-1 text-center text-xl font-bold">Texting (pilot)</h1>
        <p className="mb-4 text-center text-xs text-gray-700">Texts go through the office phone. Pilot: superadmins only, to the numbers on the pilot list.</p>
        {!isSuperadmin ? (
          <p className="rounded border bg-white p-4 text-center text-sm text-gray-700">Superadmin only.</p>
        ) : disabled ? (
          <p className="rounded border bg-white p-4 text-center text-sm text-gray-700">The texting pilot is turned off on this site.</p>
        ) : (
          <div className="mx-auto max-w-5xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3 text-sm">
              <span>
                {status?.mock ? 'Mock mode (no gateway login set) · ' : ''}
                {lastSeenLabel(status?.gateway?.last_seen_at)}
                {status && !status.signingKeySet ? ' · Signing key not set: incoming texts are refused' : ''}
                {status?.allowedNumbers ? ` · Pilot numbers: ${status.allowedNumbers.join(', ') || 'none'}` : ''}
              </span>
              <button type="button" className={SECONDARY} onClick={registerWebhooks}>Connect office phone</button>
            </div>
            {notice && <p role="status" className="rounded border border-green-300 bg-green-50 p-2 text-sm">{notice}</p>}
            {error && <p role="alert" className="rounded border border-red-300 bg-red-50 p-2 text-sm text-red-800">{error}</p>}

            <div className="grid min-h-[60vh] grid-cols-1 gap-3 md:grid-cols-3">
              <aside className="rounded-xl border bg-white p-2 md:col-span-1" aria-label="Conversations">
                <button type="button" className={`${PRIMARY} mb-2 w-full`} onClick={() => { selectedRef.current = 'new'; setSelected('new'); setThread({ conversation: null, messages: [] }); setError(null); }}>
                  New text
                </button>
                {conversations.length === 0 && <p className="p-2 text-sm text-gray-700">No conversations yet.</p>}
                <ul className="space-y-1">
                  {conversations.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => { selectedRef.current = c.id; setSelected(c.id); setThread({ conversation: null, messages: [] }); setError(null); }}
                        className={`w-full rounded p-2 text-left text-sm hover:bg-gray-50 ${selected === c.id ? 'bg-red-50 ring-1 ring-[#B50B1D]' : ''}`}
                      >
                        <span className="flex justify-between gap-2">
                          <span className="font-semibold">{c.display_name || c.phone}</span>
                          {c.unread_count > 0 && <span className="rounded-full bg-[#B50B1D] px-2 text-xs text-white">{c.unread_count}</span>}
                        </span>
                        <span className="block truncate text-xs text-gray-700">
                          {c.last_direction === 'out' ? 'You: ' : ''}{c.last_body || ''}
                        </span>
                        {c.opted_out_at && <span className="text-xs font-semibold text-red-800">Replied STOP</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </aside>

              <section className="flex flex-col rounded-xl border bg-white md:col-span-2" aria-label="Messages">
                {!selected ? (
                  <p className="m-auto p-6 text-sm text-gray-700">Pick a conversation or start a new text.</p>
                ) : (
                  <>
                    <header className="border-b p-3 text-sm font-semibold">
                      {selected === 'new' ? (
                        <label className="flex items-center gap-2">
                          To
                          <input
                            type="tel"
                            className="flex-1 rounded border p-2 font-normal"
                            placeholder="Mobile number on the pilot list"
                            value={newTo}
                            onChange={(e) => setNewTo(e.target.value)}
                          />
                        </label>
                      ) : (
                        <span>{current?.display_name || current?.phone || '…'}{current?.opted_out_at ? ' · Replied STOP: texts blocked' : ''}</span>
                      )}
                    </header>
                    <ol className="flex-1 space-y-2 overflow-y-auto p-3" aria-live="polite">
                      {thread.messages.map((m) => (
                        <li key={m.id} className={`flex ${m.direction === 'out' ? 'justify-end' : 'justify-start'}`}>
                          <div className={`max-w-[75%] rounded-2xl px-3 py-2 text-sm ${m.direction === 'out' ? 'bg-[#B50B1D] text-white' : 'bg-gray-100 text-gray-900'}`}>
                            <p className="whitespace-pre-wrap break-words">{m.body}</p>
                            <p className={`mt-1 text-[11px] ${m.direction === 'out' ? 'text-red-100' : 'text-gray-700'}`}>
                              {formatWhen(m.created_at)} · {STATUS_LABELS[m.status] || m.status}{m.error ? ` (${m.error})` : ''}
                            </p>
                          </div>
                        </li>
                      ))}
                      <li ref={bottomRef} aria-hidden="true" />
                    </ol>
                    <form onSubmit={send} className="flex gap-2 border-t p-3">
                      <label htmlFor="sms-text" className="sr-only">Message</label>
                      <textarea
                        id="sms-text"
                        rows={2}
                        maxLength={1000}
                        className="flex-1 rounded border p-2 text-sm"
                        placeholder="Type a text…"
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent?.isComposing) return;
                          e.preventDefault();
                          if (!sending) send(e);
                        }}
                      />
                      <button type="submit" className={PRIMARY} disabled={sending || !text.trim() || (selected === 'new' && !newTo.trim())}>
                        {sending ? 'Sending…' : 'Send'}
                      </button>
                    </form>
                  </>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
