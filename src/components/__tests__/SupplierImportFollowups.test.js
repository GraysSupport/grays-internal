// P46 (owner approved 16 Dec 2026): supplier import follow-ups on the Brand New tab — a sheet picker for a
// multi-sheet .xlsx, Windows-1252 CSVs read without garbled accents, and "confirm unchanged" (Apply also
// stamps re-stated figures, and works when nothing changed). Portal only: never the website.
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import BrandNewTab from '../BrandNewTab';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));
// jsdom has no DecompressionStream, so the workbook reader is stood in for (it is tested on its own in
// src/utils/__tests__/supplierFileFollowups.test.js with a real zipped workbook).
jest.mock('../../utils/supplierFile', () => {
  const actual = jest.requireActual('../../utils/supplierFile');
  const SHEETS = {
    'Read me': [['Notes from MasterKraft']],
    Stock: [['Item Code', 'Qty Available'], ['RH-01', '6'], ['LP-03', '2']],
  };
  return { ...actual, SHEETS, listXlsxSheets: jest.fn(), readXlsx: jest.fn() };
});
const supplierFile = require('../../utils/supplierFile');
// CRA resets mock implementations before every test, so they are (re)set here.
beforeEach(() => {
  supplierFile.listXlsxSheets.mockImplementation(async () => [{ name: 'Read me', hidden: false }, { name: 'Stock', hidden: false }, { name: 'Calc', hidden: true }]);
  supplierFile.readXlsx.mockImplementation(async (buf, opts = {}) => supplierFile.SHEETS[opts.sheet || 'Read me'] || [['x']]);
});

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const LIST = { ready: true, can_change: true, products: [
  { sku: 'MSLBPL06', brand: 'MKT', name: 'MasterKraft Reverse Hyper', stock: 0, condition: 'New', supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 6, lead_time: '8–10 weeks from first payment' },
] };
let plan;
let applyReply;
beforeEach(() => {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'SF', roles: ['staff'] })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'SF', name: 'Sam', access: 'staff', roles: ['staff'] }));
  plan = { supplier: 'MasterKraft', changes: [], unchanged: 2, confirmSkus: ['MSLBPL06', 'MSLBLP03'], unknown: [], invalid: [], duplicates: [], blank: 0, notInFile: 0 };
  applyReply = [200, { applied: 0, unchanged: 2, confirmed: 2, unknown: 0, invalid: 0 }];
  global.fetch = jest.fn(async (url) => {
    const u = String(url);
    if (u.includes('resource=import-preview')) return { ok: true, status: 200, json: async () => plan };
    if (u.includes('resource=import-apply')) { const [s, j] = applyReply; return { ok: s < 300, status: s, json: async () => j }; }
    if (u.startsWith('/api/brand-new')) return { ok: true, status: 200, json: async () => LIST };
    return { ok: true, status: 200, json: async () => [] };
  });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

async function openPanel() {
  render(<MemoryRouter><BrandNewTab /></MemoryRouter>);
  await screen.findByText('MSLBPL06');
  fireEvent.click(screen.getByRole('button', { name: /import supplier stock/i }));
  const panel = screen.getByRole('region', { name: /import supplier stock/i });
  fireEvent.change(within(panel).getByLabelText(/supplier this file is from/i), { target: { value: 'MasterKraft' } });
  return panel;
}
const choose = async (panel, file) => {
  await act(async () => { fireEvent.change(within(panel).getByLabelText(/stock file/i), { target: { files: [file] } }); });
};
const previewBody = () => JSON.parse(global.fetch.mock.calls.find(([u]) => String(u).includes('import-preview'))[1].body);

