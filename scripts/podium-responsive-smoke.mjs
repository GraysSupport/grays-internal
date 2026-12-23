// scripts/podium-responsive-smoke.mjs — offline smoke for F19 increments 2b and 2d.
//
// 2b (below): no page scrolls sideways because of a table.
// 2d (section 3): nothing the page renders sits UNDER the fixed Home/Back overlay on a phone.
//
// F19's acceptance line is "every page usable at ~375 px". Increment 2a gave the portal navigation
// on a phone; this increment fixes the defect that makes the pages you navigate TO unusable once
// you get there: a wide <table> with nothing to scroll it.
//
// A table is the one element that cannot be squeezed. Give it seven columns of names, emails and
// SKUs and its min-content width lands well past 375 px, so unless an ancestor scrolls
// horizontally the *document body* does — every heading, button and filter on the page slides off
// with it, and on a table with a hard `min-w-[900px]` there is no width at which the page is
// readable at all. Ten of the portal's table pages already wrap the table in an
// `overflow-x-auto` div; this smoke is the contract that says ALL of them must.
//
// WHY A SOURCE SCAN AND NOT A RENDER TEST: jsdom has no layout engine (the F26 build learned this
// the hard way — `offsetParent` is always null there), so no jsdom test can measure that anything
// overflowed. Whether the wrapper is PRESENT is a structural fact, and structural facts are what
// a source scan checks honestly. The paired RTL test in src/pages/__tests__/tableScroll.test.js
// asserts the wrapper really is the table's parent in the rendered DOM.
//
// It is also deliberately a repo-wide scan rather than a list of known-bad files: the point is
// that the NEXT table anyone adds is checked too, on a codebase where a plain grep for
// "overflow-x" in a file gave two false negatives (peloton's tab bar has one and its table does
// not; collections/[id] has one on its second table and not its first).
//
// WHAT THIS DOES NOT CLAIM — read before treating a green run as "375px is done":
//   - It proves a table's PARENT is a scroller. It does not prove no page scrolls sideways: a
//     wide non-table element, or a `min-w-` on an ancestor of the scroller, would still break
//     F19's acceptance line and pass every check here.
//   - It scans `src/pages/**/*.js` only. There is no <table> in `src/components` today (checked),
//     and widening it would report any legitimate wrapper COMPONENT (`<Scroller><table/></Scroller>`)
//     as a violation. If a component ever renders a table, widen this deliberately.
//   - It reads source, so a class computed at runtime is invisible to it —
//     `className={compact ? 'overflow-x-auto' : 'overflow-hidden'}` passes.
//   - The print-document skip is backtick PARITY over the whole file, which would also be tripped
//     by a stray backtick in a comment, and misses a print document built with single quotes.
//     Both are absent from this repo today.
//
//   node scripts/podium-responsive-smoke.mjs

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PAGES_DIR = join(ROOT, 'src', 'pages');

