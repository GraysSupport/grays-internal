import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import BackordersPage from '../delivery_operations/backorders';
import CreateWorkorderPage from '../create_workorder';
import ActiveWorkordersPage from '../delivery_operations';
import WorkshopPage from '../workshop';
import BackorderTick from '../../components/BackorderTick';
import WorkorderItemsText, { BackorderNote, backorderNoteText, backorderSearchText } from '../../components/WorkorderItemsText';
import MarkArrived from '../../components/MarkArrived';
import RaiseBackorder from '../../components/RaiseBackorder';
import { canRaiseBackorder, afterRowsAbove, shortfall, isBackordered, placeText, sourceText, filledText } from '../../utils/backorder';
import { activityLine } from '../../utils/activityLine';

// P62 (owner, 23 Dec 2026) — backordered workorder items.
jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { success: jest.fn(), error: jest.fn(), loading: jest.fn(), dismiss: jest.fn() },
}));

function login(roles, id = 'BR') {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id, roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id, name: 'Shaun', access: roles[0], roles }));
}
const answer = (json, status = 200) => ({ ok: status < 300, status, json: async () => json });
beforeEach(() => localStorage.clear());

const LIST = {
  ready: true,
  waiting: [
    { workorder_items_id: 1, workorder_id: 41, invoice_id: '1041', customer_name: 'Iron Gym', salesperson: 'BR', sku: 'RACK', product_name: 'Power Rack', quantity: 3, backorder_qty: 2, backordered_at: '2026-12-20T01:00:00Z', backordered_by: 'BR', position: 1, supplier: null, expected: [{ collection_id: 9, name: 'Eltham Leisure', collection_date: '2027-01-04', status: 'Confirmed', quantity: 2 }] },
    { workorder_items_id: 2, workorder_id: 42, invoice_id: '1042', customer_name: 'Bay Fitness', salesperson: 'AM', sku: 'RACK', product_name: 'Power Rack', quantity: 1, backorder_qty: 1, backordered_at: '2026-12-21T01:00:00Z', backordered_by: 'AM', position: 2, supplier: null, expected: [] },
  ],
  allocated: [
    { id: 5, workorder_items_id: 1, workorder_id: 41, invoice_id: '1041', customer_name: 'Iron Gym', salesperson: 'BR', sku: 'RACK', product_name: 'Power Rack', quantity: 1, still_owed: 2, source: 'collection', collection_id: 8, collection_name: 'Hawkesbury Oasis', lot_numbers: ['L00042'], allocated_at: '2026-12-22T01:00:00Z' },
  ],
};
const page = () => render(<MemoryRouter><BackordersPage /></MemoryRouter>);

