/** M1 on the phone: before saving, the bill shows the retailer's credit limit,
 *  what they owe, this bill and what's left. Over the limit, the owner confirms
 *  and the bill goes with acknowledgeOverLimit; staff can't save it. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {ApiError} from '@api/client';
import type {CreditPosition} from '@features/schemes/data/schemes.remote';
import {BillScreen} from './BillScreen';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
let mockOwner = true;
jest.mock('@features/auth/hooks', () => ({usePermissions: () => ({can: (p: string) => mockOwner || p === 'entry.create'})}));
jest.mock('@/shared/hooks/useDebouncedValue', () => ({useDebouncedValue: <T,>(v: T) => v}));
jest.mock('@components/form', () => ({...jest.requireActual('@components/form'), DateField: () => null}));
jest.mock('@features/items/data/item.remote', () => ({
  itemRemote: {list: async () => ({items: [{id: 'soap', name: 'Soap', type: 'product', unit: 'pcs', salePrice: 1000}],
    nextCursor: null, total: 1})},
}));
jest.mock('@features/orders/data/orders.remote', () => ({
  ordersRemote: {items: async () => ({items: [{id: 'soap', name: 'Soap', type: 'product', unit: 'pcs', salePrice: 1000}],
    nextCursor: null, total: 1})},
}));
jest.mock('@features/stock/presentation/hooks', () => ({
  STOCK_KEY: 'stock',
  useStockLevels: () => ({data: {items: [], vans: []}}),
  useVanStock: () => ({data: [{id: 'soap', name: 'Soap', unit: 'pcs', salePrice: 1000, quantity: '50.000'}]}),
}));
let mockCredit: CreditPosition | null = null;
const OVER: CreditPosition = {limit: '10000.00', outstanding: '9000.00', bill: '2000.00', remaining: '-1000.00',
  overBy: '1000.00'};
const mockCreate = jest.fn(async (..._a: unknown[]) => ({id: 'b1', billNumber: 'B-1', total: '2000.00'}));
jest.mock('@features/schemes/data/schemes.remote', () => ({
  ...jest.requireActual('@features/schemes/data/schemes.remote'),
  schemesRemote: {
    preview: async (i: {lines: {itemId: string; quantity: string}[]}) => {
      const total = (1000 * Number(i.lines[0]?.quantity ?? 0)).toFixed(2);
      return {lines: i.lines.map(l => ({itemId: l.itemId, name: 'Soap', unit: 'pcs', quantity: l.quantity, rate: '1000.00',
        rateChanged: false, amount: total, scheme: null, notApplied: []})), subtotal: total, discount: '0.00', total,
        credit: mockCredit};
    },
    createBill: (...a: unknown[]) => mockCreate(...a),
  },
}));

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const press = (r: ReactTestRenderer, tid: string) =>
  r.root.findAll(n => n.props.testID === tid && typeof n.props.onPress === 'function')[0].props.onPress();
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');

async function billTwoSoap(): Promise<ReactTestRenderer> {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity},
      mutations: {gcTime: Infinity}}})}>
      <BillScreen navigation={{goBack: jest.fn()} as any} route={{params: {customer: {id: 'c1', fullName: 'Gupta Stores'}}} as any} />
    </QueryClientProvider>);
  });
  await settle();
  if (mockOwner) {
    await act(async () => { press(r, 'bill-item-picker'); });
    await settle();
    await act(async () => { press(r, 'bill-item-picker-item-soap'); });
  } else { // staff: what's in their van
    await act(async () => { r.root.findAll(n => Array.isArray(n.props.options) && n.props.onSelect)[0].props.onSelect('Soap'); });
  }
  await act(async () => {
    r.root.findAll(n => n.props.testID === 'bill-line-soap')[0].findAll(n => n.props.placeholder && n.props.onChangeText)[0]
      .props.onChangeText('2');
  });
  await settle();
  return r;
}
const saveButton = (r: ReactTestRenderer) => r.root.findAll(n => n.props.testID === 'bill-save' && n.props.onPress)[0];
const lastButtons = () => {
  const calls = (Alert.alert as jest.Mock).mock.calls;
  return calls[calls.length - 1][2] as {text: string; onPress?: () => void}[];
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

test('the owner sees limit, owed, this bill and what is left; over it, confirms and the bill is acknowledged', async () => {
  mockOwner = true;
  mockCredit = OVER;
  const r = await billTwoSoap();
  const seen = words(r);
  for (const s of ['Credit limit', '₹10,000.00', 'Owed now', '₹9,000.00', 'This bill', '₹2,000.00', 'Remaining', '−₹1,000.00',
    'Over the credit limit by ₹1,000.00. You can still save it; the bill is marked.']) {
    expect(seen).toContain(s);
  }
  await act(async () => { saveButton(r).props.onPress(); });
  await settle();
  expect(mockCreate).not.toHaveBeenCalled(); // asked first
  expect((Alert.alert as jest.Mock).mock.calls[0][0]).toBe('Over the credit limit');
  await act(async () => { lastButtons().find(b => b.text === 'Save anyway')!.onPress!(); });
  await settle();
  expect(mockCreate.mock.calls[0][0]).toMatchObject({customerId: 'c1', acknowledgeOverLimit: true});
  act(() => r.unmount());
});

test("staff see the same numbers and can't save over the limit", async () => {
  mockOwner = false;
  mockCredit = OVER;
  const r = await billTwoSoap();
  expect(words(r)).toContain('Over the credit limit by ₹1,000.00. Only the owner can save this bill.');
  expect(saveButton(r).props.disabled).toBe(true);
  act(() => r.unmount());
});

test('within the limit: saved as before, no acknowledgement sent', async () => {
  mockOwner = true;
  mockCredit = {limit: '10000.00', outstanding: '1000.00', bill: '2000.00', remaining: '7000.00', overBy: '0.00'};
  const r = await billTwoSoap();
  expect(words(r)).toContain('₹7,000.00');
  await act(async () => { saveButton(r).props.onPress(); });
  await settle();
  expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('acknowledgeOverLimit');
  act(() => r.unmount());
});

test("the server says over (the preview was a moment old): the owner gets the server's numbers to confirm", async () => {
  mockOwner = true;
  mockCredit = null;
  mockCreate.mockRejectedValueOnce(new ApiError(409, 'This bill takes Gupta Stores over their credit limit by ₹1,000 …',
    '', 'over_credit_limit', {over: '₹1,000'}));
  const r = await billTwoSoap();
  await act(async () => { saveButton(r).props.onPress(); });
  await settle();
  expect((Alert.alert as jest.Mock).mock.calls[0]).toEqual(['Over the credit limit',
    'This bill takes Gupta Stores over their credit limit by ₹1,000 …', expect.any(Array)]);
  await act(async () => { lastButtons().find(b => b.text === 'Save anyway')!.onPress!(); });
  await settle();
  expect(mockCreate.mock.calls[1][0]).toMatchObject({acknowledgeOverLimit: true});
  act(() => r.unmount());
});
