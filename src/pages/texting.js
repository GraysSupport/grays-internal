import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import BackButton from '../components/backbutton';
import HomeButton from '../components/homebutton';
import { authHeaders, getRoles, hasAnyRole } from '../utils/auth';
import { endExpiredSession } from '../utils/session';
import { formatWhen } from '../utils/lotTracker';
import SmsHealthBanner from '../components/SmsHealthBanner'; // S6

// S1/S2 texting pilot (owner, 11 Dec 2026) — two-way texts through the office Android gateway
// phone. Superadmin only, and only to the numbers on the pilot list (the server enforces both;
// the checks here only decide what to show). Polls every 5 s while open.
// S3 (owner, interactive 21 Dec 2026): Open / Mine / Closed tabs, assign, close / reopen, link to a
// customer, and who-did-what lines in the thread. Hidden until the database has migration 0028
// (the server says inboxReady); before that the page is the pilot layout.

const PRIMARY = 'rounded bg-[#B50B1D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#8f0917] disabled:opacity-50';
const SECONDARY = 'rounded border border-gray-400 bg-white px-3 py-2 text-sm hover:bg-gray-50 disabled:opacity-50';
const POLL_MS = 5000;
const TAB_ON = 'rounded bg-[#B50B1D] px-2 py-1 text-xs font-semibold text-white';
const TAB_OFF = 'rounded border border-[#B50B1D] bg-white px-2 py-1 text-xs font-semibold text-[#B50B1D] hover:bg-red-50';
const VIEWS = [{ id: 'open', label: 'Open' }, { id: 'mine', label: 'Mine' }, { id: 'closed', label: 'Closed' }];

/** The grey who-did-what line in a thread (mirrors lib/smsInbox.js eventLine). */
export function activityLine(e) {
  const who = e?.by_name || 'Someone';
  switch (e?.kind) {
    case 'assigned': return `${who} assigned this to ${e.detail || 'someone'}`;
    case 'unassigned': return `${who} unassigned this`;
    case 'closed': return `${who} closed this`;
    case 'reopened': return e.by_name ? `${e.by_name} reopened this` : `Reopened: ${e.detail || 'new activity'}`;
    case 'customer_linked': return `${who} linked this to customer ${e.detail || ''}`.trim();
    case 'customer_unlinked': return `${who} unlinked customer ${e.detail || ''}`.trim();
    default: return String(e?.kind || '');
  }
}

