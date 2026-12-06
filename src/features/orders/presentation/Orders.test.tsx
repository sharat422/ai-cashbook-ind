/**
 * W1 on the phone. A salesman books an order on the beat from the products
 * list (not the catalogue, not their van); the godown's queue shows it by beat
 * with what's short and the fill rate; Deliver bills what went out (part is
 * fine) and Cancel sends nothing more.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {ApiError, NetworkError} from '@api/client';
import {useStockQueue} from '@features/stock/data/stockQueue';

import {BillScreen} from '@features/schemes/presentation/screens/BillScreen';
import type {Order, QueueBeat} from '../data/orders.remote';
import type {OrderDraft} from '../data/orderDrafts.remote';
import {EveningOrdersScreen} from './screens/EveningOrdersScreen';
import {OrderQueueScreen} from './screens/OrderQueueScreen';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
let mockRole = 'staff';
jest.mock('@features/auth/hooks', () => ({
  usePermissions: () => ({can: (p: string) => mockRole === 'owner' || p === 'entry.create'}),
}));
jest.mock('@/shared/hooks/useDebouncedValue', () => ({useDebouncedValue: <T,>(v: T) => v}));
jest.mock('@components/ui/Skeleton', () => ({Skeleton: () => null}));
const mockCatalogue = jest.fn();
jest.mock('@features/items/data/item.remote', () => ({itemRemote: {list: (...a: unknown[]) => mockCatalogue(...a)}}));
jest.mock('@features/stock/presentation/hooks', () => ({
  STOCK_KEY: 'stock',
  useStockLevels: () => ({data: {items: [], vans: [{vanId: 'v1', userId: 'u-ravi', name: 'Van 1', registration: null, staffName: 'Ravi'}]}}),
  useVanStock: () => ({data: []}), // nothing in the van yet: booking doesn't need it
}));
jest.mock('@features/schemes/data/schemes.remote', () => ({
  isOverLimit: jest.requireActual('@features/schemes/data/schemes.remote').isOverLimit,
  schemesRemote: {
    preview: async (i: {lines: {itemId: string; quantity: string}[]}) => ({
      lines: i.lines.map(l => ({itemId: l.itemId, name: 'Soap', unit: 'pcs', quantity: l.quantity, rate: '100.00',
        rateChanged: false, amount: (100 * Number(l.quantity)).toFixed(2), scheme: null, notApplied: []})),
      subtotal: '1000.00', discount: '0.00', total: '1000.00'}),
  },
}));

const order = (o: Partial<Order> = {}): Order => ({
  id: 'o1', status: 'booked', customerId: 'c1', customerName: 'Gupta Stores', beatId: 'b1', beatName: 'North',
  createdBy: 'u-ravi', createdByName: 'Ravi', vanUserId: null, vanUserName: null, orderedOn: '2026-12-05',
  orderedAt: '2026-12-05T09:00:00+05:30', fillRate: '0', bills: [],
  lines: [{id: 'l1', itemId: 'soap', name: 'Soap', unit: 'pcs', ordered: '10.000', delivered: '0.000',
    remaining: '10.000', short: '4.000', schemeName: null, rate: null, price: '100.00'}], ...o});
const mockApi = {
  book: jest.fn(async (..._a: unknown[]) => order()),
  items: jest.fn(async (..._a: unknown[]) => ({items: [{id: 'soap', name: 'Soap', type: 'product', unit: 'pcs', salePrice: 100}],
    nextCursor: null, total: 1})),
  queue: jest.fn(async () => ({date: '2026-12-05', beats: [] as QueueBeat[]})),
  fillRate: jest.fn(async (..._a: unknown[]) => ({from: '', to: '', byBeatDay: [], bySalesmanWeek: []})),
  bill: jest.fn(async (..._a: unknown[]) => ({order: order({status: 'part_billed'}),
    bill: {id: 'bill1', billNumber: 'B-26-27-7', total: '600.00'}})),
  cancel: jest.fn(async (..._a: unknown[]) => order({status: 'cancelled'})),
  load: jest.fn(async (..._a: unknown[]) => order({status: 'loaded'})),
  setRates: jest.fn(async (..._a: unknown[]) => order()),
};
jest.mock('@features/orders/data/orders.remote', () => ({
  ordersRemote: {
    book: (...a: unknown[]) => mockApi.book(...a), items: (...a: unknown[]) => mockApi.items(...a),
    queue: () => mockApi.queue(), fillRate: (...a: unknown[]) => mockApi.fillRate(...a),
    bill: (...a: unknown[]) => mockApi.bill(...a), cancel: (...a: unknown[]) => mockApi.cancel(...a),
    load: (...a: unknown[]) => mockApi.load(...a), setRates: (...a: unknown[]) => mockApi.setRates(...a),
  },
}));
const draft = (o: Partial<OrderDraft> = {}): OrderDraft => ({
  id: 'd1', status: 'new', message: '10 Maggi, 5 Aata', phone: '9876543210', receivedAt: '2026-12-04T20:45:00+05:30',
  customerId: 'c1', customerName: 'Gupta Stores', ignoreReason: null, note: null, orderId: null, orderStatus: null,
  createdByName: 'Ravi', ...o});
const mockDrafts = {
  list: jest.fn(async (..._a: unknown[]) => [] as OrderDraft[]),
  add: jest.fn(async (..._a: unknown[]) => draft()),
  match: jest.fn(async (..._a: unknown[]) => draft()),
  convert: jest.fn(async (..._a: unknown[]) => ({draft: draft({status: 'converted'}), order: order()})),
  ignore: jest.fn(async (..._a: unknown[]) => draft({status: 'ignored', ignoreReason: 'duplicate'})),
};
jest.mock('@features/orders/data/orderDrafts.remote', () => ({
  IGNORE_REASONS: ['duplicate', 'cancelled', 'unclear'],
  orderDraftsRemote: {
    list: (...a: unknown[]) => mockDrafts.list(...a), add: (...a: unknown[]) => mockDrafts.add(...a),
    match: (...a: unknown[]) => mockDrafts.match(...a), convert: (...a: unknown[]) => mockDrafts.convert(...a),
    ignore: (...a: unknown[]) => mockDrafts.ignore(...a),
  },
}));
jest.mock('@features/customers/presentation/hooks/useCustomers', () => ({
  useCustomers: (search: string) => ({items: search ? [{id: 'c9', fullName: 'New Shop', mobile: '9123456780'}] : []}),
}));

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const press = (r: ReactTestRenderer, tid: string) =>
  r.root.findAll(n => n.props.testID === tid && typeof n.props.onPress === 'function')[0].props.onPress();
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');

async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity}, mutations: {gcTime: Infinity}}})}>{el}</QueryClientProvider>);
  });
  await settle();
  return r;
}

beforeEach(() => jest.clearAllMocks());

test('a salesman books on the beat from the products list; nothing about stock or rate is sent', async () => {
  mockRole = 'staff';
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const goBack = jest.fn();
  const r = await render(<BillScreen navigation={{goBack} as any}
    route={{params: {customer: {id: 'c1', fullName: 'Gupta Stores'}, beatId: 'b1', book: true}} as any} />);
  expect(words(r)).toContain('Book an order');
  await act(async () => { press(r, 'bill-item-picker'); });
  await settle();
  expect(mockApi.items).toHaveBeenCalled();
  expect(mockCatalogue).not.toHaveBeenCalled(); // staff never load the catalogue (it has purchase prices)
  await act(async () => { press(r, 'bill-item-picker-item-soap'); });
  await act(async () => {
    r.root.findAll(n => n.props.testID === 'bill-line-soap')[0]
      .findAll(n => n.props.placeholder && n.props.onChangeText)[0].props.onChangeText('10');
  });
  await settle();
  await act(async () => { press(r, 'bill-save'); });
  await settle();
  expect(mockApi.book).toHaveBeenCalledWith(expect.objectContaining({
    customerId: 'c1', beatId: 'b1', lines: [{itemId: 'soap', quantity: '10'}]}));
  expect(alert.mock.calls[0][0]).toBe('Order booked');
  expect(alert.mock.calls[0][1]).toContain('Short in stock right now: Soap 4');
  expect(goBack).toHaveBeenCalled();
  act(() => r.unmount());
});

test('the queue by beat: fill rate and short; deliver 6 of 10, then cancel the rest', async () => {
  mockRole = 'owner';
  mockApi.queue.mockResolvedValue({date: '2026-12-05', beats: [{beatId: 'b1', beatName: 'North', fillRateToday: '60',
    orders: [order()], totals: [{itemId: 'soap', name: 'Soap', unit: 'pcs', remaining: '10.000', short: '4.000'}]}]});
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const r = await render(<OrderQueueScreen />);
  const seen = words(r);
  expect(seen).toContain('North');
  expect(seen).toContain('Fill rate today: 60%');
  expect(seen).toContain('Gupta Stores');
  expect(seen).toContain('4 short');

  await act(async () => { press(r, 'deliver-o1'); });
  const qty = r.root.findAll(n => n.props.testID === 'deliver-qty-soap' && n.props.onChangeText)[0];
  expect(qty.props.value).toBe('10'); // all that's left, to start with
  await act(async () => { qty.props.onChangeText('6'); });
  await act(async () => { press(r, 'deliver-save'); });
  await settle();
  expect(mockApi.bill).toHaveBeenCalledWith('o1', expect.stringMatching(/^bill_/), [{itemId: 'soap', quantity: '6'}], false);
  expect(alert).toHaveBeenCalledWith('Bill B-26-27-7 saved', expect.any(String));

  await act(async () => { press(r, 'cancel-o1'); });
  const buttons = alert.mock.calls[alert.mock.calls.length - 1][2] as {text: string; onPress?: () => void}[];
  await act(async () => { buttons.find(b => b.onPress)!.onPress!(); });
  await settle();
  expect(mockApi.cancel).toHaveBeenCalledWith('o1');
  act(() => r.unmount());
});

test('with no signal the order waits on the phone, then reaches the queue', async () => {
  mockRole = 'staff';
  useStockQueue.setState({pending: [], conflicts: []});
  mockApi.book.mockRejectedValueOnce(new NetworkError());
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const r = await render(<BillScreen navigation={{goBack: jest.fn()} as any}
    route={{params: {customer: {id: 'c1', fullName: 'Gupta Stores'}, beatId: 'b1', book: true}} as any} />);
  await act(async () => { press(r, 'bill-item-picker'); });
  await settle();
  await act(async () => { press(r, 'bill-item-picker-item-soap'); });
  await act(async () => {
    r.root.findAll(n => n.props.testID === 'bill-line-soap')[0]
      .findAll(n => n.props.placeholder && n.props.onChangeText)[0].props.onChangeText('10');
  });
  await settle();
  await act(async () => { press(r, 'bill-save'); });
  await settle();
  const [queued] = useStockQueue.getState().pending;
  expect(queued).toMatchObject({op: 'order', itemName: 'Gupta Stores',
    input: {customerId: 'c1', beatId: 'b1', lines: [{itemId: 'soap', quantity: '10'}]}});
  expect(queued.op === 'order' && queued.input.orderedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(alert).toHaveBeenCalledWith('Saved on this phone', expect.stringContaining("Gupta Stores's order"));
  act(() => r.unmount());
});

test("the owner agrees a rate on the queue; the order's bill will use it", async () => {
  mockRole = 'owner';
  mockApi.queue.mockResolvedValue({date: '2026-12-05', beats: [{beatId: 'b1', beatName: 'North', fillRateToday: '0',
    orders: [order()], totals: []}]});
  const r = await render(<OrderQueueScreen />);
  await act(async () => { press(r, 'rates-o1'); });
  const box = r.root.findAll(n => n.props.testID === 'rate-soap' && n.props.onChangeText)[0];
  expect(box.props.value).toBe('100.00'); // starts at the item's price
  await act(async () => { box.props.onChangeText('95'); });
  await act(async () => { press(r, 'rates-save'); });
  await settle();
  expect(mockApi.setRates).toHaveBeenCalledWith('o1', [{itemId: 'soap', rate: '95'}]);
  act(() => r.unmount());
});

test('W6: a pasted WhatsApp order is matched by phone, made into an order, or ignored with a reason', async () => {
  mockRole = 'staff';
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockDrafts.list.mockResolvedValue([draft(), draft({id: 'd2', phone: '9000000001', customerId: null, customerName: null})]);
  const navigate = jest.fn();
  const r = await render(<EveningOrdersScreen navigation={{navigate} as any} route={{} as any} />);
  expect(mockDrafts.list).toHaveBeenCalledWith('new');
  const seen = words(r);
  expect(seen).toContain('10 Maggi, 5 Aata');
  expect(seen).toContain('Gupta Stores');
  expect(seen).toContain('Unknown — match it');

  // Paste: the message and the sender's number go to the inbox, nothing else.
  const box = (tid: string) => r.root.findAll(n => n.props.testID === tid && n.props.onChangeText)[0];
  await act(async () => { box('draft-message').props.onChangeText('10 Maggi, 5 Aata'); });
  await act(async () => { box('draft-phone').props.onChangeText('+91 98765-43210'); });
  await act(async () => { press(r, 'draft-add'); });
  await settle();
  expect(mockDrafts.add.mock.calls[0][0]).toEqual({clientId: expect.stringMatching(/^bill_/), message: '10 Maggi, 5 Aata',
    phone: '+91 98765-43210'});
  expect(alert).not.toHaveBeenCalled(); // matched by phone: no "match it by hand"

  // Matched: Make order opens the order screen for that retailer, tied to the message.
  await act(async () => { press(r, 'make-order-d1'); });
  expect(navigate).toHaveBeenCalledWith('Bill', {customer: {id: 'c1', fullName: 'Gupta Stores'}, book: true, draftId: 'd1'});
  expect(r.root.findAll(n => n.props.testID === 'make-order-d2')).toEqual([]); // unknown: match it first

  // Unknown: match it by hand.
  await act(async () => { press(r, 'match-open-d2'); });
  await act(async () => { press(r, 'match-d2-c9'); });
  await settle();
  expect(mockDrafts.match.mock.calls[0].slice(0, 2)).toEqual(['d2', 'c9']);

  // Ignore needs a reason.
  await act(async () => { press(r, 'ignore-open-d1'); });
  expect(r.root.findAll(n => n.props.testID === 'ignore-save-d1' && n.props.onPress)[0].props.disabled).toBe(true);
  await act(async () => { press(r, 'ignore-reason-duplicate'); });
  await act(async () => { press(r, 'ignore-save-d1'); });
  await settle();
  expect(mockDrafts.ignore.mock.calls[0].slice(0, 3)).toEqual(['d1', 'duplicate', undefined]);
  act(() => r.unmount());
});

test('W6: making the order from a message converts the draft (not a plain booking) and never queues offline', async () => {
  mockRole = 'staff';
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const goBack = jest.fn();
  const r = await render(<BillScreen navigation={{goBack} as any}
    route={{params: {customer: {id: 'c1', fullName: 'Gupta Stores'}, book: true, draftId: 'd1'}} as any} />);
  await act(async () => { press(r, 'bill-item-picker'); });
  await settle();
  await act(async () => { press(r, 'bill-item-picker-item-soap'); });
  await act(async () => {
    r.root.findAll(n => n.props.testID === 'bill-line-soap')[0]
      .findAll(n => n.props.placeholder && n.props.onChangeText)[0].props.onChangeText('10');
  });
  await settle();
  await act(async () => { press(r, 'bill-save'); });
  await settle();
  expect(mockDrafts.convert.mock.calls[0][0]).toBe('d1');
  expect(mockDrafts.convert.mock.calls[0][1]).toMatchObject({customerId: 'c1', lines: [{itemId: 'soap', quantity: '10'}]});
  expect(mockApi.book).not.toHaveBeenCalled();
  expect(alert.mock.calls[0][0]).toBe('Order booked');
  expect(goBack).toHaveBeenCalled();

  // No signal: it's not saved on the phone; the person is told to try again online.
  useStockQueue.setState({pending: [], conflicts: []});
  mockDrafts.convert.mockRejectedValueOnce(new NetworkError());
  await act(async () => { press(r, 'bill-save'); });
  await settle();
  expect(useStockQueue.getState().pending).toEqual([]);
  expect(alert).toHaveBeenLastCalledWith('Could not save', expect.stringContaining('needs a signal'));
  act(() => r.unmount());
});

test("W6: the morning queue shows the order came from WhatsApp, with the retailer's message", async () => {
  mockRole = 'owner';
  mockApi.queue.mockResolvedValue({date: '2026-12-05', beats: [{beatId: 'b1', beatName: 'North', fillRateToday: '0',
    orders: [order({whatsapp: {draftId: 'd1', receivedAt: '2026-12-04T20:45:00+05:30', message: '10 Maggi, 5 Aata'}}),
      order({id: 'o2'})], totals: []}]});
  const r = await render(<OrderQueueScreen />);
  expect(r.root.findAll(n => n.props.testID === 'wa-o1').length).toBeGreaterThan(0);
  expect(r.root.findAll(n => n.props.testID === 'wa-o2')).toEqual([]); // booked on the beat: no WhatsApp line
  expect(words(r)).toContain('10 Maggi, 5 Aata');
  act(() => r.unmount());
});

test('M1: delivering an order over the credit limit — the owner confirms and the bill is acknowledged', async () => {
  mockRole = 'owner';
  mockApi.queue.mockResolvedValue({date: '2026-12-05', beats: [{beatId: 'b1', beatName: 'North', fillRateToday: '0',
    orders: [order()], totals: []}]});
  mockApi.bill.mockRejectedValueOnce(new ApiError(409, 'This bill takes Gupta Stores over their credit limit by ₹1,000 …',
    '', 'over_credit_limit', {over: '₹1,000'}));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const r = await render(<OrderQueueScreen />);
  await act(async () => { press(r, 'deliver-o1'); });
  await act(async () => { press(r, 'deliver-save'); });
  await settle();
  expect(alert.mock.calls[0][0]).toBe('Over the credit limit');
  const buttons = alert.mock.calls[0][2] as {text: string; onPress?: () => void}[];
  await act(async () => { buttons.find(b => b.text === 'Save anyway')!.onPress!(); });
  await settle();
  expect(mockApi.bill.mock.calls[0][3]).toBe(false);
  expect(mockApi.bill.mock.calls[1]).toEqual(['o1', mockApi.bill.mock.calls[0][1], [{itemId: 'soap', quantity: '10'}], true]);
  act(() => r.unmount());
});