let passed = 0;
function check(name, cond, detail) {
  if (!cond) throw new Error(`FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
  console.log(`  ✓ ${name}`);
}

// ---------------------------------------------------------------------------
// The analyser (pure — the fixtures below are its own tests)
// ---------------------------------------------------------------------------

// Every JSX tag in `text`, in order.
//
// TWO SHAPES THIS USED TO MIS-READ (F40, 1 Aug 2026 — both found by the code review of the
// newer sibling guard, scripts/podium-formgrid-smoke.mjs, which hit them for real):
//
//   1. FRAGMENTS. Matching `<` only when a letter or `/` follows reads `</>` as an ordinary
//      closing tag while its `<>` opener is invisible. In `enclosingTag` every stray `</>` then
//      increments the skip counter with nothing to match it, so the walk skips a genuine parent —
//      wrongly reporting a wrapped table (false positive) or, worse, skipping a non-scrolling
//      parent and landing on a scroller above it, which passes a page that really does scroll its
//      body. There are 29 fragments across 16 pages in `src/pages`, plus the named
//      `<Fragment key={…}>` in schedule.js, which is equally transparent and was equally mis-read.
//
//      Making `<>` visible to the tokeniser is NOT what fixes this, and mutation says so: revert
//      the character class alone and every check stays green, because `</>` still matches on its
//      `/`, is still flagged a fragment, and is still skipped. The load-bearing parts are the
//      fragment flag and `enclosingTag` skipping it; the character class only keeps the tag
//      stream honest for the smear check below.
//
//   2. THE END OF A TAG. "The first `>` not preceded by `=`" ends the tag inside
//      `className={`p-2 ${n > 3 ? 'a' : 'b'}`}`, leaving a truncated tag with no readable
//      className. The tag now ends at a `>` outside any brace-delimited prop, with strings,
//      template literals and COMMENTS inside those props skipped. Comments matter: an apostrophe
//      inside a `//` comment (`don't`) otherwise opens a phantom string, the braces never
//      rebalance, and one tag swallows the rest of the file — measured at 9,405 characters in
//      delivery_operations/workorder/[id].js.
//
// NEITHER CHANGES A SINGLE VERDICT IN THIS REPO TODAY: all 23 tables resolve to the same parent
// before and after (measured, both directions). This is latent-defect hardening, and the fixtures
// below are the whole visible effect.
//
// "No page was affected" would nonetheless be the wrong lesson. The intermediate, comment-blind
// version of this fix DID move a parent: the table at workorder/[id].js:970 resolved to a
// 2,593-character smeared `<button onClick=…` blob rather than its real `overflow-x-auto` div,
// and the suite stayed green only because that blob happened to contain the substring
// `overflow-x-auto`. A smear can pass by luck, which is why the repo section below checks for
// one directly.
//
// Still not understood, and out of reach of a scanner this size: a regex literal in a prop
// (`onChange={e => /['"{]/.test(e)}`) can carry unbalanced quotes or braces. None exists in the
// repo today; a smear assertion in the repo section below is the backstop if one ever appears.
function tagsIn(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '<' && /[A-Za-z/>]/.test(text[i + 1] || '')) {
      let j = i + 1;
      let braces = 0;
      let quote = null; // the string/template literal open inside a prop expression, if any
      let comment = null; // 'line' | 'block', likewise
      for (; j < text.length; j += 1) {
        const c = text[j];
        if (comment) {
          if (comment === 'line' && c === '\n') comment = null;
          else if (comment === 'block' && c === '*' && text[j + 1] === '/') { comment = null; j += 1; }
          continue;
        }
        if (quote) {
          if (c === '\\') j += 1;
          else if (c === quote) quote = null;
          continue;
        }
        if (braces > 0 && c === '/' && (text[j + 1] === '/' || text[j + 1] === '*')) {
          comment = text[j + 1] === '/' ? 'line' : 'block';
          j += 1;
          // Quotes are tracked at ANY depth, not just inside a prop expression. Code review
          // caught the gated version as a REGRESSION against the rule it replaced: in
          // `<div title="a { b">` the quote was invisible, the brace in the attribute VALUE
          // incremented the count, and the tag never ended — so a closed sibling's
          // `overflow-x-auto` was swallowed and read as the table's wrapper (a body-scrolling
          // page passing). Inside a tag there is no bare text, so tracking quotes throughout is
          // safe; `class="row-block${impClass}"` shapes already appear 5× in this repo's
          // print-document strings and pass today only because `${…}` happens to balance.
        } else if (c === '"' || c === "'" || c === '`') quote = c;
        else if (c === '{') braces += 1;
        else if (c === '}') braces -= 1;
        else if (c === '>' && braces === 0) break;
      }
      const raw = text.slice(i, j + 1);
      // A fragment is transparent to layout and to this walk: it is neither a parent nor a
      // closing tag, so it must not move the depth counter in either direction. The NAMED forms
      // count too (code review): `<Fragment key={…}>` is the only way to key a fragment, and
      // schedule.js:694 uses exactly that — reported as a table's parent it would be a false
      // violation, since a fragment renders no element and can never carry `overflow-x-auto`.
      const fragment = /^<\/?(React\.)?Fragment(\s[^>]*)?\s*\/?>$/.test(raw) || raw === '<>' || raw === '</>';
      out.push({ raw, fragment, closing: !fragment && raw[1] === '/', selfClosing: !fragment && /\/>$/.test(raw) });
      i = j;
    }
  }
  return out;
}

// The element that actually ENCLOSES whatever follows `text` — i.e. the table's real parent.
//
// Walking back to the nearest opening tag is not enough, and the first version of this file got
// it wrong in both directions (code review caught both):
//   - a sibling that has already closed (`<div className="overflow-x-auto"></div>` above the
//     table) is not a parent, and neither is a self-closing one (`<div … />`) — counting either
//     one lets a genuinely body-scrolling page pass;
//   - but a sibling INSIDE the wrapper (a scroll hint, `{loading && <Spinner />}`, a toolbar)
//     is perfectly correct markup, and rejecting it would block a legitimate change.
// So walk backwards keeping a depth counter: each closing tag opens a subtree to skip, each
// matching opening tag closes it, and the first opening tag left unclosed is the parent.
export function enclosingTag(text) {
  const tags = tagsIn(text);
  let skip = 0;
  for (let k = tags.length - 1; k >= 0; k -= 1) {
    const t = tags[k];
    if (t.fragment) continue; // transparent — see tagsIn
    if (t.closing) skip += 1;
    else if (t.selfClosing) continue;
    else if (skip > 0) skip -= 1;
    else return t.raw;
  }
  return null;
}