test('a workbook with several sheets: pick the sheet, its rows are read', async () => {
  const panel = await openPanel();
  await choose(panel, new File([new Uint8Array([1, 2, 3])], 'mk.xlsx'));
  const sheet = await within(panel).findByLabelText('Sheet');
  expect([...sheet.options].map((o) => o.textContent)).toEqual(['Read me', 'Stock', 'Calc (hidden)']);
  expect(sheet.value).toBe('Read me');
  await act(async () => { fireEvent.change(sheet, { target: { value: 'Stock' } }); });
  expect(supplierFile.readXlsx).toHaveBeenLastCalledWith(expect.anything(), { sheet: 'Stock' });
  await waitFor(() => expect(within(panel).getByText(/2 rows read from mk\.xlsx/i)).toBeInTheDocument());
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /^preview/i })); });
  expect(previewBody().rows).toEqual([{ code: 'RH-01', stock: '6', line: 2 }, { code: 'LP-03', stock: '2', line: 3 }]);
});

test('a one-sheet workbook shows no sheet picker', async () => {
  supplierFile.listXlsxSheets.mockResolvedValueOnce([{ name: 'Stock', hidden: false }]);
  const panel = await openPanel();
  await choose(panel, new File([new Uint8Array([1])], 'mk.xlsx'));
  await waitFor(() => expect(supplierFile.readXlsx).toHaveBeenCalled());
  expect(within(panel).queryByLabelText('Sheet')).not.toBeInTheDocument();
});

test('a Windows-1252 CSV keeps its accents (Café, not CafÃ©)', async () => {
  const panel = await openPanel();
  // "Code,Stock\nCafé-01,3\n" in Windows-1252 (é = 0xE9)
  const bytes = new Uint8Array([0x43, 0x6f, 0x64, 0x65, 0x2c, 0x53, 0x74, 0x6f, 0x63, 0x6b, 0x0a, 0x43, 0x61, 0x66, 0xe9, 0x2d, 0x30, 0x31, 0x2c, 0x33, 0x0a]);
  await choose(panel, new File([bytes], 'mk.csv', { type: 'text/csv' }));
  await waitFor(() => expect(within(panel).getByLabelText(/supplier code column/i).value).toBe('0'));
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /^preview/i })); });
  expect(previewBody().rows[0].code).toBe('Café-01');
});

test('nothing changed: Apply becomes "Confirm 2 unchanged figures" and says they were confirmed', async () => {
  const panel = await openPanel();
  await choose(panel, new File(['Code,Stock\nRH-01,6\nLP-03,2\n'], 'mk.csv', { type: 'text/csv' }));
  await waitFor(() => expect(within(panel).getByLabelText(/supplier code column/i).value).toBe('0'));
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /^preview/i })); });
  expect(within(panel).getByText(/stamped as confirmed today/i)).toBeInTheDocument();
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /confirm 2 unchanged figures for MasterKraft/i })); });
  const apply = global.fetch.mock.calls.find(([u]) => String(u).includes('import-apply'));
  expect(JSON.parse(apply[1].body).expected).toEqual([]);
  expect(await within(panel).findByRole('status')).toHaveTextContent(/2 unchanged figures confirmed/i);
});

test('changes plus unchanged: Apply names the changes; the message adds the confirmed count', async () => {
  plan = { ...plan, changes: [{ sku: 'MSLBPL06', name: 'MasterKraft Reverse Hyper', code: 'RH-01', old: 4, new: 6, line: 2 }], unchanged: 1, confirmSkus: ['MSLBLP03'] };
  applyReply = [200, { applied: 1, unchanged: 1, confirmed: 1, unknown: 0, invalid: 0 }];
  const panel = await openPanel();
  await choose(panel, new File(['Code,Stock\nRH-01,6\nLP-03,2\n'], 'mk.csv', { type: 'text/csv' }));
  await waitFor(() => expect(within(panel).getByLabelText(/supplier code column/i).value).toBe('0'));
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /^preview/i })); });
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /apply 1 change to MasterKraft/i })); });
  expect(await within(panel).findByRole('status')).toHaveTextContent(/Applied 1 change to MasterKraft supplier stock; 1 unchanged figure confirmed/i);
});
