import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { authHeaders, getRoles, hasAnyRole } from '../utils/auth';

// S6 (owner, interactive 21 Dec 2026): office texting phone alerts, superadmins only.
//   place="dashboard"  a red alert only during office hours (Mon–Fri 8:30–5 Melbourne), else nothing
//   place="texting"    the same alert in office hours; outside them the problem shows quietly in grey
// The server (GET /api/sms?resource=health) works out the problems and office hours; this only shows
// them. Polls every minute while the tab is visible; stops for good on 401 / 403 / 404 (login expired,
// not allowed, pilot off). Only the fixed heading is a live region, so screen readers hear it once,
// not every minute as "25 min" becomes "26 min" (review, 21 Dec 2026).

const POLL_MS = 60000;

export default function SmsHealthBanner({ place = 'dashboard', pollMs = POLL_MS }) {
  const allowed = hasAnyRole(getRoles(), ['superadmin']) && process.env.REACT_APP_FEATURE_SMS_PILOT === 'true';
  const [health, setHealth] = useState(null);

  useEffect(() => {
    if (!allowed) return undefined;
    let live = true;
    let t = null;
    const stop = () => { if (t) clearInterval(t); t = null; };
    const load = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await fetch('/api/sms?resource=health', { headers: authHeaders() });
        if (!live) return;
        if (!res.ok) {
          setHealth(null);
          if ([401, 403, 404].includes(res.status)) stop(); // the page itself deals with a lapsed login
          return;
        }
        setHealth(await res.json());
      } catch {
        // A network blip: keep what we last knew.
      }
    };
    t = setInterval(load, pollMs);
    load();
    return () => { live = false; stop(); };
  }, [allowed, pollMs]);

  if (!allowed || !health || !Array.isArray(health.problems) || health.problems.length === 0) return null;
  if (!health.alert && place !== 'texting') return null;

  const list = (
    <ul className="mt-1 list-disc space-y-0.5 pl-5">
      {health.problems.map((p) => <li key={p.code}>{p.message}</li>)}
    </ul>
  );

  if (health.alert) {
    return (
      <div className="mb-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">
        <p role="alert" className="font-semibold">Office texting phone needs attention</p>
        {list}
        {place === 'dashboard' && (
          <p className="mt-1">
            <Link to="/texting" className="font-semibold underline">Open Texting</Link>
          </p>
        )}
      </div>
    );
  }
  return (
    <div role="status" aria-live="off" className="mb-3 rounded border border-gray-300 bg-white p-3 text-sm text-gray-700">
      <p className="font-semibold">Outside office hours (alerts are for Mon–Fri, 8:30 am–5 pm)</p>
      {list}
    </div>
  );
}
