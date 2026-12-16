// P46 (owner approved 16 Dec 2026): supplier import follow-ups (browser side).
//   - a sheet picker for multi-sheet .xlsx (only the first sheet was read before);
//   - CSVs saved by Excel in Windows-1252 read without garbled accents (UTF-8 still preferred).
// No new parsing dependency: the same in-house reader, plus the browser's TextDecoder.
import zlib from 'zlib';
import { TextDecoder as NodeTextDecoder } from 'util';
import { readXlsx, listXlsxSheets, decodeTextFile, parseCsv } from '../supplierFile';

if (typeof global.TextDecoder === 'undefined') global.TextDecoder = NodeTextDecoder;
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

const WB = '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
  + '<sheet name="Read me" sheetId="1" r:id="rId1"/><sheet name="Stock" sheetId="2" r:id="rId2"/><sheet name="Hidden calc" sheetId="3" state="hidden" r:id="rId3"/>'
  + '<sheet name="Macro data" sheetId="4" state="veryHidden" r:id="rId3"/></sheets></workbook>';
const RELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
  + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>'
  + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/></Relationships>';
const sheet = (rows) => '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
  + rows.map((cells, i) => `<row r="${i + 1}">${cells.map((v, j) => `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`).join('')}</row>`).join('')
  + '</sheetData></worksheet>';
const BOOK = () => zip({
  'xl/workbook.xml': WB, 'xl/_rels/workbook.xml.rels': RELS,
  'xl/worksheets/sheet1.xml': sheet([['Notes from MasterKraft']]),
  'xl/worksheets/sheet2.xml': sheet([['Code', 'Stock'], ['RH-01', '6']]),
  'xl/worksheets/sheet3.xml': sheet([['x']]),
});

describe('xlsx sheet picker', () => {
  test('lists every sheet by name, in workbook order, with hidden ones marked (very hidden left out)', async () => {
    const sheets = await listXlsxSheets(BOOK(), { inflateRaw });
    expect(sheets.map((s) => s.name)).toEqual(['Read me', 'Stock', 'Hidden calc']);
    expect(sheets.map((s) => s.hidden)).toEqual([false, false, true]);
  });
  test('reads the chosen sheet (absolute and relative targets both work)', async () => {
    expect(await readXlsx(BOOK(), { inflateRaw, sheet: 'Stock' })).toEqual([['Code', 'Stock'], ['RH-01', '6']]);
    expect(await readXlsx(BOOK(), { inflateRaw, sheet: 'Read me' })).toEqual([['Notes from MasterKraft']]);
  });
  test('no sheet named → the first sheet, as before', async () => {
    expect(await readXlsx(BOOK(), { inflateRaw })).toEqual([['Notes from MasterKraft']]);
  });
  test('a sheet name that is not in the workbook → a plain-English error', async () => {
    await expect(readXlsx(BOOK(), { inflateRaw, sheet: 'Nope' })).rejects.toThrow(/no sheet called "Nope"/i);
  });
});

describe('CSV text encoding', () => {
  const bytes = (arr) => new Uint8Array(arr).buffer;
  test('UTF-8 (with or without BOM) is read as UTF-8', () => {
    const utf8 = new TextEncoder().encode('Code,Name\nRH-01,Café Rack');
    expect(decodeTextFile(utf8.buffer)).toBe('Code,Name\nRH-01,Café Rack');
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
    expect(decodeTextFile(bom.buffer)).toBe('Code,Name\nRH-01,Café Rack');
  });
  test('Windows-1252 (Excel "CSV") reads accents and the en dash without garbling', () => {
    // "Café – 2" in Windows-1252: é = 0xE9, – = 0x96
    const text = decodeTextFile(bytes([0x43, 0x61, 0x66, 0xe9, 0x20, 0x96, 0x20, 0x32]));
    expect(text).toBe('Café – 2');
    expect(parseCsv(decodeTextFile(bytes([0x52, 0x48, 0x2c, 0xe9, 0x0a]))) [0]).toEqual(['RH', 'é']);
  });
  test('review I1: UTF-16 with a byte-order mark (Excel "Unicode Text") is read, LE and BE', () => {
    const le = new Uint8Array([0xff, 0xfe, 0x43, 0x00, 0xe9, 0x00, 0x09, 0x00, 0x32, 0x00]);
    expect(decodeTextFile(le.buffer)).toBe('Cé\t2');
    expect(parseCsv(decodeTextFile(le.buffer))[0]).toEqual(['Cé', '2']);
    const be = new Uint8Array([0xfe, 0xff, 0x00, 0x43, 0x00, 0xe9]);
    expect(decodeTextFile(be.buffer)).toBe('Cé');
  });
  test('plain ASCII is unchanged', () => {
    expect(decodeTextFile(bytes([0x41, 0x2c, 0x31]))).toBe('A,1');
  });
});
