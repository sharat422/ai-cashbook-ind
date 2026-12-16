/** M2 on the phone: a bill the server refuses for stock shows every short line
 *  (ordered, in stock, short by) and offers one tap to bill what's there; the
 *  rest is booked as an order by the server. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {ApiError} from '@api/client';
import type {ShortLine} from '@features/schemes/data/schemes.remote';
import {BillScreen} from './BillScreen';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
jest.mock('@features/auth/hooks', () => ({usePermissions: () => ({can: (p: string) => p === 'entry.create'})})); // staff
jest.mock('@/shared/hooks/useDebouncedValue', () => ({useDebouncedValue: <T,>(v: T) => v}));
jest.mock('@components/form', () => ({...jest.requireActual('@components/form'), DateField: () => null}));
jest.mock('@features/stock/presentation/hooks', () => ({
  STOCK_KEY: 'stock',
  useStockLevels: () => ({data: {items: [], vans: []}}),
  useVanStock: () => ({data: [{id: 'soap', name: 'Soap', unit: 'pcs', salePrice: 10, quantity: '10.000'},
    {id: 'oil', name: 'Oil', unit: 'ltr', salePrice: 100, quantity: '2.000'}]}),
}));
const mockCreate = jest.fn(async (..._a: unknown[]) => ({id: 'b1', billNumber: 'B-1', total: '240.00'}));
jest.mock('@features/schemes/data/schemes.remote', () => ({
  ...jest.requireActual('@features/schemes/data/schemes.remote'),
  schemesRemote: {
    preview: async (i: {lines: {itemId: string; quantity: string}[]}) => ({
      lines: i.lines.map(l => ({itemId: l.itemId, name: l.itemId, unit: 'pcs', quantity: l.quantity, rate: '10.00',
        rateChanged: false, amount: '10.00', scheme: null, notApplied: []})),
      subtotal: '10.00', discount: '0.00', total: '10.00', credit: null}),
    createBill: (...a: unknown[]) => mockCreate(...a),
  },
}));

const OIL: ShortLine = {itemId: 'oil', name: 'Oil', unit: 'ltr', ordered: '5.000', available: '2.000', short: '3.000'};
const refused = (lines: ShortLine[]) => new ApiError(422, 'Not enough stock — Oil: ordered 5, in stock 2, short by 3 ltr.',
  '', 'stock_short_lines', {items: lines.map(s => s.name).join(', '), lines} as never);

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');
const pressable = (r: ReactTestRenderer, tid: string) =>
  r.root.findAll(n => n.props.testID === tid && typeof n.props.onPress === 'function');
const qty = (r: ReactTestRenderer, id: string, q: string) => act(async () => {
  r.root.findAll(n => n.props.testID === `bill-line-${id}`)[0].findAll(n => n.props.placeholder && n.props.onChangeText)[0]
    .props.onChangeText(q);
});

async function bill(items: [string, string][]): Promise<ReactTestRenderer> {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity},
      mutations: {gcTime: Infinity}}})}>
      <BillScreen navigation={{goBack: jest.fn()} as any} route={{params: {customer: {id: 'c1', fullName: 'Gupta Stores'}}} as any} />
    </QueryClientProvider>);
  });
  await settle();
  for (const [name, q] of items) {
    await act(async () => { r.root.findAll(n => Array.isArray(n.props.options) && n.props.onSelect)[0].props.onSelect(name); });
    await qty(r, name.toLowerCase(), q);
  }
  await settle();
  await act(async () => { pressable(r, 'bill-save')[0].props.onPress(); });
  await settle();
  return r;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

test('one line short by 3: named with the shortfall; one tap bills what is there and books the rest', async () => {
  mockCreate.mockRejectedValueOnce(refused([OIL]));
  const r = await bill([['Soap', '4'], ['Oil', '5']]);
  const seen = words(r);
  expect(seen).toContain('Not enough stock');
  expect(seen).toContain('Oil: ordered 5 ltr, in stock 2 ltr, short by 3 ltr');
  expect(seen).not.toContain('Soap:');
  expect(Alert.alert).not.toHaveBeenCalled(); // not a generic "couldn't save"

  await act(async () => { pressable(r, 'bill-available')[0].props.onPress(); });
  await settle();
  expect(mockCreate.mock.calls[1][0]).toMatchObject({customerId: 'c1', billAvailable: true,
    lines: [{itemId: 'soap', quantity: '4'}, {itemId: 'oil', quantity: '5'}]});
  expect((Alert.alert as jest.Mock).mock.calls[0][1]).toContain('The rest is booked as an order: Oil 3 ltr.');
  act(() => r.unmount());
});

test('nothing of the only line in stock: no one-tap bill, change the quantities; editing clears it', async () => {
  mockCreate.mockRejectedValueOnce(refused([{...OIL, available: '0.000', short: '5.000'}]));
  const r = await bill([['Oil', '5']]);
  expect(pressable(r, 'bill-available')).toHaveLength(0);
  expect(words(r)).toContain("Change the quantities to what's in stock.");
  await qty(r, 'oil', '2');
  await settle();
  expect(r.root.findAll(n => n.props.testID === 'bill-short')).toHaveLength(0);
  act(() => r.unmount());
});