// Anything that gives the element a horizontal scrollbar counts. `overflow-auto` and
// `overflow-scroll` set BOTH axes, so they satisfy this just as well as the `-x-` forms —
// register.js already uses one and it is not a defect.
export function isScrollWrapper(tag) {
  return /\boverflow-(x-)?(auto|scroll)\b/.test(tag);
}

// Several pages build a print document as a template-literal HTML string (delivery dockets,
// workshop job sheets). Those tables are rendered onto A4 by a print window, never into the
// portal viewport, so a phone breakpoint is meaningless for them — skip anything inside
// backticks. Parity works because a template literal inside JSX (className={`…`}) is balanced.
function insideTemplateLiteral(before) {
  const backticks = (before.match(/(^|[^\\])`/g) || []).length;
  return backticks % 2 === 1;
}

// Every <table> in `src` that is not directly wrapped by a horizontal-scroll container.
// "Directly" matters: a wrapper elsewhere in the same file protects nothing.
export function auditSource(src) {
  const violations = [];
  const re = /<table\b/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const before = src.slice(0, m.index);
    const line = before.split('\n').length;
    if (insideTemplateLiteral(before)) continue;
    // The same exemption for a print table rendered as real JSX rather than as a string:
    // schedule.js keeps one inside `<div className="print-only">`, which is `display:none`
    // on screen and only revealed by `@media print`.
    //
    // It names the two classes actually in use rather than matching `print` loosely. Code
    // review demonstrated that a looser `\bprint[-:]` also matched Tailwind's `print:` VARIANT
    // utilities (`print:text-xs`, `print:hidden`) — which sit on tables that very much do
    // render into the phone viewport, so an ordinary broken page could exempt itself just by
    // carrying one, silently.
    const ownTag = src.slice(m.index, src.indexOf('>', m.index) + 1);
    if (/\bprint-(only|table)\b/.test(ownTag)) continue;
    const parent = enclosingTag(before);
    if (!parent) {
      violations.push({ line, reason: 'no enclosing element' });
      continue;
    }
    if (!isScrollWrapper(parent)) {
      violations.push({ line, reason: `parent is not a horizontal scroller: ${parent.replace(/\s+/g, ' ').slice(0, 90)}` });
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
// F19 increment 2d — the fixed Home/Back overlay must not land on the page's own content.
//
// Thirteen pages pin `<HomeButton/><BackButton/>` to the viewport corner with
// `fixed top-4 left-6 z-50`, so the pair floats over whatever the page draws in the top-left
// ~150×56px. On a desktop width nothing is there — the headings are centred far to the right of
// it. At 375px the same centred heading lands directly underneath, and a real browser at
// 375×812 measured the overlay painting on top of the page's own h2 on five pages and on
// register.js's "Register" TAB BUTTON, which means the tap opens Home instead of the tab.
//
// The three pages that already clear it (inbox, leads, settings) do so with a `pt-16`/`py-16`
// container, so that is the shape this checks for: a page that pins the overlay must also
// declare top clearance for it, and the clearance must come AFTER the overlay in the file.
// That ordering rule is deliberately stricter than the physics: a sibling rendered ABOVE the
// overlay clears nothing (the real failure it is aimed at), while padding on an ANCESTOR of the
// overlay would in fact work, because a fixed child ignores its parent's padding. All thirteen
// pages declare it below the overlay, on the content that actually moves, so the strict form
// costs nothing and reads unambiguously; a future page that pads an ancestor instead will be
// reported here and should move the class rather than loosen this.
//
// WHAT THIS DOES NOT CLAIM:
//   - It proves a clearance class is DECLARED on some element in the subtree after the overlay.
//     It cannot prove the class sits on the element that actually encloses the heading — jsdom
//     has no layout engine, so nothing offline can. `src/pages/__tests__/overlayClearance.test.js`
//     proves the parentage in the rendered DOM for six of the ten pages, and the PR carries the
//     375px browser measurement (28 routes, before/after) for the geometry itself.
//   - It only looks at pages that pin the overlay with `fixed`. A page that renders Home/Back
//     in normal flow needs no clearance and is not checked.
//
// The clearance must be inside a `className`, and comments are stripped before the scan.
// CODE REVIEW CAUGHT THE VACUOUS VERSION OF THIS: the first cut matched the raw source, and every
// page's explanatory comment quotes the class it is explaining ("max-sm:pt-16 clears the fixed
// Home/Back overlay above") — so the class could be deleted from all ten `className`s and the
// scan stayed green, which made the guard structurally incapable of failing on the very files it
// was written to protect. The comment even keeps Tailwind's JIT emitting the utility, so the CSS
// size would not move either.
//
// The token boundaries are exact for the same reason: `\b` after a `:` or a `-` accepted
// `sm:pt-16` (which does nothing below 640px — the precise inverse of the intent) and `-mt-16`
// (a NEGATIVE margin, which pulls the content further under the overlay).
const CLEARANCE = /(?:^|[\s"'`{])(?:max-sm:)?(?:pt|py|mt)-16(?![\w-])/;

// Comments never render, so they cannot clear anything. Stripped from the slice AFTER the
// overlay's offset is taken, so no line number is computed from the stripped text (the 30 Jul
// lesson: a strip pattern that leads with `\s*` eats the newlines before each comment and every
// line number the guard reports afterwards is wrong).
export function stripComments(text) {
  return text
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, ' ') // {/* JSX comment */}
    .replace(/\/\*[\s\S]*?\*\//g, ' ') //           /* block comment */
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1'); //       // line comment (but not the // in a URL)
}

// Only the value of a className counts — a clearance written anywhere else on the page (a prop
// name, a string constant, a comment that survived the strip) does not put padding on anything.
export function classNameValues(text) {
  const out = [];
  const re = /className\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\}|\{`([^`]*)`\})/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}

// Every place a page pins the Home/Back pair to the viewport, found from the buttons outward
// rather than by matching the exact class string — the class order differs between files and
// waitlist/index.js renders Back before Home.
export function overlaySites(src) {
  const out = [];
  const re = /<(HomeButton|BackButton)\b/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const parent = enclosingTag(src.slice(0, m.index));
    if (!parent || !/\bfixed\b/.test(parent)) continue;
    const at = m.index;
    if (out.length && out[out.length - 1].parent === parent && at - out[out.length - 1].at < 200) continue; // the pair shares one overlay
    out.push({ at, line: src.slice(0, at).split('\n').length, parent });
  }
  return out;
}

export function auditOverlayClearance(src) {
  const sites = overlaySites(src);
  if (!sites.length) return [];
  const first = sites[0];
  const after = classNameValues(stripComments(src.slice(first.at)));
  if (after.some((value) => CLEARANCE.test(value))) return [];
  return [{
    line: first.line,
    reason: 'pins Home/Back over the page but no className after it declares top clearance (max-sm:pt-16 / pt-16 / py-16)',
  }];
}

function pageFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...pageFiles(full));
    else if (entry.endsWith('.js') && !entry.endsWith('.test.js')) out.push(full);
  }
  return out;
}

console.log('F19 incr 2b + 2d responsive smoke — pure, no DOM, no network\n');

// ---------------------------------------------------------------------------
// 1. The analyser's own fixtures. If these ever pass vacuously the repo scan below
//    is worthless, so each shape that MUST be reported is asserted explicitly.
// ---------------------------------------------------------------------------
console.log('the analyser reports the shapes it must report:');
{
  check('a bare table is a violation', auditSource('<div><table className="w-full" /></div>').length === 1);

  check(
    'a table wrapped in overflow-x-auto passes',
    auditSource('<div className="overflow-x-auto rounded-lg border">\n<table className="min-w-full" />\n</div>').length === 0,
  );

  check(
    'overflow-hidden is NOT accepted (it clips the columns instead of scrolling them)',
    auditSource('<div className="bg-white shadow overflow-hidden">\n<table className="w-full" />').length === 1,
  );

  check(
    'overflow-y-auto alone is NOT accepted',
    auditSource('<div className="max-h-[70vh] overflow-y-auto">\n<table className="w-full" />').length === 1,
  );

  check(
    'a wrapper on a DIFFERENT element in the same file does not cover the table',
    auditSource('<div className="overflow-x-auto"><Tabs /></div>\n<div>\n<table className="w-full" />').length === 1,
    'this is exactly the peloton/collections false negative a plain grep gives',
  );

  check(
    'a scroll wrapper that has already CLOSED does not cover the table below it',
    auditSource('<div className="overflow-x-auto"></div>\n<table className="w-full" />').length === 1,
    'the discriminating case: an earlier fixture passed even with this rule deleted, because ' +
      'there the stale tag was not a scroller either',
  );

  check(
    'a SELF-CLOSING wrapper is not a parent',
    auditSource('<div className="overflow-x-auto" />\n<table className="w-full" />').length === 1,
    'found by code review — it left the table outside any scroller and the scan passed',
  );

  check(
    'a self-closing sibling INSIDE the wrapper is fine — the table is still wrapped',
    auditSource('<div className="overflow-x-auto">\n<Spinner />\n<table className="w-full" />').length === 0,
    'correct markup must not be rejected, or the guard blocks a legitimate change',
  );

  check(
    'a paired sibling inside the wrapper (a scroll hint) is also fine',
    auditSource('<div className="overflow-x-auto">\n<p className="text-xs">Scroll for more</p>\n<table className="w-full" />').length === 0,
  );

  check(
    'a nested subtree inside the wrapper is skipped correctly',
    auditSource('<div className="overflow-x-auto">\n<div><span>hi</span></div>\n<table className="w-full" />').length === 0,
  );

  check(
    'a table with no enclosing element at all is a violation',
    auditSource('<table className="w-full" />').length === 1,
  );

  // --- the two JSX shapes this scanner used to mis-read (F40) -------------------------------
  //
  // Both were found by the code review of the newer sibling guard (podium-formgrid-smoke.mjs,
  // F19 incr 2e), which hit them for real. Neither changes any verdict in this repo TODAY —
  // measured: all 23 tables get the same parent before and after this fix — so these fixtures
  // are the whole visible effect of the change. They pin the direction of each error so it
  // cannot come back silently.

  check(
    'a fragment between the wrapper and the table does not hide the wrapper',
    auditSource('<div className="overflow-x-auto">\n<>\n<Toolbar />\n</>\n<table className="w-full" />\n</div>').length === 0,
    'FALSE POSITIVE: `</>` was read as an ordinary closing tag while its `<>` opener was ' +
      'invisible, so the walk skipped the real wrapper and reported "no enclosing element"',
  );

  check(
    'a fragment does not promote a non-scrolling parent into its scrolling grandparent',
    auditSource('<div className="overflow-x-auto">\n<div className="p-2">\n<>x</>\n<table className="w-full" />\n</div>\n</div>').length === 1,
    'FALSE NEGATIVE, the dangerous direction: the unmatched `</>` made the walk skip the real ' +
      '(non-scrolling) parent and land on the scroller above it, so a body-scrolling page passed',
  );

  check(
    'a fragment is never itself reported as the table\'s parent',
    auditSource('<div className="overflow-x-auto">\n<>\n<table className="w-full" />\n</>\n</div>').length === 0,
    'MUTATION FOUND THIS GAP: marking fragments as ordinary tags keeps the depth walk balanced ' +
      '(`<>` opens, `</>` closes), so every other fixture still passed — but the walk then RETURNS ' +
      '`<>` as the enclosing tag, which is not a scroller, and a correctly wrapped table is reported',
  );

  check(
    'a brace inside a string in a prop does not let a SIBLING\'s scroller cover the table',
    auditSource('<div className="p-2" title={"}"}>\n<div className="overflow-x-auto"><Toolbar /></div>\n<table className="w-full" />\n</div>').length === 1,
    'MUTATION FOUND THIS GAP TOO, and the first fixture written for it did not kill the mutant: ' +
      'an unskipped brace inside a string unbalances the count, the tag never ends, and the ' +
      '"parent" swallows the whole subtree after it — including a CLOSED sibling\'s overflow-x-auto, ' +
      'which then reads as the table\'s wrapper. That is the false-negative direction: a ' +
      'body-scrolling page passing',
  );

  check(
    'a brace inside an ATTRIBUTE string does not smear the tag',
    auditSource('<div className="p-2" title="a { b">\n<div className="overflow-x-auto"><Toolbar /></div>\n<table className="w-full" />\n</div>').length === 1
      && auditSource('<div className="p-2" title="a } b">\n<div className="overflow-x-auto"><Toolbar /></div>\n<table className="w-full" />\n</div>').length === 1
      && auditSource("<div className=\"p-2\" title='a { b'>\n<div className=\"overflow-x-auto\"><Toolbar /></div>\n<table className=\"w-full\" />\n</div>").length === 1,
    'CODE REVIEW CAUGHT THIS AS A REGRESSION in the first cut of the brace tracking: quotes were ' +
      'only tracked INSIDE a prop expression, so a brace in an attribute VALUE was counted, the tag ' +
      'never ended, and a closed sibling\'s overflow-x-auto was swallowed and read as this table\'s ' +
      'wrapper. The rule it replaced handled both shapes correctly',
  );

  check(
    'a named fragment is transparent too',
    auditSource('<div className="overflow-x-auto">\n<Fragment key={i}>\n<table className="w-full" />\n</Fragment>\n</div>').length === 0
      && auditSource('<div className="overflow-x-auto">\n<React.Fragment>\n<table className="w-full" />\n</React.Fragment>\n</div>').length === 0,
    'schedule.js:694 uses `<Fragment key={row.delivery_id}>` — the keyed form is the ONLY way to ' +
      'key a fragment, so it cannot be written as `<>`, and a fragment renders no element to scroll',
  );

  check(
    'a single-quoted or backticked string in a prop is skipped like a double-quoted one',
    auditSource('<div className="p-2" title={\'}\'}>\n<div className="overflow-x-auto"><Toolbar /></div>\n<table className="w-full" />\n</div>').length === 1
      && auditSource('<div className="p-2" title={`}`}>\n<div className="overflow-x-auto"><Toolbar /></div>\n<table className="w-full" />\n</div>').length === 1,
    'the first string fixture used only double quotes, and this repo\'s props are full of ' +
      "single-quoted JS (`toast.loading('Syncing lots…')`)",
  );

  check(
    'a BLOCK comment inside a prop ends where it should',
    auditSource('<div className="p-2" onClick={() => { /* close } here */ go(); }}>\n<div className="overflow-x-auto"><Toolbar /></div>\n<table className="w-full" />\n</div>').length === 1,
    'the block-comment branch had no fixture at all — it is dead code in this tree today',
  );

  check(
    'an escaped quote inside a prop string does not end it early',
    auditSource('<div className="p-2" title={"a\\"}"}>\n<div className="overflow-x-auto"><Toolbar /></div>\n<table className="w-full" />\n</div>').length === 1,
  );

  check(
    'a `>` inside a prop expression does not truncate the tag',
    auditSource('<div className={`p-2 ${n > 3 ? "a" : "b"}`}>\n<table className="w-full" />\n</div>').length === 1,
    'the tag used to end inside the comparison, so the parent read as a truncated string with no ' +
      'className — here that is a real defect (no scroller) and it must still be reported',
  );

  check(
    'a `>` inside a prop expression does not truncate a wrapper either',
    auditSource('<div className={`overflow-x-auto ${n > 3 ? "a" : "b"}`}>\n<table className="w-full" />\n</div>').length === 0,
    'the same truncation on a legitimate wrapper reported a false violation',
  );

  check(
    'an apostrophe inside a // comment in a prop does not swallow the rest of the file',
    auditSource(
      '<button onClick={() => {\n// refresh so the per-item slots that don\'t update in place are shown\ngo();\n}}>x</button>\n' +
        '<div className="p-2">\n<table className="w-full" />\n</div>',
    ).length === 1,
    'measured on this repo: comment-blind brace tracking turned workorder/[id].js:918 into a ' +
      'single 9,405-character "tag" that swallowed everything after it, table included',
  );

  check(
    'a Tailwind print: VARIANT does not exempt an on-screen table',
    auditSource('<div className="p-6">\n<table className="w-full border print:text-xs" />').length === 1,
    'the print exemption is for print-only/print-table, not for every class containing "print"',
  );

  check(
    'an arrow function in a prop does not truncate the parent tag',
    auditSource('<div onClick={() => go()} className="overflow-x-auto">\n<table className="w-full" />').length === 0,
  );

  check(
    'overflow-auto (both axes) is accepted — it scrolls horizontally too',
    auditSource('<div className="overflow-auto">\n<table className="w-full" />').length === 0,
  );

  check(
    'overflow-x-scroll is accepted',
    auditSource('<div className="overflow-x-scroll">\n<table className="w-full" />').length === 0,
  );

  check(
    'a table inside a print-window template literal is skipped (it prints to paper, not a phone)',
    auditSource('const doc = `<html><body><div><table><tr><td>x</td></tr></table></div></body></html>`;').length === 0,
  );

  check(
    'a real JSX table is STILL reported in a file that also builds a print document',
    auditSource('const doc = `<div><table /></div>`;\nreturn (<div className="p-6">\n<table className="w-full" />\n</div>);').length === 1,
    'the template-literal skip must not swallow the page itself',
  );

  check(
    'a print-only JSX table is skipped (display:none on screen, revealed by @media print)',
    auditSource('<div className="print-only">\n<table className="print-table" />').length === 0,
  );

  check(
    'the print exemption is narrow — an ordinary table in the same shape is still reported',
    auditSource('<div className="print-only">\n<table className="w-full border" />').length === 1,
  );

  check(
    'both scroll axes together still pass',
    auditSource('<div className="overflow-x-auto max-h-[70vh] overflow-y-auto">\n<table className="w-full" />').length === 0,
  );

  const two = auditSource('<div><table /></div>\n<div className="overflow-x-auto"><table /></div>\n<div><table /></div>');
  check('it reports every offending table, not just the first', two.length === 2);
  check('it reports the line number of the offender', two[0].line === 1 && two[1].line === 3);

  check('a file with no table is clean', auditSource('<div className="p-6">nothing here</div>').length === 0);
}

// ---------------------------------------------------------------------------
// 2. The repo-wide contract.
// ---------------------------------------------------------------------------
console.log('\nevery table in src/pages is inside a horizontal-scroll container:');
{
  const files = pageFiles(PAGES_DIR);
  check(`scanned the pages tree (${files.length} files)`, files.length >= 25, 'too few files — did the scan path break?');

  const withTables = files.filter((f) => /<table\b/.test(readFileSync(f, 'utf8')));
  check(`found the table pages (${withTables.length})`, withTables.length >= 15, 'suspiciously few tables found');

  // THE BACKSTOP, aimed at the harm rather than at a length. When the scanner loses the end of a
  // tag, that "tag" swallows the markup after it — and a swallowed table is exactly when a smear
  // changes an answer. The comment-blind version of this scanner did that to workorder/[id].js
  // and STAYED GREEN: the table at :970 resolved to a 2,593-character smeared `<button onClick=…`
  // blob instead of its real `overflow-x-auto` parent, and passed only because that blob happened
  // to contain the substring `overflow-x-auto` somewhere inside it. An accidental pass, not an
  // unaffected file — which is the whole argument for checking this at all.
  //
  // A pure length cap was the first version and code review showed it is both too tight and too
  // loose: the longest genuine tag here is 1,472 characters (an inline handler in
  // collections/[id].js) and the smear that actually flipped a parent was 2,593 — 4% above the
  // line a 2,500 cap would have drawn. The `<table` test is sharp regardless of how long handlers
  // grow; the length cap is kept far above today's tags purely as a second signal.
  const smears = [];
  let longest = { len: 0, file: '', head: '' };
  for (const file of files) {
    for (const tag of tagsIn(readFileSync(file, 'utf8'))) {
      // `.slice(1)`: a table's OWN tag naturally starts with `<table`. What is being looked for is
      // a `<table` INSIDE some other tag's text — the signature of a tag that never ended.
      if (/<table\b/.test(tag.raw.slice(1))) smears.push(`${relative(ROOT, file).replace(/\\/g, '/')} — a single "tag" of ${tag.raw.length} chars swallows a <table>: ${JSON.stringify(tag.raw.slice(0, 60))}`);
      if (tag.raw.length > longest.len) longest = { len: tag.raw.length, file: relative(ROOT, file), head: tag.raw.slice(0, 60) };
    }
  }
  check(
    'no tag swallows a <table> (the scanner still knows where tags end)',
    smears.length === 0,
    `\n    ${smears.join('\n    ')}`,
  );
  // BOTH backstops are unkillable by mutation, and that is recorded rather than left silently
  // uncovered: blinding either one (or raising this threshold) cannot fail while nothing in the
  // tree smears. They are signals for a FUTURE mis-parse — a regex literal in a prop is the
  // shape still out of reach — not properties of today's tree. Eight other mutants do die: the
  // fragment flag, named fragments, enclosingTag skipping them, quote tracking at any depth,
  // comments in props, the brace-aware tag end, escape handling, and line-comment termination.
  // The fixtures above are what prove the scanner reads the known shapes.
  check(
    `no tag is absurdly long (longest is ${longest.len} chars)`,
    longest.len < 5000,
    `${longest.file} has a ${longest.len}-character "tag" starting ${JSON.stringify(longest.head)} — the scanner has ` +
      'probably lost the end of a tag, and everything inside it is invisible to the scan below',
  );

  const offenders = [];
  for (const file of files) {
    for (const v of auditSource(readFileSync(file, 'utf8'))) {
      offenders.push(`${relative(ROOT, file).replace(/\\/g, '/')}:${v.line} — ${v.reason}`);
    }
  }
  check('no page can scroll the document body sideways', offenders.length === 0, `\n    ${offenders.join('\n    ')}`);
}

// ---------------------------------------------------------------------------
// 3. F19 increment 2d — the fixed Home/Back overlay clears the page's own content.
// ---------------------------------------------------------------------------
console.log('\nthe overlay analyser reports the shapes it must report:');
{
  const OVERLAY = '<div className="fixed top-4 left-6 z-50 flex gap-2">\n<HomeButton />\n<BackButton />\n</div>\n';

  check(
    'an overlay page with no clearance anywhere is a violation',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen bg-gray-100 p-6">\n<h2>Products</h2>\n</div>`).length === 1,
  );

  check(
    'max-sm:pt-16 on the container clears it',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen bg-gray-100 p-6 max-sm:pt-16">\n<h2>Products</h2>\n</div>`).length === 0,
  );

  check(
    'the unconditional pt-16 the three already-clear pages use is accepted',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen bg-gray-100 pt-16 pb-4 px-3">\n<h2>Inbox</h2>\n</div>`).length === 0,
  );

  check(
    'py-16 (settings) is accepted',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen flex flex-col items-center gap-6 py-16 px-4" />`).length === 0,
  );

  check(
    'max-sm:mt-16 is accepted — register clears with margin, its container sits below the tab row',
    auditOverlayClearance(`${OVERLAY}<div className="flex justify-center max-sm:mt-16 mt-6"><button>Register</button></div>`).length === 0,
  );

  check(
    'clearance declared only BEFORE the overlay does not count',
    auditOverlayClearance(`<div className="pt-16" />\n${OVERLAY}<div className="min-h-screen p-6"><h2>Products</h2></div>`).length === 1,
    'a pt-16 on something rendered above the overlay clears nothing — the discriminating case',
  );

  check(
    'a page that renders no Home/Back overlay is not checked',
    auditOverlayClearance('<div className="min-h-screen p-6"><h2>Scan</h2></div>').length === 0,
  );

  check(
    'Home/Back in NORMAL FLOW needs no clearance',
    auditOverlayClearance('<div className="flex gap-2"><HomeButton /><BackButton /></div>\n<div className="p-6"><h2>x</h2></div>').length === 0,
    'the defect is the fixed positioning, not the buttons',
  );

  check(
    'the pair inside one fixed overlay is one site, not two',
    overlaySites(OVERLAY).length === 1,
  );

  check(
    'a nearly-right clearance (pt-14) is NOT accepted — 56px is the overlay bottom, not clearance',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen p-6 max-sm:pt-14"><h2>x</h2></div>`).length === 1,
  );

  check(
    'a comment that QUOTES the class does not clear anything',
    auditOverlayClearance(`${OVERLAY}{/* max-sm:pt-16 clears the fixed Home/Back overlay above. */}\n<div className="min-h-screen bg-gray-100 p-6"><h2>Products</h2></div>`).length === 1,
    'code review found the vacuous version: every page comments the class it applies, so a raw-source ' +
      'match passed on all ten files with the class deleted from every className',
  );

  check(
    'a // line comment quoting the class does not clear anything either',
    auditOverlayClearance(`${OVERLAY}// max-sm:pt-16 clears the overlay\n<div className="min-h-screen p-6"><h2>x</h2></div>`).length === 1,
  );

  check(
    'the class inside a className still counts once the comments are gone',
    auditOverlayClearance(`${OVERLAY}{/* max-sm:pt-16 clears the overlay */}\n<div className="min-h-screen p-6 max-sm:pt-16"><h2>x</h2></div>`).length === 0,
  );

  check(
    'the class named ANYWHERE BUT a className is not clearance either',
    auditOverlayClearance(`${OVERLAY}<div title="max-sm:pt-16" className="min-h-screen p-6"><h2>x</h2></div>`).length === 1,
    'mutation testing found this one: with comments stripped, dropping the className restriction ' +
      'left every other fixture green, because no fixture named the class outside one',
  );

  check(
    'sm:pt-16 is NOT clearance — it applies from 640px UP, the exact inverse of the intent',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen p-6 sm:pt-16"><h2>x</h2></div>`).length === 1,
    'the most plausible edit-mistake on this change, and `\\b` after a colon accepted it',
  );

  check(
    'a NEGATIVE margin is not clearance — it pulls the content further under the overlay',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen p-6 max-sm:-mt-16"><h2>x</h2></div>`).length === 1,
  );

  check(
    'md:/lg:/hover: variants are not clearance either',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen p-6 lg:pt-16 hover:mt-16"><h2>x</h2></div>`).length === 1,
  );

  check(
    'a clearance in a template-literal className is accepted (conditional class strings)',
    auditOverlayClearance(`${OVERLAY}<div className={\`min-h-screen p-6 max-sm:pt-16 \${wide ? 'w-full' : ''}\`}><h2>x</h2></div>`).length === 0,
  );

  check(
    'a stray "16" in an unrelated utility is not clearance',
    auditOverlayClearance(`${OVERLAY}<div className="min-h-screen p-6 gap-16 max-w-[1600px]"><h2>x</h2></div>`).length === 1,
    'mutation testing found this one: loosening the pattern to a bare /16/ kept every fixture ' +
      'green, because none of them contained a 16 that was not a clearance',
  );

  check(
    'the overlay is found even when Back is written before Home (waitlist/index.js)',
    overlaySites('<div className="fixed top-4 left-6 z-50 flex gap-2">\n<BackButton />\n<HomeButton />\n</div>').length === 1,
  );
}

