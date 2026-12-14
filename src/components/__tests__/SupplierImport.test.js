// P36 (owner approved 14 Dec 2026): "Import supplier stock" on the Brand New tab. Choose the supplier and
// an Excel/CSV file → the code and stock columns are found by their headings (changeable) → Preview
// (old → new, unknown codes, problems) → nothing saves until Apply → Apply sends exactly the previewed
// changes. Portal only: our warehouse stock and the website are never changed.
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import BrandNewTab from '../BrandNewTab';

jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { loading: jest.fn(), success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const LIST = { ready: true, can_change: true, products: [
  { sku: 'MSLBPL06', brand: 'MKT', name: 'MasterKraft Reverse Hyper', stock: 0, condition: 'New', supplier: 'MasterKraft', supplier_code: 'RH-01', supplier_stock: 4, lead_time: '8–10 weeks from first payment' },
] };
const PLAN = {
  supplier: 'MasterKraft',
  changes: [{ sku: 'MSLBPL06', name: 'MasterKraft Reverse Hyper', code: 'RH-01', old: 4, new: 6, line: 2 }],
  unchanged: 1, unknown: [{ code: 'ZZ-99', line: 4 }], invalid: [{ code: 'BAD', value: 'ten', line: 5 }], duplicates: [], blank: 0, notInFile: 3,
};
let applyReply;
beforeEach(() => {
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'SF', roles: ['staff'] })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'SF', name: 'Sam', access: 'staff', roles: ['staff'] }));
  applyReply = [200, { applied: 1, unchanged: 1, unknown: 1, invalid: 1 }];
  global.fetch = jest.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('resource=import-preview')) return { ok: true, status: 200, json: async () => PLAN };
    if (u.includes('resource=import-apply')) { const [s, j] = applyReply; return { ok: s < 300, status: s, json: async () => j }; }
    if (u.startsWith('/api/brand-new')) return { ok: true, status: 200, json: async () => LIST };
    return { ok: true, status: 200, json: async () => [] };
  });
});
afterEach(() => { localStorage.clear(); jest.clearAllMocks(); });

const CSV = 'Item Code,Description,Qty Available\nRH-01,Reverse Hyper,6\nFB-04,Flat bench,7\nZZ-99,Mystery,3\nBAD,Thing,ten\n';
async function openWithFile() {
  render(<MemoryRouter><BrandNewTab /></MemoryRouter>);
  await screen.findByText('MSLBPL06');
  fireEvent.click(screen.getByRole('button', { name: /import supplier stock/i }));
  const panel = screen.getByRole('region', { name: /import supplier stock/i });
  const sup = within(panel).getByLabelText(/supplier this file is from/i);
  expect(sup.value).toBe(''); // review I3: no default — the person chooses
  fireEvent.change(sup, { target: { value: 'MasterKraft' } });
  const file = new File([CSV], 'mk-stock.csv', { type: 'text/csv' });
  await act(async () => { fireEvent.change(within(panel).getByLabelText(/stock file/i), { target: { files: [file] } }); });
  await waitFor(() => expect(within(panel).getByLabelText(/supplier code column/i).value).toBe('0'));
  return panel;
}
const calls = (part) => global.fetch.mock.calls.filter(([u]) => String(u).includes(part));

test('reads the file, finds the code and stock columns by heading, and Preview writes nothing', async () => {
  const panel = await openWithFile();
  expect(within(panel).getByLabelText(/stock column/i).value).toBe('2');
  expect(within(panel).getByText(/4 rows read from mk-stock\.csv/i)).toBeInTheDocument();
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /^preview/i })); });
  const [, opts] = calls('import-preview')[0];
  expect(opts.method).toBe('POST');
  expect(JSON.parse(opts.body)).toEqual({ supplier: 'MasterKraft', rows: [
    { code: 'RH-01', stock: '6', line: 2 }, { code: 'FB-04', stock: '7', line: 3 }, { code: 'ZZ-99', stock: '3', line: 4 }, { code: 'BAD', stock: 'ten', line: 5 },
  ] });
  expect(calls('import-apply')).toHaveLength(0);
  const row = within(panel).getByText('RH-01').closest('tr');
  expect(row).toHaveTextContent('4');
  expect(row).toHaveTextContent('6');
  expect(within(panel).getByText(/1 unknown code/i)).toBeInTheDocument();
  expect(within(panel).getByText('ZZ-99')).toBeInTheDocument();
  expect(within(panel).getByText(/BAD/)).toBeInTheDocument();
  expect(within(panel).getByText(/3 MasterKraft products not in the file are left as they are/i)).toBeInTheDocument();
  expect(within(panel).getByText(/our warehouse stock and the website are not changed/i)).toBeInTheDocument();
});

test('Apply sends exactly the previewed changes and reloads the list', async () => {
  const panel = await openWithFile();
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /^preview/i })); });
  const listBefore = calls('/api/brand-new').filter(([u, o]) => !o?.method).length;
  const applyBtn = within(panel).getByRole('button', { name: /apply 1 change/i });
  expect(applyBtn).toHaveTextContent('Apply 1 change to MasterKraft');
  await act(async () => { fireEvent.click(applyBtn); });
  const [, opts] = calls('import-apply')[0];
  expect(JSON.parse(opts.body)).toEqual(expect.objectContaining({ supplier: 'MasterKraft', file_name: 'mk-stock.csv', expected: [{ sku: 'MSLBPL06', old: 4, new: 6 }] }));
  expect(await screen.findByText(/applied 1 change/i)).toBeInTheDocument();
  await waitFor(() => expect(calls('/api/brand-new').filter(([u, o]) => !o?.method).length).toBeGreaterThan(listBefore));
});

test('a stale preview (409) says so and nothing is shown as applied', async () => {
  applyReply = [409, { error: 'Supplier stock changed since your preview — preview again before applying' }];
  const panel = await openWithFile();
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /^preview/i })); });
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /apply 1 change/i })); });
  expect(await within(panel).findByRole('alert')).toHaveTextContent(/preview again/i);
  expect(screen.queryByText(/applied 1 change/i)).not.toBeInTheDocument();
});

test('without a supplier chosen, Preview stays disabled', async () => {
  render(<MemoryRouter><BrandNewTab /></MemoryRouter>);
  await screen.findByText('MSLBPL06');
  fireEvent.click(screen.getByRole('button', { name: /import supplier stock/i }));
  const panel = screen.getByRole('region', { name: /import supplier stock/i });
  const file = new File([CSV], 'mk-stock.csv', { type: 'text/csv' });
  await act(async () => { fireEvent.change(within(panel).getByLabelText(/stock file/i), { target: { files: [file] } }); });
  await waitFor(() => expect(within(panel).getByRole('button', { name: /^preview/i })).toBeDisabled());
});

test('changing a column after previewing clears the preview (Apply disappears)', async () => {
  const panel = await openWithFile();
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /^preview/i })); });
  expect(within(panel).getByRole('button', { name: /apply 1 change/i })).toBeInTheDocument();
  fireEvent.change(within(panel).getByLabelText(/stock column/i), { target: { value: '1' } });
  expect(within(panel).queryByRole('button', { name: /apply/i })).not.toBeInTheDocument();
});