/** Texts and activity lines in time order (a line sorts before a text at the same instant). */
export function mergeTimeline(messages = [], events = []) {
  const at = (x) => new Date(x.created_at).getTime() || 0;
  return [
    ...messages.map((item) => ({ type: 'message', item, t: at(item), o: 1 })),
    ...events.map((item) => ({ type: 'event', item, t: at(item), o: 0 })),
  ].sort((a, b) => a.t - b.t || a.o - b.o);
}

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
  const [view, setView] = useState('open');
  const [counts, setCounts] = useState(null);
  const [inboxReady, setInboxReady] = useState(false);
  const [staff, setStaff] = useState([]);
  const [linking, setLinking] = useState(false);
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerMatches, setCustomerMatches] = useState({ by: 'phone', matches: [] });
  const [acting, setActing] = useState(false);
  const [selected, setSelected] = useState(null); // conversation id, or 'new'
  const [thread, setThread] = useState({ conversation: null, messages: [], events: [] });
  const [newTo, setNewTo] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  // Owner, 21 Dec 2026: the thread scrolls inside its own pane (it used to grow the page and
  // scrollIntoView scrolled the whole window). Stick to the newest text unless the reader has
  // scrolled up to read older ones; opening a conversation or sending always jumps to the newest.
  const listRef = useRef(null);
  const stickRef = useRef(true);
  const shownRef = useRef(null);
  const selectedRef = useRef(null);
  useEffect(() => { selectedRef.current = selected; }, [selected]);
  const viewRef = useRef('open');
  useEffect(() => { viewRef.current = view; }, [view]);
  // Bumped by every inbox action: a poll that started before the action can't paint stale state after it.
  const genRef = useRef(0);
  const customerQueryRef = useRef('');
  useEffect(() => { customerQueryRef.current = customerQuery; }, [customerQuery]);

  const loadStatus = useCallback(async () => {
    const r = await api('/api/sms?resource=status', navigate);
    if (!r) return;
    if (r.status === 404 && r.data.code === 'SMS_PILOT_DISABLED') { setDisabled(true); return; }
    if (r.ok) setStatus(r.data);
  }, [navigate]);

  const loadConversations = useCallback(async () => {
    const v = viewRef.current;
    const gen = genRef.current;
    const r = await api(`/api/sms?resource=conversations&view=${encodeURIComponent(v)}`, navigate);
    // Drop a late reply for a tab that is no longer showing, or one overtaken by an action.
    if (!r?.ok || viewRef.current !== v || genRef.current !== gen) return;
    setConversations(r.data.conversations || []);
    setCounts(r.data.counts || null);
    setInboxReady(r.data.inboxReady === true);
  }, [navigate]);

  const loadThread = useCallback(async (id) => {
    if (!id || id === 'new') return;
    const gen = genRef.current;
    const r = await api(`/api/sms?resource=messages&conversation=${encodeURIComponent(id)}`, navigate);
    if (genRef.current !== gen) return;
    // Drop a late reply for a conversation that is no longer open (a poll racing a click).
    if (r?.ok && String(selectedRef.current) === String(id)) {
      setThread({ conversation: r.data.conversation, messages: r.data.messages || [], events: r.data.events || [] });
    }
  }, [navigate]);

  useEffect(() => {
    if (!isSuperadmin) return undefined;
    loadStatus();
    loadConversations();
    const t = setInterval(() => { loadConversations(); loadStatus(); }, POLL_MS);
    return () => clearInterval(t);
  }, [isSuperadmin, loadStatus, loadConversations]);

  // S3: who can be assigned — loaded once the database has the inbox (0028).
  useEffect(() => {
    if (!inboxReady) return;
    (async () => {
      const r = await api('/api/sms?resource=staff', navigate);
      if (r?.ok) setStaff(r.data.staff || []);
    })();
  }, [inboxReady, navigate]);

  useEffect(() => {
    if (!selected || selected === 'new') return undefined;
    loadThread(selected);
    const t = setInterval(() => loadThread(selected), POLL_MS);
    return () => clearInterval(t);
  }, [selected, loadThread]);

  const messageCount = thread.messages.length + (thread.events?.length || 0);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const switched = shownRef.current !== selected;
    shownRef.current = selected;
    if (switched || stickRef.current) {
      el.scrollTop = el.scrollHeight;
      stickRef.current = true;
    }
  }, [messageCount, selected]);
  const onThreadScroll = (e) => {
    const el = e.currentTarget;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const send = async (e) => {
    e.preventDefault();
    if (sending || !text.trim()) return;
    stickRef.current = true;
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

  const switchView = (v) => {
    if (v === view) return;
    viewRef.current = v;
    setView(v);
    loadConversations();
  };

  const pick = (id) => {
    selectedRef.current = id;
    setSelected(id);
    setThread({ conversation: null, messages: [], events: [] });
    setError(null);
    setLinking(false);
    setCustomerQuery('');
    setCustomerMatches({ by: 'phone', matches: [] });
  };

  /** POST an inbox action, then refresh the thread (for its activity line) and the list. */
  const act = async (resource, extra = {}) => {
    if (acting || !current) return false;
    setActing(true);
    setError(null);
    genRef.current += 1;
    const r = await api(`/api/sms?resource=${resource}`, navigate, { method: 'POST', body: JSON.stringify({ conversation_id: current.id, ...extra }) });
    genRef.current += 1;
    setActing(false);
    if (!r) return false;
    const stillHere = String(selectedRef.current) === String(current.id);
    if (!r.ok) { if (stillHere) setError(r.data.error || 'That did not work'); return false; }
    if (r.data.conversation && stillHere) {
      setThread((t) => ({ ...t, conversation: r.data.conversation }));
    }
    loadThread(current.id);
    loadConversations();
    return true;
  };

  const findCustomers = useCallback(async (id, q) => {
    const qs = q && q.trim() ? `&q=${encodeURIComponent(q.trim())}` : '';
    const r = await api(`/api/sms?resource=customer-search&conversation=${encodeURIComponent(id)}${qs}`, navigate);
    // Only the reply for the conversation AND the words still in the box (replies can arrive out of order).
    if (r?.ok && String(selectedRef.current) === String(id) && customerQueryRef.current === q) {
      setCustomerMatches({ by: r.data.by, matches: r.data.matches || [] });
    }
  }, [navigate]);

  useEffect(() => {
    if (!linking || !current?.id) return undefined;
    const t = setTimeout(() => findCustomers(current.id, customerQuery), customerQuery ? 250 : 0);
    return () => clearTimeout(t);
  }, [linking, customerQuery, current?.id, findCustomers]);

  const linkCustomer = async (customerId) => {
    if (await act('link-customer', { customer_id: customerId })) { setLinking(false); setCustomerQuery(''); }
  };

  return (
    <>
      <div className="fixed top-4 left-6 z-50 flex gap-2">
        <HomeButton />
        <BackButton />
      </div>
      <div className="min-h-screen bg-gray-100 p-6 max-sm:pt-16 md:flex md:h-dvh md:min-h-0 md:flex-col">
        <h1 className="mb-1 text-center text-xl font-bold">Texting (pilot)</h1>
        <p className="mb-4 text-center text-xs text-gray-700">Texts go through the office phone. Pilot: superadmins only, to the numbers on the pilot list.</p>
        {!isSuperadmin ? (
          <p className="rounded border bg-white p-4 text-center text-sm text-gray-700">Superadmin only.</p>
        ) : disabled ? (
          <p className="rounded border bg-white p-4 text-center text-sm text-gray-700">The texting pilot is turned off on this site.</p>
        ) : (
          <div className="mx-auto w-full max-w-5xl space-y-3 md:flex md:min-h-0 md:flex-1 md:flex-col md:gap-3 md:space-y-0">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3 text-sm">
              <span>
                {status?.mock ? 'Mock mode (no gateway login set) · ' : ''}
                {lastSeenLabel(status?.gateway?.last_seen_at)}
                {status && !status.signingKeySet ? ' · Signing key not set: incoming texts are refused' : ''}
                {status?.allowedNumbers ? ` · Pilot numbers: ${status.allowedNumbers.join(', ') || 'none'}` : ''}
              </span>
              <button type="button" className={SECONDARY} onClick={registerWebhooks}>Connect office phone</button>
            </div>
            <SmsHealthBanner place="texting" />
            {notice && <p role="status" className="rounded border border-green-300 bg-green-50 p-2 text-sm">{notice}</p>}
            {error && <p role="alert" className="rounded border border-red-300 bg-red-50 p-2 text-sm text-red-800">{error}</p>}

            <div className="grid grid-cols-1 gap-3 md:min-h-[22rem] md:flex-1 md:grid-cols-3 md:grid-rows-[minmax(0,1fr)]">
              <aside className="overflow-y-auto rounded-xl border bg-white p-2 max-md:max-h-[40vh] md:col-span-1" aria-label="Conversations">
                <button type="button" className={`${PRIMARY} mb-2 w-full`} onClick={() => pick('new')}>
                  New text
                </button>
                {inboxReady && (
                  <div className="mb-2 flex gap-1" aria-label="Which conversations">
                    {VIEWS.map((v) => (
                      <button key={v.id} type="button" aria-pressed={view === v.id} className={view === v.id ? TAB_ON : TAB_OFF} onClick={() => switchView(v.id)}>
                        {`${v.label}${counts && counts[v.id] != null ? ` (${counts[v.id]})` : ''}`}
                      </button>
                    ))}
                  </div>
                )}
                {conversations.length === 0 && <p className="p-2 text-sm text-gray-700">{inboxReady && view !== 'open' ? 'Nothing here.' : 'No conversations yet.'}</p>}
                <ul className="space-y-1">
                  {conversations.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => pick(c.id)}
                        className={`w-full rounded p-2 text-left text-sm hover:bg-gray-50 ${selected === c.id ? 'bg-red-50 ring-1 ring-[#B50B1D]' : ''}`}
                      >
                        <span className="flex justify-between gap-2">
                          <span className="font-semibold">{c.customer_name || c.display_name || c.phone}</span>
                          {c.unread_count > 0 && <span className="rounded-full bg-[#B50B1D] px-2 text-xs text-white">{c.unread_count}</span>}
                        </span>
                        <span className="block truncate text-xs text-gray-700">
                          {c.last_direction === 'out' ? 'You: ' : ''}{c.last_body || ''}
                        </span>
                        {(c.customer_name || c.assigned_name) && (
                          <span className="block text-xs text-gray-700">
                            {c.customer_name ? c.phone : ''}{c.customer_name && c.assigned_name ? ' · ' : ''}{c.assigned_name ? `Assigned: ${c.assigned_name}` : ''}
                          </span>
                        )}
                        {c.opted_out_at && <span className="text-xs font-semibold text-red-800">Replied STOP</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </aside>

              <section className="flex h-[70dvh] min-h-0 flex-col rounded-xl border bg-white md:col-span-2 md:h-auto" aria-label="Messages">
                {!selected ? (
                  <p className="m-auto p-6 text-sm text-gray-700">Pick a conversation or start a new text.</p>
                ) : (
                  <>
                    <div role="region" aria-label="Conversation" className="border-b p-3 text-sm font-semibold">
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
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            {current?.customer_id ? (
                              <Link to={`/customers/${current.customer_id}`} className="text-[#B50B1D] underline">{current.customer_name || `Customer #${current.customer_id}`}</Link>
                            ) : (current?.display_name || current?.phone || '…')}
                            {current?.customer_id ? <span className="font-normal text-gray-700"> · {current.phone}</span> : null}
                            {current?.opted_out_at ? ' · Replied STOP: texts blocked' : ''}
                            {inboxReady && current?.status === 'closed' ? <span className="font-normal text-gray-700"> · Closed</span> : null}
                          </span>
                          {inboxReady && current && (
                            <span className="flex flex-wrap items-center gap-2 font-normal">
                              <label className="flex items-center gap-1">
                                Assigned to
                                <select
                                  className="rounded border p-1"
                                  value={current.assigned_to || ''}
                                  disabled={acting}
                                  onChange={(e) => act('assign', { user_id: e.target.value || null })}
                                >
                                  <option value="">Unassigned</option>
                                  {staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                                  {current.assigned_to && !staff.some((u) => u.id === current.assigned_to) && (
                                    <option value={current.assigned_to}>{current.assigned_name || current.assigned_to}</option>
                                  )}
                                </select>
                              </label>
                              {current.customer_id ? (
                                <button type="button" className={SECONDARY} disabled={acting} onClick={() => act('link-customer', { customer_id: null })}>Unlink</button>
                              ) : (
                                <button type="button" className={SECONDARY} disabled={acting} aria-expanded={linking} onClick={() => { setCustomerMatches({ by: 'phone', matches: [] }); setLinking((v) => !v); }}>Link customer</button>
                              )}
                              {current.status === 'closed' ? (
                                <button type="button" className={SECONDARY} disabled={acting} onClick={() => act('reopen')}>Reopen</button>
                              ) : (
                                <button type="button" className={SECONDARY} disabled={acting} onClick={() => act('close')}>Close conversation</button>
                              )}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    {inboxReady && linking && current && !current.customer_id && (
                      <div role="group" aria-label="Link a customer" className="space-y-2 border-b bg-gray-50 p-3 text-sm">
                        <label className="flex items-center gap-2">
                          Search customers
                          <input
                            type="search"
                            className="flex-1 rounded border p-2"
                            placeholder="Name, phone or email"
                            value={customerQuery}
                            onChange={(e) => setCustomerQuery(e.target.value)}
                          />
                        </label>
                        <p className="text-xs text-gray-700">
                          {customerMatches.by === 'phone' ? 'Customers with the same phone number:' : 'Matching customers:'}
                          {customerMatches.matches.length === 0 ? ' none found.' : ''}
                        </p>
                        <ul className="space-y-1">
                          {customerMatches.matches.map((m) => (
                            <li key={m.id} className="flex items-center justify-between gap-2 rounded border bg-white p-2">
                              <span>{m.name}{m.phone ? <span className="text-gray-700"> · {m.phone}</span> : null}</span>
                              <button type="button" className={SECONDARY} disabled={acting} aria-label={`Link ${m.name}`} onClick={() => linkCustomer(m.id)}>Link</button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div ref={listRef} role="log" aria-label="Texts" onScroll={onThreadScroll} className="min-h-0 flex-1 overflow-y-auto p-3">
                    <ol className="space-y-2">
                      {mergeTimeline(thread.messages, thread.events).map(({ type, item: m }) => (type === 'event' ? (
                        <li key={`e${m.id}`} className="text-center text-xs text-gray-700">
                          {activityLine(m)} · {formatWhen(m.created_at)}
                        </li>
                      ) : (
                        <li key={m.id} className={`flex ${m.direction === 'out' ? 'justify-end' : 'justify-start'}`}>
                          <div className={`max-w-[75%] rounded-2xl px-3 py-2 text-sm ${m.direction === 'out' ? 'bg-[#B50B1D] text-white' : 'bg-gray-100 text-gray-900'}`}>
                            <p className="whitespace-pre-wrap break-words">{m.body}</p>
                            <p className={`mt-1 text-[11px] ${m.direction === 'out' ? 'text-red-100' : 'text-gray-700'}`}>
                              {formatWhen(m.created_at)} · {STATUS_LABELS[m.status] || m.status}{m.error ? ` (${m.error})` : ''}
                            </p>
                          </div>
                        </li>
                      )))}
                    </ol>
                    </div>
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
