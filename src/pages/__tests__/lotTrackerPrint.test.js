import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import LotTrackerPage from '../lot-tracker';
import { printLotLabels } from '../../utils/lotLabels';
import { isPrintableLot, journeyLabel, labelsToPrint } from '../../utils/lotTracker';

// P44 (owner, 14 Dec 2026): "in the Lot Tracker when logged in allow printing the barcodes for
// the tracker". Same HL-M6 80 × 50 mm sticker as the Collection page (printLotLabels); Void lots
// can't be printed.

jest.mock('../../utils/lotLabels', () => ({ printLotLabels: jest.fn() }));
jest.mock('../../components/CameraBarcodeScanner', () => () => null);
jest.mock('../../components/DispatchEvidencePanel', () => () => null);
jest.mock('../../components/BeforePhotos', () => ({ BeforePhotosPanel: () => null }));

const JOURNEY = (status = 'Assigned') => ({
  lot: { lot_number: 'L00001', status, serial_number: null, created_at: '2026-07-10T02:00:00.000Z' },
  product: { sku: '2609', name: 'Life Fitness 95T Treadmill', brand: 'Life Fitness' },
  origin: null, assignment: null, workshop: null, deliveries: [], delivered: null, timeline: [],
});
const RESULTS = [
  { lot_number: 'L00001', product_sku: '2609', product_name: 'Life Fitness 95T Treadmill', status: 'In Stock' },
  { lot_number: 'L00002', product_sku: '2609', product_name: 'Life Fitness 95T Treadmill', status: 'Void' },
  { lot_number: 'L00003', product_sku: 'BEN1', product_name: 'Flat Bench', status: 'Assigned' },
];

function login(roles) {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'GL', roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'GL', name: 'Shaun', access: roles[0], roles }));
}
function installFetch({ journey = JOURNEY(), results = RESULTS } = {}) {
  global.fetch = jest.fn(async (url) => {
    const json = String(url).includes('journey-search') ? { results, limit: 25 } : journey;
    return { ok: true, status: 200, json: async () => json };
  });
}
function renderPage(entry) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes><Route path="/lot-tracker" element={<LotTrackerPage />} /></Routes>
    </MemoryRouter>
  );
}
const search = (text) => {
  fireEvent.change(screen.getByLabelText('Lot number or search'), { target: { value: text } });
  fireEvent.submit(screen.getByLabelText('Lot number or search').closest('form'));
};

beforeEach(() => { localStorage.clear(); printLotLabels.mockClear(); });

describe('helpers', () => {
  test('Void lots are not printable', () => {
    expect(isPrintableLot({ lot_number: 'L1', status: 'In Stock' })).toBe(true);
    expect(isPrintableLot({ lot_number: 'L1', status: 'Void' })).toBe(false);
    expect(isPrintableLot({ lot_number: '', status: 'In Stock' })).toBe(false);
    expect(isPrintableLot(null)).toBe(false);
  });
  test('journey → the sticker fields', () => {
    expect(journeyLabel(JOURNEY())).toEqual({ lot_number: 'L00001', product_sku: '2609', product_name: 'Life Fitness 95T Treadmill' });
  });
  test('labelsToPrint keeps ticked, printable rows in order', () => {
    const out = labelsToPrint(RESULTS, new Set(['L00001', 'L00002', 'L00003']));
    expect(out.map((l) => l.lot_number)).toEqual(['L00001', 'L00003']);
    expect(Object.keys(out[0])).toEqual(['lot_number', 'product_sku', 'product_name']);
    expect(labelsToPrint(RESULTS, new Set(['L00003'])).map((l) => l.lot_number)).toEqual(['L00003']);
  });
});

describe('journey view', () => {
  test('"Print label" prints this lot on the standard sticker', async () => {
    login(['admin']);
    installFetch();
    renderPage('/lot-tracker?lot=L00001');
    fireEvent.click(await screen.findByRole('button', { name: 'Print label for L00001' }));
    expect(printLotLabels).toHaveBeenCalledWith([{ lot_number: 'L00001', product_sku: '2609', product_name: 'Life Fitness 95T Treadmill' }]);
  });
  test('a Void lot cannot be printed', async () => {
    login(['superadmin']);
    installFetch({ journey: JOURNEY('Void') });
    renderPage('/lot-tracker?lot=L00001');
    const btn = await screen.findByRole('button', { name: /Void lot L00001, can.t be printed/ });
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent('Void lot');
    fireEvent.click(btn);
    expect(printLotLabels).not.toHaveBeenCalled();
  });
});

