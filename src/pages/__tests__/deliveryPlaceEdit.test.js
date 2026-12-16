// P48 (owner approved 16 Dec 2026): see and correct the delivery postcode after creation — on To Be Booked
// (postcode next to the suburb, "Edit place" dialog) and on the workorder edit screen. Same picker as
// Create Workorder (P41); free text still allowed with a note; the server refuses a mismatch.
import React, { useState } from 'react';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import DeliveryPlaceEditor, { DeliveryPlaceDialog, placeLabel, placeChanged } from '../../components/DeliveryPlaceEditor';
import WorkorderDetailPage from '../delivery_operations/workorder/[id]';
import ToBeBookedPage from '../delivery_operations/to-be-booked';

jest.mock('react-hot-toast', () => {
  const t = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn(), loading: jest.fn(() => 'id'), dismiss: jest.fn() });
  return { __esModule: true, default: t, toast: t, Toaster: () => null };
});

const MATCHES = [
  { postcode: '2795', state: 'NSW', zone_name: 'NSW Regional', mode: 'guide', localities: 'Bathurst, Kelso' },
  { postcode: '3025', state: 'VIC', zone_name: 'Melbourne Metro', mode: 'fixed', localities: 'Altona East, Altona North' },
];
const zones = (u) => {
  const q = decodeURIComponent(u.split('q=')[1] || '').toLowerCase();
  return MATCHES.filter((m) => m.postcode.startsWith(q) || m.localities.toLowerCase().includes(q));
};
function login(roles = ['admin']) {
  const b64 = (o) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  localStorage.setItem('token', `${b64({ alg: 'none' })}.${b64({ id: 'GA', roles })}.sig`);
  localStorage.setItem('user', JSON.stringify({ id: 'GA', name: 'GA', access: roles[0], roles }));
}
let uuid = 0;
beforeAll(() => { if (!global.crypto) global.crypto = { randomUUID: () => `row-${++uuid}` }; });
beforeEach(() => localStorage.clear());

describe('helpers', () => {
  test('placeLabel shows the postcode next to the suburb', () => {
    expect(placeLabel('Bathurst', '2795')).toBe('Bathurst 2795');
    expect(placeLabel('Bathurst', null)).toBe('Bathurst');
    expect(placeLabel('', '')).toBe('—');
  });
  test('placeChanged compares suburb, state and postcode', () => {
    const a = { suburb: 'Bathurst', state: 'NSW', postcode: '2795' };
    expect(placeChanged(a, { ...a })).toBe(false);
    expect(placeChanged(a, { ...a, postcode: null })).toBe(true);
    expect(placeChanged(a, { ...a, suburb: 'Kelso' })).toBe(true);
  });
});

function Harness({ initial, onValue }) {
  const [v, setV] = useState(initial);
  return <DeliveryPlaceEditor value={v} onChange={(n) => { setV(n); onValue?.(n); }} idPrefix="t" />;
}

describe('DeliveryPlaceEditor', () => {
  beforeEach(() => {
    global.fetch = jest.fn(async (url) => ({ ok: true, status: 200, json: async () => ({ matches: zones(String(url)) }) }));
  });

  test('typing a suburb and picking fills state + postcode', async () => {
    const onValue = jest.fn();
    render(<Harness initial={{ suburb: '', state: '', postcode: null }} onValue={onValue} />);
    const sub = screen.getByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Kels' } });
    const list = await screen.findByRole('listbox', { name: 'Suburbs matching' });
    fireEvent.mouseDown(within(list).getByRole('option', { name: 'Kelso NSW 2795' }));
    expect(onValue).toHaveBeenLastCalledWith({ suburb: 'Kelso', state: 'NSW', postcode: '2795' });
    expect(screen.getByLabelText('Delivery State').value).toBe('NSW');
    expect(screen.getByTestId('t-postcode')).toHaveTextContent('2795');
  });

  test('a hand edit drops the postcode, and a suburb not in the list gets the note (still allowed)', async () => {
    const onValue = jest.fn();
    render(<Harness initial={{ suburb: 'Bathurst', state: 'NSW', postcode: '2795' }} onValue={onValue} />);
    expect(screen.getByTestId('t-postcode')).toHaveTextContent('2795');
    const sub = screen.getByLabelText('Delivery Suburb');
    fireEvent.change(sub, { target: { value: 'Bathhurst' } });
    expect(onValue).toHaveBeenLastCalledWith({ suburb: 'Bathhurst', state: 'NSW', postcode: null });
    expect(screen.getByTestId('t-postcode')).toHaveTextContent('not set');
    fireEvent.blur(sub);
    expect(await screen.findByText(/not in the postcode list/i)).toBeInTheDocument();
  });

  test('changing the state by hand drops the postcode too', () => {
    const onValue = jest.fn();
    render(<Harness initial={{ suburb: 'Bathurst', state: 'NSW', postcode: '2795' }} onValue={onValue} />);
    fireEvent.change(screen.getByLabelText('Delivery State'), { target: { value: 'VIC' } });
    expect(onValue).toHaveBeenLastCalledWith({ suburb: 'Bathurst', state: 'VIC', postcode: null });
  });

  test('a stored "Customer Collect" state stays selectable', () => {
    render(<Harness initial={{ suburb: '', state: 'Customer Collect', postcode: null }} />);
    expect(screen.getByLabelText('Delivery State').value).toBe('Customer Collect');
  });
});