console.log('\nevery page that pins the Home/Back overlay clears it:');
{
  const files = pageFiles(PAGES_DIR);
  const overlayPages = files.filter((f) => overlaySites(readFileSync(f, 'utf8')).length > 0);
  check(
    `found the pages that pin the overlay (${overlayPages.length})`,
    overlayPages.length === 19, // 19 = W1 3 (warranty/index.js, new.js, [id].js; all clear it with pt-16 at every width) + 16 = P37 delivery_quote/index.js + delivery_quote/rates.js (owner 11 Dec 2026: own side-panel pages; both clear it with max-sm:pt-16) + 14 = 13 + G22a pages/director.js
    'the count is PINNED, not a floor: a floor hides over-detection by a parser that re-reads every ' +
      'preceding tag, and 13 is the set measured at 375px. Adding a 14th overlay page is fine — bump ' +
      'this number in the same commit, having confirmed the new page clears the overlay.',
  );

  const offenders = [];
  for (const file of overlayPages) {
    for (const v of auditOverlayClearance(readFileSync(file, 'utf8'))) {
      offenders.push(`${relative(ROOT, file).replace(/\\/g, '/')}:${v.line} — ${v.reason}`);
    }
  }
  check('no page draws its content under the fixed Home/Back overlay', offenders.length === 0, `\n    ${offenders.join('\n    ')}`);
}

console.log(`\n✅ responsive smoke: ${passed} checks passed`);