describe('search results', () => {
  test('per-row print, Void row disabled', async () => {
    login(['admin']);
    installFetch();
    renderPage('/lot-tracker');
    search('treadmill');
    fireEvent.click(await screen.findByRole('button', { name: 'Print label for L00003' }));
    expect(printLotLabels).toHaveBeenCalledWith([{ lot_number: 'L00003', product_sku: 'BEN1', product_name: 'Flat Bench' }]);
    expect(screen.getByRole('button', { name: /Void lot L00002/ })).toBeDisabled();
  });
  test('"Print all shown" prints every ticked printable lot; tick boxes default on (Void off + disabled)', async () => {
    login(['admin']);
    installFetch();
    renderPage('/lot-tracker');
    search('treadmill');
    const list = await screen.findByRole('list', { name: 'Search results' });
    expect(within(list).getByRole('checkbox', { name: 'Select L00001' })).toBeChecked();
    expect(within(list).getByRole('checkbox', { name: 'Select L00003' })).toBeChecked();
    const voidBox = within(list).getByRole('checkbox', { name: 'Select L00002' });
    expect(voidBox).not.toBeChecked();
    expect(voidBox).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /print all shown \(2\)/i }));
    expect(printLotLabels).toHaveBeenCalledWith([
      { lot_number: 'L00001', product_sku: '2609', product_name: 'Life Fitness 95T Treadmill' },
      { lot_number: 'L00003', product_sku: 'BEN1', product_name: 'Flat Bench' },
    ]);
  });
  test('unticking a row leaves it out; nothing ticked → button disabled', async () => {
    login(['admin']);
    installFetch();
    renderPage('/lot-tracker');
    search('treadmill');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select L00001' }));
    fireEvent.click(screen.getByRole('button', { name: /print all shown \(1\)/i }));
    expect(printLotLabels).toHaveBeenLastCalledWith([{ lot_number: 'L00003', product_sku: 'BEN1', product_name: 'Flat Bench' }]);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select L00003' }));
    expect(screen.getByRole('button', { name: /print all shown \(0\)/i })).toBeDisabled();
  });
  test('clicking the row still opens the journey', async () => {
    login(['admin']);
    installFetch();
    renderPage('/lot-tracker');
    search('treadmill');
    fireEvent.click(await screen.findByRole('button', { name: /^L00003/ }));
    expect(await screen.findByRole('heading', { name: 'L00001' })).toBeInTheDocument(); // the fake journey
    expect(String(global.fetch.mock.calls.at(-1)[0])).toMatch(/lot_number=L00003$/);
  });
  test('a new search ticks every printable lot again', async () => {
    login(['admin']);
    installFetch();
    renderPage('/lot-tracker');
    search('treadmill');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select L00001' }));
    expect(screen.getByRole('checkbox', { name: 'Select L00001' })).not.toBeChecked();
    search('bench');
    await screen.findByText(/Lots matching “bench”/);
    expect(screen.getByRole('checkbox', { name: 'Select L00001' })).toBeChecked();
  });
  test('no results → no "Print all shown"', async () => {
    login(['admin']);
    installFetch({ results: [] });
    renderPage('/lot-tracker');
    search('nothing');
    await screen.findByText(/No lots match/);
    expect(screen.queryByRole('button', { name: /print all shown/i })).toBeNull();
  });
});

test('workshop / other roles still never reach the page (no print buttons)', () => {
  for (const role of ['workshop', 'technician', 'sales', 'logistics']) {
    login([role]);
    installFetch();
    const { unmount } = renderPage('/lot-tracker?lot=L00001');
    expect(screen.queryByRole('button', { name: /print/i })).toBeNull();
    unmount();
  }
});