describe('Backorders page', () => {
  test('shows what is waiting, where it is coming from, who it is for and the order', async () => {
    login(['sales']);
    global.fetch = jest.fn(async () => answer(LIST));
    page();
    const waiting = within(await screen.findByRole('region', { name: /Waiting for stock \(2\)/ }));
    const rows = waiting.getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent(/2 of 3/);
    expect(rows[0]).toHaveTextContent(/2 from Eltham Leisure \(collection 4 Jan 2027\)/);
    expect(rows[0]).toHaveTextContent(/#1041.*Iron Gym/);
    expect(rows[0]).toHaveTextContent(/1st in line/);
    expect(rows[1]).toHaveTextContent(/No collection has it yet/);
    expect(rows[1]).toHaveTextContent(/2nd in line/);
    const filled = within(screen.getByRole('region', { name: /Came in and allocated/ }));
    expect(filled.getByRole('link', { name: 'Collection: Hawkesbury Oasis' })).toHaveAttribute('href', '/delivery_operations/collections/8');
    expect(filled.getByText('L00042')).toBeInTheDocument();
  });

  test('search narrows both lists', async () => {
    login(['sales']);
    global.fetch = jest.fn(async () => answer(LIST));
    page();
    await screen.findByRole('region', { name: /Waiting for stock \(2\)/ });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search backorders' }), { target: { value: 'bay' } });
    expect(screen.getByRole('region', { name: /Waiting for stock \(1\)/ })).toBeInTheDocument();
    expect(screen.getByText(/Nothing allocated matches your search/)).toBeInTheDocument();
  });

  test('a failed load can be tried again', async () => {
    login(['sales']);
    global.fetch = jest.fn().mockResolvedValueOnce(answer({ error: 'Could not load backorders' }, 500)).mockResolvedValue(answer(LIST));
    page();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load backorders');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: /Waiting for stock \(2\)/ })).toBeInTheDocument();
  });

  test('before the database update it says so', async () => {
    login(['admin']);
    global.fetch = jest.fn(async () => answer({ ready: false, waiting: [], allocated: [] }));
    page();
    expect(await screen.findByText(/database update 0029/)).toBeInTheDocument();
  });

  test('workshop logins never load it', () => {
    login(['technician'], 'TE');
    global.fetch = jest.fn(async () => answer(LIST));
    page();
    expect(global.fetch).not.toHaveBeenCalledWith('/api/backorders', expect.anything());
    expect(screen.queryByText('Power Rack')).not.toBeInTheDocument();
  });
});

describe('Backorder tick', () => {
  const rack = { sku: 'RACK', name: 'Power Rack', stock: 1 };
  const show = (props) => render(<BackorderTick row={{ quantity: 3 }} product={rack} summary={{ ready: true, waiting: { RACK: 2 } }} onChange={jest.fn()} {...props} />);
  test('says what is taken now, what is owed and who is ahead', () => {
    const { container } = show();
    expect(screen.getByRole('checkbox', { name: 'Backorder 2 × RACK' })).not.toBeChecked();
    expect(container).toHaveTextContent(/Only 1 in stock — it is taken now\. The next 2 to come in go to this workorder, after 2 already on backorder\./);
  });
  test('hidden when there is enough stock, and before 0029', () => {
    for (const props of [{ row: { quantity: 1 } }, { summary: { ready: false } }, { summary: { ready: false }, row: { quantity: 3, is_custom: true } }, { product: null }]) {
      const { container, unmount } = show(props);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });
});

describe('Create Workorder', () => {
  async function open(stock) {
    login(['sales']);
    const f = jest.fn(async (url, opts) => {
      if (opts?.method === 'POST') return answer({ workorder_id: 50 }, 201);
      if (url === '/api/customers') return answer([{ id: 7, name: 'Iron Gym' }]);
      if (url === '/api/products') return answer([{ sku: 'RACK', name: 'Power Rack', stock }]);
      if (String(url).startsWith('/api/users')) return answer([{ id: 'JO', name: 'Joe' }]);
      if (url === '/api/backorders?summary=1') return answer({ ready: true, waiting_by_sku: {} });
      return answer([]);
    });
    global.fetch = f;
    const { container } = render(<MemoryRouter><CreateWorkorderPage /></MemoryRouter>);
    const product = await screen.findByPlaceholderText('Search product...');
    fireEvent.focus(product);
    fireEvent.mouseDown(await screen.findByText(/RACK — Power Rack/));
    fireEvent.change(screen.getByPlaceholderText('Qty'), { target: { value: '1' } });
    return { f, container };
  }
  test('an out-of-stock product offers Backorder; ticking it stays ticked', async () => {
    await open(0);
    const tick = await screen.findByRole('checkbox', { name: 'Backorder 1 × RACK' });
    fireEvent.click(tick);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Backorder 1 × RACK' })).toBeChecked());
  });
  test('an in-stock product does not', async () => {
    await open(4);
    expect(screen.queryByRole('checkbox', { name: /Backorder/ })).not.toBeInTheDocument();
  });
});

describe('Items on backorder in the lists', () => {
  const items = [{ quantity: '1', product_name: 'Leg Curl', condition: 'New', backorder_qty: 1, status: 'Not in Workshop' }, { quantity: 2, product_name: 'Bench', condition: 'Reco', backorder_qty: 0, status: 'Not in Workshop' }];
  test('only the backordered item is purple, with no "[1 on backorder]" text', () => {
    const { container } = render(<p><WorkorderItemsText items={items} /></p>);
    expect(container).toHaveTextContent(/^1 × Leg Curl \(New\), 2 × Bench \(Reco\)$/);
    expect(screen.getByText('1 × Leg Curl (New)')).toHaveClass('text-purple-700');
    expect(container.querySelectorAll('.text-purple-700')).toHaveLength(1);
  });
  test('the automatic note shows only while something is on backorder', () => {
    const { container, rerender } = render(<BackorderNote items={items} />);
    expect(container).toHaveTextContent(/^Item\(s\) on backorder$/);
    rerender(<BackorderNote items={items} detail />);
    expect(container).toHaveTextContent('Item(s) on backorder: 1 × Leg Curl');
    rerender(<BackorderNote items={[items[1]]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Where the backordered items are expected from', () => {
  const from = (id, name, date, status = 'Confirmed', quantity = 1) => ({ collection_id: id, name, collection_date: date, status, quantity });
  const item = (name, expected, owed = 1) => ({ quantity: owed, product_name: name, backorder_qty: owed, status: 'Not in Workshop', backorder_expected: expected });
  const wyoming = from(9, 'Anytime Wyoming', '2027-01-04');
  const LONG = 'Snap Fitness Mount Gravatt East Relocation';

  test('the short note, for print too', () => {
    const text = (...e) => backorderNoteText([item('Leg Curl', e)]);
    expect(text(wyoming)).toBe('Item(s) on backorder (Anytime Wyoming - 4 Jan)');
    expect(text(from(9, 'Anytime Wyoming', null))).toBe('Item(s) on backorder (Anytime Wyoming - no date yet)');
    expect(text(from(9, 'Anytime Wyoming', '2026-12-20', 'Completed'))).toBe('Item(s) on backorder (Anytime Wyoming - arrived)');
    expect(text(wyoming, from(3, 'Bay Gym', null))).toBe('Item(s) on backorder (Anytime Wyoming - 4 Jan, +1 more)');
    expect(text(from(9, LONG, '2027-01-04'))).toBe('Item(s) on backorder (Snap Fitness Mount Gravatt Ea… - 4 Jan)');
    expect(text()).toBe('Item(s) on backorder');
    expect(backorderNoteText([])).toBe('');
  });
  test('several items: earliest collection first, one collection counted once', () => {
    const items = [item('Bench', [from(3, 'Bay Gym', '2027-02-01')]), item('Leg Curl', [wyoming]), item('Rower', [wyoming])];
    expect(backorderNoteText(items)).toBe('Item(s) on backorder (Anytime Wyoming - 4 Jan, +1 more)');
  });
  test('an Other item is never described as waiting for a collection', () => {
    render(<BackorderNote items={[item('Leg Curl', [wyoming]), { ...item('Custom rig'), is_custom: true }]} />);
    expect(screen.getByText(/^Item\(s\) on backorder/).title).not.toMatch(/No collection yet/);
  });
  test('the title has the full name, date, units and what no collection has', () => {
    render(<BackorderNote items={[item('Leg Curl', [from(9, LONG, '2027-01-04')], 3), item('Bench')]} />);
    expect(screen.getByText(/^Item\(s\) on backorder \(Snap/)).toHaveAttribute('title', `Expected from ${LONG} - 4 Jan 2027 (1 × Leg Curl). No collection yet for 2 × Leg Curl, 1 × Bench`);
  });
  test('the workorder page says it per item', () => {
    const { container } = render(<BackorderNote detail items={[item('Leg Curl', [wyoming], 1), item('Bench', undefined, 2)]} />);
    expect(container).toHaveTextContent(/^Item\(s\) on backorder: 1 × Leg Curl \(Anytime Wyoming - 4 Jan\), 2 × Bench$/);
    expect(screen.getByText(/Leg Curl/)).toHaveAttribute('title', 'Expected from Anytime Wyoming - 4 Jan 2027 (1 × Leg Curl)');
    expect(screen.getByText(/Bench/)).not.toHaveAttribute('title');
  });
  test('search finds the shown text and the full names behind it', () => {
    const text = backorderSearchText([item('Leg Curl', [wyoming, from(3, LONG, null)])]);
    expect(text).toContain('Item(s) on backorder (Anytime Wyoming - 4 Jan, +1 more)');
    expect(text).toContain(LONG);
    expect(backorderSearchText([{ product_name: 'Bench', quantity: 1 }])).toBe('');
  });
  test.each([['Delivery Operations', ActiveWorkordersPage], ['Workshop', WorkshopPage]])('%s list: shown, searchable and printed', async (_, Page) => {
    login(['sales']);
    const wo = (id, name, items) => ({ workorder_id: id, invoice_id: String(id), customer_name: name, date_created: '2026-12-20', status: 'Work Ordered', outstanding_balance: 0, technicians: [], items });
    const list = [wo(41, 'Iron Gym', [item('Leg Curl', [wyoming])]), wo(42, 'Bay Fitness', [{ quantity: 1, product_name: 'Bench', status: 'Not in Workshop' }])];
    global.fetch = jest.fn(async (url) => answer(/^\/api\/workorder(\?status|$)/.test(String(url)) ? list : []));
    render(<MemoryRouter><Page /></MemoryRouter>);
    expect((await screen.findAllByText('Item(s) on backorder (Anytime Wyoming - 4 Jan)')).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByPlaceholderText('Search'), { target: { value: 'wyoming' } });
    await waitFor(() => expect(screen.queryByText('Bay Fitness')).not.toBeInTheDocument());
    expect(screen.getAllByText('Iron Gym').length).toBeGreaterThan(0);
    const write = jest.fn();
    const open = jest.spyOn(window, 'open').mockReturnValue({ document: { open: jest.fn(), write, close: jest.fn() } });
    fireEvent.click(screen.getByRole('button', { name: /print/i }));
    expect(write.mock.calls[0][0]).toContain('Item(s) on backorder (Anytime Wyoming - 4 Jan)');
    open.mockRestore();
  });
});

describe('Putting an existing item on backorder', () => {
  test('ticks all units, or some of them', () => {
    const onChange = jest.fn();
    const { rerender } = render(<RaiseBackorder item={{ product_id: 'RACK', quantity: 3 }} stock={0} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Not in stock: backorder' }));
    expect(onChange).toHaveBeenLastCalledWith(3);
    rerender(<RaiseBackorder item={{ product_id: 'RACK', quantity: 3, raise_backorder: 3 }} stock={0} onChange={onChange} />);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'How many RACK to backorder' }), { target: { value: '9' } });
    expect(onChange).toHaveBeenLastCalledWith(3); // never more than the item has
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenLastCalledWith(0);
  });
  test('not offered while there is stock', () => {
    render(<RaiseBackorder item={{ product_id: 'RACK', quantity: 1 }} stock={2} onChange={jest.fn()} />);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByText(/2 more in stock/)).toBeInTheDocument();
  });
  test('only for an open, not-started, real product that was never backordered', () => {
    const it0 = { workorder_items_id: 1, product_id: 'RACK', status: 'Not in Workshop' };
    const wo = (status = 'Work Ordered', item = it0) => ({ status, items: [item] });
    expect(canRaiseBackorder(it0, wo())).toBe(true);
    expect(canRaiseBackorder(it0, wo('Completed'))).toBe(false);
    expect(canRaiseBackorder(it0, wo('Work Ordered', { ...it0, status: 'In Workshop' }))).toBe(false);
    for (const over of [{ status: 'In Workshop' }, { product_id: 'OTHER' }, { backordered_at: 'x' }]) expect(canRaiseBackorder({ ...it0, ...over }, wo())).toBe(false);
  });
});

describe('Other items on backorder (P63)', () => {
  const other = { workorder_items_id: 5, product_id: 'OTHER', is_custom: true, product_name: 'Custom rig', quantity: 3, status: 'Not in Workshop' };
  test('a new Other line can always be ticked, and says what happens next', () => {
    const onChange = jest.fn();
    const { rerender } = render(<BackorderTick row={{ is_custom: true, quantity: 1 }} summary={{ ready: true }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Backorder: not here yet' }));
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<BackorderTick row={{ is_custom: true, quantity: 1, backordered: true }} summary={{ ready: true }} onChange={onChange} />);
    expect(screen.getByText(/mark it as arrived on the workorder/)).toBeInTheDocument();
    expect(isBackordered({ is_custom: true, backordered: true, quantity: 1 }, undefined)).toBe(true);
    expect(isBackordered({ is_custom: true, quantity: 1 }, undefined)).toBe(false);
  });
  test('an existing one can be put on backorder, whatever the stock of the OTHER product says', () => {
    const wo = { status: 'Work Ordered', items: [other] };
    expect(canRaiseBackorder(other, wo)).toBe(true);
    expect(canRaiseBackorder({ ...other, backorder_qty: 1, backordered_at: 'x' }, wo)).toBe(false);
    expect(canRaiseBackorder({ ...other, backorder_qty: 0, backordered_at: 'x' }, wo)).toBe(true); // arrived, then ticked again
    render(<RaiseBackorder item={other} stock={99} onChange={jest.fn()} />);
    expect(screen.getByRole('checkbox', { name: 'Not here yet: backorder' })).toBeInTheDocument();
  });
  test('marking it as arrived, all or some', () => {
    const onChange = jest.fn();
    const { rerender } = render(<MarkArrived item={{ ...other, backorder_qty: 2 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mark as arrived' }));
    expect(onChange).toHaveBeenLastCalledWith(2);
    rerender(<MarkArrived item={{ ...other, backorder_qty: 2, arrived: 2 }} onChange={onChange} />);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'How many Custom rig arrived' }), { target: { value: '1' } });
    expect(onChange).toHaveBeenLastCalledWith(1);
  });
  test('the Backorders page says it is not tracked, with no place in line', async () => {
    login(['sales']);
    const row = { ...LIST.waiting[1], workorder_items_id: 9, sku: 'OTHER', is_custom: true, product_name: 'Custom rig', position: null, expected: [], supplier: null };
    global.fetch = jest.fn(async () => answer({ ready: true, waiting: [row], allocated: [{ ...LIST.allocated[0], sku: 'OTHER', is_custom: true, product_name: 'Custom rig', source: 'stock_edit', collection_id: null, lot_numbers: [] }] }));
    page();
    const waiting = within(await screen.findByRole('region', { name: /Waiting for stock \(1\)/ }));
    expect(waiting.getByText('Custom rig').closest('tr')).toHaveTextContent(/Other item.*Not tracked in stock/);
    expect(waiting.queryByText(/in line/)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Came in/ })).toHaveTextContent('Marked as arrived');
  });
});

test('display rules', () => {
  expect([shortfall({ stock: -3 }, 2), shortfall({ stock: '1' }, '3'), shortfall(null, 1)]).toEqual([2, 2, 0]);
  // two lines of one product: the first uses the one in stock, so the second is short
  expect(shortfall(afterRowsAbove({ sku: 'RACK', stock: 1 }, [{ product_id: 'RACK', quantity: '1' }]), 1)).toBe(1);
  expect(isBackordered({ backordered: true, quantity: 1 }, { stock: 1 })).toBe(false); // stock arrived: a stale tick is dropped
  expect([1, 2, 3, 4, 11, 12, 21, 112].map(placeText)).toEqual(['1st in line', '2nd in line', '3rd in line', '4th in line', '11th in line', '12th in line', '21st in line', '112th in line']);
  expect(sourceText({ source: 'stock_edit' })).toBe('Stock update');
  expect(filledText([{ quantity: 2, sku: 'RACK', invoice_id: '1041' }])).toBe('Backorders filled: 2 × RACK to invoice #1041');
  expect(filledText(undefined)).toBe('');
  expect(activityLine({ ts: 'T', event_type: 'BACKORDER_ALLOCATED', user_id: 'NK', notes_log: '1 × RACK came in' }).text).toBe('T   Backorder came in - NK: 1 × RACK came in');
});
