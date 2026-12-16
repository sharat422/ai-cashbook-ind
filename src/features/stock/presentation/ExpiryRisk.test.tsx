/**
 * W4 on the phone: the stock screen's expiry-risk list (soonest first, with
 * quantity and value), and taking expired or damaged stock out of what can be
 * sold — from that batch, as its own entry.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import type {ExpiryRow} from '@features/stock/data/stock.remote';
import {ExpiryRiskCard} from './ExpiryRiskCard';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
const ROWS: ExpiryRow[] = [
  {itemId: 'milk', name: 'Milk', unit: 'pcs', batch: 'OLD', expiry: '2026-11-30', location: 'godown', vanUserId: null,
    qty: '3.000', value: '60.00', expired: true, daysLeft: -5},
  {itemId: 'milk', name: 'Milk', unit: 'pcs', batch: 'A', expiry: '2026-12-15', location: 'van', vanUserId: 'ravi',
    qty: '5.000', value: '100.00', expired: false, daysLeft: 10},
];
const mockSegregate = jest.fn(async (..._a: unknown[]) => []);
jest.mock('@features/stock/data/stock.remote', () => ({
  stockRemote: {expiry: async () => ROWS, segregate: (...a: unknown[]) => mockSegregate(...a)},
}));

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');
const press = (r: ReactTestRenderer, id: string) =>
  act(async () => { r.root.findAll(n => n.props.testID === id && n.props.onPress)[0].props.onPress(); });

test('the list, soonest first; the owner takes 2 expired units out of that batch', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity},
      mutations: {gcTime: Infinity}}})}>
      <ExpiryRiskCard canSegregate vans={[{vanId: 'v1', userId: 'ravi', name: 'Van 1', registration: null, staffName: 'Ravi'}]} />
    </QueryClientProvider>);
  });
  await settle();
  const seen = words(r);
  expect(seen).toContain('2 batch(es) · ₹160');
  expect(seen).toMatch(/Expired on/);
  expect(seen).toContain('10 day(s) left');

  await press(r, 'take-out-milk-OLD');
  const qty = r.root.findAll(n => n.props.testID === 'take-out-qty' && n.props.onChangeText)[0];
  expect(qty.props.value).toBe('3');
  await act(async () => { qty.props.onChangeText('2'); });
  await press(r, 'take-out-save');
  await settle();
  expect(mockSegregate).toHaveBeenCalledWith(expect.objectContaining({
    itemId: 'milk', quantity: '2', location: 'godown', batch: 'OLD', expiry: '2026-11-30', reason: 'expired'}));
  act(() => r.unmount());
});

test('staff see the list but no take-out', async () => {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity}}})}>
      <ExpiryRiskCard canSegregate={false} vans={[]} />
    </QueryClientProvider>);
  });
  await settle();
  expect(r.root.findAll(n => typeof n.props.testID === 'string' && n.props.testID.startsWith('take-out-'))).toHaveLength(0);
  act(() => r.unmount());
});
