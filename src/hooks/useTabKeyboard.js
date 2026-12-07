// P13 (8 Dec 2026) — the WAI-ARIA tabs keyboard pattern, shared by the Director's View
// section tabs and the Products page tabs.
//
// What it gives each tab: role="tab", id, aria-selected, aria-controls (selected tab only —
// the inactive panels are not rendered, and an aria-controls pointing at a missing id is
// invalid ARIA), a roving tabindex (selected tab 0, the rest -1, so Tab enters the strip
// once and leaves it once), and Left/Right (wrapping) + Home/End to move between tabs.
//
// ACTIVATION IS MANUAL BY DEFAULT: the arrows move focus only, and Enter/Space (a native
// <button> click) selects. Both strips that use this load data per tab — every Director's
// View section runs its own /api/director query, and every Products tab is written to the
// URL (a history entry each) and fetches its own list — so automatic activation would fire
// a request and push a history entry for every tab the user arrows past. Pass
// activation: 'automatic' for a strip whose panels are instant.
//
// Only the `keys` passed in are cycled, so a role-gated tab that is not rendered for this
// user is skipped automatically — pass the visible tabs, not the full list.

import { useCallback, useRef } from 'react';

// The index to move to for a key press, or null when the key is not a tab-strip key.
export function nextTabIndex(key, current, count) {
  if (!count) return null;
  switch (key) {
    case 'ArrowRight': return (current + 1) % count;
    case 'ArrowLeft': return (current - 1 + count) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

export default function useTabKeyboard({ keys, selected, onSelect, idPrefix, activation = 'manual' }) {
  const refs = useRef({});
  // If `selected` is somehow not one of the rendered tabs, keep the first one tabbable so
  // the strip never drops out of the Tab order entirely.
  const tabbable = keys.includes(selected) ? selected : keys[0];

  const onKeyDown = useCallback((event, key) => {
    // Leave modified keys to the browser: Alt+Left/Right is Back/Forward on Windows (Products keeps
    // the tab in the URL, so Back from a tab is natural), Cmd+Arrow on a Mac. Shift is left as-is.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const to = nextTabIndex(event.key, keys.indexOf(key), keys.length);
    if (to === null) return;
    event.preventDefault();
    const target = keys[to];
    refs.current[target]?.focus();
    if (activation === 'automatic') onSelect(target);
  }, [keys, onSelect, activation]);

  const getTabProps = (key) => ({
    id: `${idPrefix}-tab-${key}`,
    type: 'button',
    role: 'tab',
    'aria-selected': selected === key,
    'aria-controls': selected === key ? `${idPrefix}-panel-${key}` : undefined,
    tabIndex: key === tabbable ? 0 : -1,
    ref: (el) => { if (el) refs.current[key] = el; else delete refs.current[key]; },
    onClick: () => onSelect(key),
    onKeyDown: (event) => onKeyDown(event, key),
  });

  return { getTabProps };
}
