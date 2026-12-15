// P36: reading a supplier's stock file in the browser — CSV, and Excel .xlsx without adding a library
// (a small zip + XML reader; the browser's DecompressionStream inflates). Here a real .xlsx is built in
// the test with Node's zlib so the reader is exercised end to end.
import zlib from 'zlib';
import { parseCsv, readXlsx, detectColumns, tableToRows, headerRowIndex } from '../supplierFile';

const inflateRaw = async (u8) => new Uint8Array(zlib.inflateRawSync(Buffer.from(u8)));

/** Minimal zip writer (deflate) — enough for a test workbook. */
function zip(files) {
  const enc = new TextEncoder();
  const locals = []; const centrals = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = enc.encode(text); const comp = zlib.deflateRawSync(Buffer.from(data)); const nameB = enc.encode(name);
    const crc = zlib.crc32 ? zlib.crc32(Buffer.from(data)) : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc >>> 0, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameB.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc >>> 0, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, Buffer.from(nameB), comp); centrals.push(ch, Buffer.from(nameB));
    offset += 30 + nameB.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...locals, cd, end]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

const WORKBOOK = '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Stock" sheetId="1" r:id="rId1"/></sheets></workbook>';
const RELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>';
const SHARED = '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Item Code</t></si><si><t>Description</t></si><si><t>Qty Available</t></si><si><t>RH-01</t></si><si><r><t>Reverse </t></r><r><t>Hyper</t></r></si><si><t>LP-03</t></si></sst>';
const SHEET = '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
  + '<row r="1"><c r="A1" t="inlineStr"><is><t>MasterKraft stock 15/12</t></is></c></row>'
  + '<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c></row>'
  + '<row r="4"><c r="A4" t="s"><v>3</v></c><c r="B4" t="s"><v>4</v></c><c r="C4"><v>6</v></c></row>'
  + '<row r="5"><c r="A5" t="s"><v>5</v></c><c r="C5"><v>2</v></c></row>'
  + '</sheetData></worksheet>';

describe('CSV', () => {
  test('quotes, commas inside quotes, CRLF, BOM, blank lines', () => {
    const t = parseCsv('﻿Code,Name,Stock\r\nRH-01,"Reverse Hyper, plate",6\r\n\r\n"LP-03","Leg ""Press""",2\n');
    expect(t).toEqual([['Code', 'Name', 'Stock'], ['RH-01', 'Reverse Hyper, plate', '6'], [''], ['LP-03', 'Leg "Press"', '2']]);
  });
  test('tab- or semicolon-separated files are read too', () => {
    expect(parseCsv('Code\tStock\nA\t1')[1]).toEqual(['A', '1']);
    expect(parseCsv('Code;Stock\nA;1')[1]).toEqual(['A', '1']);
  });
});

describe('XLSX (no library)', () => {
  test('reads the first sheet: shared strings, rich text, inline strings, numbers, gaps', async () => {
    const buf = zip({ 'xl/workbook.xml': WORKBOOK, 'xl/_rels/workbook.xml.rels': RELS, 'xl/sharedStrings.xml': SHARED, 'xl/worksheets/sheet1.xml': SHEET });
    const t = await readXlsx(buf, { inflateRaw });
    expect(t[0]).toEqual(['MasterKraft stock 15/12']);
    expect(t[1]).toEqual([]);
    expect(t[2]).toEqual(['Item Code', 'Description', 'Qty Available']);
    expect(t[3]).toEqual(['RH-01', 'Reverse Hyper', '6']);
    expect(t[4]).toEqual(['LP-03', '', '2']);
  });
  test('not a spreadsheet → a plain-English error', async () => {
    await expect(readXlsx(new TextEncoder().encode('hello').buffer, { inflateRaw })).rejects.toThrow(/not an Excel \.xlsx file/i);
  });
});

describe('columns and rows', () => {
  const table = [['MasterKraft stock 15/12'], [], ['Item Code', 'Description', 'Qty Available'], ['RH-01', 'Reverse Hyper', '6'], ['LP-03', '', '2'], ['', '', '']];
  test('header row = first row with a code-like and a stock-like heading', () => {
    expect(headerRowIndex(table)).toBe(2);
  });
  test('detects the code and stock columns by name', () => {
    expect(detectColumns(['Item Code', 'Description', 'Qty Available'])).toEqual({ code: 0, stock: 2 });
    expect(detectColumns(['SKU', 'SOH'])).toEqual({ code: 0, stock: 1 });
    expect(detectColumns(['Product', 'Colour'])).toEqual({ code: -1, stock: -1 });
  });
  test('rows carry the spreadsheet line number; empty rows dropped', () => {
    expect(tableToRows(table, 2, 0, 2)).toEqual([{ code: 'RH-01', stock: '6', line: 4 }, { code: 'LP-03', stock: '2', line: 5 }]);
  });
});