describe('DeliveryPlaceDialog', () => {
  beforeEach(() => {
    global.fetch = jest.fn(async (url) => ({ ok: true, status: 200, json: async () => ({ matches: zones(String(url)) }) }));
  });
  const initial = { suburb: 'Bathurst', state: 'NSW', postcode: '2795' };

  test('Save is disabled until something changes, then sends the picked place', async () => {
    const onSave = jest.fn(async () => {});
    render(<DeliveryPlaceDialog initial={initial} onSave={onSave} onClose={jest.fn()} />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    const sub = screen.getByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Altona N' } });
    fireEvent.mouseDown(within(await screen.findByRole('listbox', { name: 'Suburbs matching' })).getByRole('option', { name: 'Altona North VIC 3025' }));
    await act(async () => { fireEvent.click(save); });
    expect(onSave).toHaveBeenCalledWith({ suburb: 'Altona North', state: 'VIC', postcode: '3025' });
  });

  test('Escape closes the suggestions first, then the dialog', async () => {
    const onClose = jest.fn();
    render(<DeliveryPlaceDialog initial={initial} onSave={jest.fn()} onClose={onClose} />);
    const sub = screen.getByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Kels' } });
    await screen.findByRole('listbox', { name: 'Suburbs matching' });
    fireEvent.keyDown(sub, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Suburbs matching' })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(sub, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  test('review M3: focus moves into the dialog and back to the opener on close', () => {
    function Opener() {
      const [open, setOpen] = useState(false);
      return (<>
        <button type="button" onClick={() => setOpen(true)}>Edit place</button>
        {open && <DeliveryPlaceDialog initial={initial} onSave={jest.fn()} onClose={() => setOpen(false)} />}
      </>);
    }
    render(<Opener />);
    const btn = screen.getByRole('button', { name: 'Edit place' });
    btn.focus();
    fireEvent.click(btn);
    expect(document.activeElement).toBe(screen.getByLabelText('Delivery Suburb'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(btn);
  });

  test('Cancel closes without saving', () => {
    const onSave = jest.fn(); const onClose = jest.fn();
    render(<DeliveryPlaceDialog initial={initial} onSave={onSave} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });
});

const WO = {
  workorder_id: 41, invoice_id: '19422', customer_id: 7, customer_name: 'Dana Customer', salesperson: 'GA',
  status: 'Work Ordered', delivery_suburb: 'Bathurst', delivery_state: 'NSW', delivery_postcode: '2795', estimated_completion: '2026-10-24',
  date_created: '2026-10-01T00:00:00.000Z', notes: '', important_flag: false,
  outstanding_balance: '0', delivery_charged: '0', delivery_type: 'Standard',
  items: [{ workorder_items_id: 2001, product_id: 'LF-95X', product_name: 'Life Fitness 95X', quantity: 1, condition: 'Reco', technician_id: 'ED', status: 'In Workshop', item_sn: 'SN1', is_custom: false }],
  activity: [],
};

describe('workorder edit screen', () => {
  let wo;
  beforeEach(() => {
    wo = { ...WO };
    global.fetch = jest.fn(async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('resource=zones')) return { ok: true, status: 200, json: async () => ({ matches: zones(u) }) };
      if (u.startsWith('/api/workorder?id=') && opts.method === 'PUT') return { ok: true, status: 200, json: async () => wo };
      let body = [];
      if (u.startsWith('/api/workorder?id=')) body = wo;
      else if (u.startsWith('/api/users')) body = [{ id: 'ED', name: 'Eden' }];
      return { ok: true, status: 200, json: async () => body };
    });
  });
  const openPage = () => render(
    <MemoryRouter initialEntries={['/delivery_operations/workorder/41']}>
      <Routes><Route path="/delivery_operations/workorder/:id" element={<WorkorderDetailPage />} /></Routes>
    </MemoryRouter>,
  );
  const putBody = () => {
    const put = global.fetch.mock.calls.find(([, o]) => o && o.method === 'PUT');
    return put ? JSON.parse(put[1].body) : null;
  };

  test('shows suburb, state and postcode', async () => {
    login(); openPage();
    expect(await screen.findByLabelText('Delivery Suburb')).toHaveValue('Bathurst');
    expect(screen.getByLabelText('Delivery State').value).toBe('NSW');
    expect(screen.getByTestId('wo-place-postcode')).toHaveTextContent('2795');
  });

  test('an ordinary save never sends the place', async () => {
    login(); openPage();
    await screen.findByLabelText('Delivery Suburb');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save$/i })); });
    await waitFor(() => expect(putBody()).not.toBeNull());
    expect(putBody()).not.toHaveProperty('delivery_suburb');
    expect(putBody()).not.toHaveProperty('delivery_postcode');
  });

  test('a corrected place is sent with its postcode', async () => {
    login(); openPage();
    const sub = await screen.findByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Kels' } });
    fireEvent.mouseDown(within(await screen.findByRole('listbox', { name: 'Suburbs matching' })).getByRole('option', { name: 'Kelso NSW 2795' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save$/i })); });
    await waitFor(() => expect(putBody()).not.toBeNull());
    expect(putBody()).toEqual(expect.objectContaining({ delivery_suburb: 'Kelso', delivery_state: 'NSW', delivery_postcode: '2795' }));
  });

  test('free text is sent with no postcode', async () => {
    login(); openPage();
    const sub = await screen.findByLabelText('Delivery Suburb');
    fireEvent.change(sub, { target: { value: 'Bathhurst' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save$/i })); });
    await waitFor(() => expect(putBody()).not.toBeNull());
    expect(putBody()).toEqual(expect.objectContaining({ delivery_suburb: 'Bathhurst', delivery_postcode: null }));
  });

  test('before database update 0024 (no postcode on the record) no postcode is shown or sent', async () => {
    const { delivery_postcode, ...old } = WO;
    wo = old;
    login(); openPage();
    const sub = await screen.findByLabelText('Delivery Suburb');
    expect(screen.queryByTestId('wo-place-postcode')).not.toBeInTheDocument();
    fireEvent.change(sub, { target: { value: 'Kelso' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^save$/i })); });
    await waitFor(() => expect(putBody()).not.toBeNull());
    expect(putBody()).toEqual(expect.objectContaining({ delivery_suburb: 'Kelso' }));
    expect(putBody()).not.toHaveProperty('delivery_postcode');
  });
});

