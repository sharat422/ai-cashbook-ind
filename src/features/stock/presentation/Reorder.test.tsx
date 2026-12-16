/**
 * W5 on the phone: each suggestion shows its maths (never a bare number), the
 * owner orders some into a purchase order to one supplier, edits an item's
 * cover days, and receives against the order through the normal purchase sheet.
 * Slow movers are listed with the capital they tie up and "order 0".
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import type {PurchaseOrder, Suggestions} from '@features/stock/data/reorder.remote';
import {ReorderScreen} from './screens/ReorderScreen';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
jest.mock('@components/ui/Skeleton', () => ({Skeleton: () => null}));
jest.mock('@features/auth/hooks', () => ({usePermissions: () => ({can: () => true})}));
const mockSheet = jest.fn();
jest.mock('@features/stock/presentation/StockMoveSheet', () => ({
  StockMoveSheet: (p: object) => { mockSheet(p); return null; },
}));
const SUGGEST: Suggestions = {
  date: '2026-12-05', defaultCover: 21,
  items: [{itemId: 'soap', name: 'Soap', unit: 'box', sold14: '28.000', sold28: '56.000', daily14: '2.000',
    daily28: '2.000', daily: '2.000', coverDays: 21, coverIsDefault: true, need: '42.000', stock: '10.000',
    onOrder: '0.000', suggested: '32.000', purchasePrice: '80.00'}],
  slowMovers: [{itemId: 'old', name: 'Old stock', unit: 'box', stock: '10.000', value: '800.00', suggested: '0.000'}],
};
const PO: PurchaseOrder = {
  id: 'po1', number: 'PO-1', status: 'part_received', supplierId: 'sup1', supplierName: 'Hindustan Distributors',
  orderedOn: '2026-12-05', note: null, receipts: [],
  lines: [{itemId: 'soap', name: 'Soap', unit: 'box', ordered: '32.000', received: '20.000', outstanding: '12.000', unitPrice: '80.00'}],
};
const mockCreate = jest.fn(async (..._a: unknown[]) => ({...PO, status: 'ordered'}));
const mockCover = jest.fn(async (..._a: unknown[]) => ({itemId: 'soap', coverDays: 28, coverIsDefault: false}));
jest.mock('@features/stock/data/reorder.remote', () => ({
  reorderRemote: {
    suggestions: async () => SUGGEST, list: async () => [PO],
    create: (...a: unknown[]) => mockCreate(...a), setCover: (...a: unknown[]) => mockCover(...a), cancel: jest.fn(),
  },
}));
jest.mock('@features/stock/data/stock.remote', () => ({
  stockRemote: {suppliers: async () => [{id: 'sup1', name: 'Hindustan Distributors', phone: null, gstin: null}]},
}));

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');
const el = (r: ReactTestRenderer, id: string) => r.root.findAll(n => n.props.testID === id && (n.props.onPress || n.props.onChangeText))[0];

async function render(): Promise<ReactTestRenderer> {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity},
      mutations: {gcTime: Infinity}}})}><ReorderScreen /></QueryClientProvider>);
  });
  await settle();
  return r;
}

test('the maths per item, slow movers at 0, and an order to one supplier', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const r = await render();
  const seen = words(r);
  expect(seen).toContain('Order 32 box');
  expect(seen).toContain('Sold 56 in 28 days · 28 in 14 days → 2 box a day');
  expect(seen).toContain('Need 42 for 21 days − in stock 10 − on order 0 = order 32');
  expect(seen).toContain('Slow movers: no sales in 28 days');
  expect(seen).toContain('Old stock: 10 box · ₹800.00 · Order 0');

  await act(async () => { el(r, 'cover-edit-soap').props.onPress(); });
  await act(async () => { el(r, 'cover-soap').props.onChangeText('28'); });
  await act(async () => { el(r, 'cover-save-soap').props.onPress(); });
  await settle();
  expect(mockCover).toHaveBeenCalledWith('soap', 28);

  await act(async () => { el(r, 'pick-soap').props.onPress(); });
  expect(el(r, 'qty-soap').props.value).toBe('32'); // starts at the suggestion, editable
  await act(async () => { el(r, 'po-supplier').props.onChangeText('Hindustan'); });
  await act(async () => { el(r, 'po-supplier-sup1').props.onPress(); });
  await act(async () => { el(r, 'po-create').props.onPress(); });
  await settle();
  expect(mockCreate.mock.calls[0][0]).toMatchObject({
    supplierId: 'sup1', lines: [{itemId: 'soap', quantity: '32', unitPrice: '80.00'}]});
  act(() => r.unmount());
});

test('receiving against an order opens the purchase sheet with what is still to come', async () => {
  const r = await render();
  await act(async () => { el(r, 'tab-orders').props.onPress(); });
  await settle();
  expect(words(r)).toContain('Soap: 20 of 32 box received · 12 to come');
  await act(async () => { el(r, 'receive-po1-soap').props.onPress(); });
  const last = mockSheet.mock.calls[mockSheet.mock.calls.length - 1][0];
  expect(last).toMatchObject({action: 'purchase', item: {id: 'soap'},
    order: {id: 'po1', number: 'PO-1', supplierId: 'sup1', qty: '12.000', unitPrice: '80.00'}});
  act(() => r.unmount());
});
