// P36 (owner approved 14 Dec 2026): read a supplier's stock file in the browser — CSV (comma, tab or
// semicolon) or Excel .xlsx — without adding a library to the portal. The .xlsx reader is a small zip +
// XML reader: it finds the first sheet and its shared strings and inflates them with the browser's
// built-in DecompressionStream. Output: a table (array of rows of strings).

/** CSV text → rows. Quotes, "" escapes, CRLF/LF, a leading BOM; separator = , \t or ; (from line 1). */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const first = s.split(/\r?\n/, 1)[0] || '';
  const sep = first.includes('\t') ? '\t' : (!first.includes(',') && first.includes(';')) ? ';' : ',';
  const rows = [];
  let row = []; let cell = ''; let q = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i += 1; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const notXlsx = () => new Error('This is not an Excel .xlsx file — save it as .xlsx or CSV and try again');

async function browserInflateRaw(u8) {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open Excel files — save the file as CSV and try again');
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The zip's files: name → { method, offset, size } (central directory). */
function zipEntries(view) {
  try { return zipEntriesUnsafe(view); } catch (e) { throw e?.message?.startsWith('This') ? e : notXlsx(); } // review m: zip64 / damaged → friendly
}
function zipEntriesUnsafe(view) {
  let eocd = -1;
  for (let i = view.byteLength - 22; i >= Math.max(0, view.byteLength - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw notXlsx();
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = new Map();
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(p, true) !== 0x02014b50) throw notXlsx();
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const offset = view.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(view.buffer, view.byteOffset + p + 46, nameLen));
    out.set(name, { method, offset, size });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function readEntry(view, entry, inflateRaw) {
  const p = entry.offset;
  if (view.getUint32(p, true) !== 0x04034b50) throw notXlsx();
  const start = p + 30 + view.getUint16(p + 26, true) + view.getUint16(p + 28, true);
  const data = new Uint8Array(view.buffer, view.byteOffset + start, entry.size);
  const bytes = entry.method === 0 ? data : entry.method === 8 ? await inflateRaw(data) : null;
  if (!bytes) throw notXlsx();
  return new TextDecoder().decode(bytes);
}

const xml = (text) => new DOMParser().parseFromString(text, 'application/xml');
const byTag = (node, tag) => Array.from(node.getElementsByTagNameNS('*', tag));
const textOf = (node) => byTag(node, 't').map((t) => t.textContent).join('');
const colIndex = (ref) => {
  const letters = String(ref || '').replace(/\d+$/, '').toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const partPath = (target) => (target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);

/** Open the zip once; `get(name)` → the part's text or null (names matched ignoring case). */
function openXlsx(buffer, inflateRaw) {
  const view = new DataView(buffer);
  if (view.byteLength < 22) throw notXlsx();
  const files = zipEntries(view);
  // Review m: part names are matched ignoring case (some writers capitalise them differently).
  const lower = new Map([...files.keys()].map((k) => [k.toLowerCase(), k]));
  return async (name) => { const k = lower.get(String(name).toLowerCase()); return k ? readEntry(view, files.get(k), inflateRaw) : null; };
}

/** P46: every sheet in workbook order → [{ name, path, hidden }]. Empty when the workbook can't be read. */
async function sheetsOf(get) {
  const wb = await get('xl/workbook.xml');
  const rels = await get('xl/_rels/workbook.xml.rels');
  if (!wb || !rels) return [];
  const relList = byTag(xml(rels), 'Relationship');
  return byTag(xml(wb), 'sheet').map((sh) => {
    const rid = sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const target = relList.find((r) => r.getAttribute('Id') === rid)?.getAttribute('Target');
    const state = sh.getAttribute('state') || '';
    return { name: sh.getAttribute('name') || '', path: target ? partPath(target) : null, hidden: state === 'hidden', veryHidden: state === 'veryHidden' };
  }).filter((x) => x.path);
}

/** P46 (owner approved 16 Dec 2026): the sheet names of an .xlsx, so the person can pick one. */
export async function listXlsxSheets(buffer, { inflateRaw = browserInflateRaw } = {}) {
  // Review m5: "very hidden" sheets (deliberately invisible in Excel) are left out of the list.
  return (await sheetsOf(openXlsx(buffer, inflateRaw))).filter((x) => !x.veryHidden).map(({ name, hidden }) => ({ name, hidden }));
}

/** .xlsx (ArrayBuffer) → rows of strings from the chosen sheet (P46: `sheet` = its name), else the FIRST. */
export async function readXlsx(buffer, { inflateRaw = browserInflateRaw, sheet: sheetName } = {}) {
  const get = openXlsx(buffer, inflateRaw);
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const sheets = await sheetsOf(get);
  if (sheetName != null && sheetName !== '') {
    const chosen = sheets.find((x) => x.name === sheetName);
    if (!chosen) throw new Error(`This workbook has no sheet called "${sheetName}"`);
    sheetPath = chosen.path;
  } else if (sheets.length) {
    sheetPath = sheets[0].path;
  }
  const rels = await get('xl/_rels/workbook.xml.rels');
  const sheet = await get(sheetPath);
  if (!sheet) throw notXlsx();
  let sharedPath = 'xl/sharedStrings.xml';
  if (rels) {
    const rel = byTag(xml(rels), 'Relationship').find((r) => /\/sharedStrings$/.test(r.getAttribute('Type') || ''));
    const t = rel?.getAttribute('Target');
    if (t) sharedPath = partPath(t);
  }
  const sharedText = await get(sharedPath);
  const shared = sharedText ? byTag(xml(sharedText), 'si').map(textOf) : [];
  const rows = [];
  for (const r of byTag(xml(sheet), 'row')) {
    const idx = Number(r.getAttribute('r')) - 1;
    const cells = [];
    for (const c of byTag(r, 'c')) {
      const at = colIndex(c.getAttribute('r'));
      const type = c.getAttribute('t');
      const v = byTag(c, 'v')[0]?.textContent ?? '';
      // TRUE/FALSE cells (t="b") are not numbers — kept as words so they are never read as stock 1/0.
      const value = type === 's' ? (shared[Number(v)] ?? '') : type === 'inlineStr' ? textOf(c) : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : v;
      while (cells.length < at) cells.push('');
      cells[at >= 0 ? at : cells.length] = value;
    }
    while (rows.length < idx) rows.push([]);
    rows[idx >= 0 ? idx : rows.length] = cells;
  }
  return rows;
}

/**
 * P46: a CSV/text file's bytes → text. UTF-8 first (a BOM is dropped); if the bytes aren't valid UTF-8 —
 * typically Excel's "CSV" saved in Windows-1252 — read them as Windows-1252, so "Café" and "–" survive.
 */
export function decodeTextFile(buffer) {
  let u8 = new Uint8Array(buffer);
  // Review I1: Excel's "Unicode Text" export is UTF-16 with a byte-order mark — honour it first.
  if (u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8.subarray(2));
  if (u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8.subarray(2));
  if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) u8 = u8.subarray(3);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(u8);
  } catch {
    return new TextDecoder('windows-1252').decode(u8);
  }
}

const CODE_RE = /\b(code|sku|item|part|product\s*(no|number|code|#))\b/i;
const STOCK_RE = /\b(stock|qty|quantity|available|availability|soh|on\s*hand|inventory|in\s*stock)\b/i;

/** Column positions by heading name (-1 = not found). Stock wins over code for a heading like "Stock code"? No — code wins only without a stock word. */
export function detectColumns(headers = []) {
  const h = headers.map((x) => String(x ?? ''));
  const stock = h.findIndex((x) => STOCK_RE.test(x) && !/\bcode\b/i.test(x));
  const code = h.findIndex((x, i) => i !== stock && CODE_RE.test(x));
  return { code, stock };
}

/** The header row: the first row that has both a code-like and a stock-like heading (else the first non-empty row). */
export function headerRowIndex(table = []) {
  const found = table.findIndex((r) => { const d = detectColumns(r || []); return d.code >= 0 && d.stock >= 0; });
  if (found >= 0) return found;
  return Math.max(0, table.findIndex((r) => (r || []).some((c) => String(c).trim())));
}

/** Data rows under the header → [{ code, stock, line }] (line = spreadsheet row number). Empty rows dropped. */
export function tableToRows(table, headerIndex, codeCol, stockCol) {
  const out = [];
  for (let i = headerIndex + 1; i < table.length; i += 1) {
    const r = table[i] || [];
    const code = String(r[codeCol] ?? '').trim();
    const stock = String(r[stockCol] ?? '').trim();
    if (!code && !stock) continue;
    out.push({ code, stock, line: i + 1 });
  }
  return out;
}