describe('To Be Booked', () => {
  const ROW = {
    delivery_id: 5, invoice_id: '19422', customer_id: 7, customer_name: 'Dana Customer', delivery_suburb: 'Bathurst',
    delivery_state: 'NSW', postcode: '2795', delivery_status: 'To Be Booked', workorder_id: 41, items_text: '1 × Bike',
    outstanding_balance: 0, delivery_charged: 0, delivery_quoted: 0, delivery_type: 'Standard', removalist_id: null,
  };
  beforeEach(() => {
    global.fetch = jest.fn(async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('resource=zones')) return { ok: true, status: 200, json: async () => ({ matches: zones(u) }) };
      if (u.startsWith('/api/delivery?id=5') && opts.method === 'PUT') return { ok: true, status: 200, json: async () => ({}) };
      if (u.startsWith('/api/delivery')) return { ok: true, status: 200, json: async () => [ROW] };
      return { ok: true, status: 200, json: async () => [] };
    });
  });
  const openPage = () => render(<MemoryRouter initialEntries={['/delivery_operations/to-be-booked']}><ToBeBookedPage /></MemoryRouter>);

  test('the postcode shows next to the suburb, and Edit place saves the corrected place', async () => {
    login(['superadmin']); openPage();
    expect(await screen.findByText('2795')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /correct the delivery place for 19422/i }));
    const dialog = await screen.findByRole('dialog');
    const sub = within(dialog).getByLabelText('Delivery Suburb');
    fireEvent.focus(sub);
    fireEvent.change(sub, { target: { value: 'Kels' } });
    fireEvent.mouseDown(within(await screen.findByRole('listbox', { name: 'Suburbs matching' })).getByRole('option', { name: 'Kelso NSW 2795' }));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    const put = global.fetch.mock.calls.find(([u, o]) => String(u).startsWith('/api/delivery?id=5') && o?.method === 'PUT');
    expect(JSON.parse(put[1].body)).toEqual(expect.objectContaining({ delivery_suburb: 'Kelso', delivery_state: 'NSW', postcode: '2795' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('Kelso')).toBeInTheDocument();
  });

  test('a refused save keeps the dialog open', async () => {
    global.fetch.mockImplementation(async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('resource=zones')) return { ok: true, status: 200, json: async () => ({ matches: zones(u) }) };
      if (u.startsWith('/api/delivery?id=5') && opts.method === 'PUT') return { ok: false, status: 400, json: async () => ({ error: "Postcode 2795 doesn't cover Orange" }) };
      if (u.startsWith('/api/delivery')) return { ok: true, status: 200, json: async () => [ROW] };
      return { ok: true, status: 200, json: async () => [] };
    });
    login(['superadmin']); openPage();
    fireEvent.click(await screen.findByRole('button', { name: /correct the delivery place for 19422/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Delivery Suburb'), { target: { value: 'Orange' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Save' })); });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
