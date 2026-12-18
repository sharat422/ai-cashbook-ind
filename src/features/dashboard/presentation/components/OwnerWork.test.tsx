import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {tNow} from '@/i18n';
import {formatExactINR} from '@utils/currency';
import {NeedsAttention, OwnerWork} from './OwnerWork';

const mockCounts = jest.fn();
const mockDue = jest.fn();
jest.mock('@api/client', () => ({apiRequest: () => mockCounts()}));
jest.mock('@features/beats/data/beats.remote', () => ({beatsRemote: {promisesDue: () => mockDue()}}));
jest.mock('@features/beats/presentation/hooks', () => ({BEATS_KEY: 'beats'}));
jest.mock('@features/beats/presentation/components/PromisesDue', () => ({PromisesDueCard: () => null}));

const navigate = jest.fn();
const navigation = {navigate} as never;
let tree: ReactTestRenderer;
const shown = () => JSON.stringify(tree.toJSON());
const press = (testID: string) => {
  act(() => {tree.root.findAllByProps({testID})[0].props.onPress();});
};
const client = new QueryClient({defaultOptions: {queries: {retryDelay: 0, gcTime: Infinity}}});
const render = (online: boolean) => (
  <QueryClientProvider client={client}><NeedsAttention navigation={navigation} online={online} /></QueryClientProvider>
);
async function settle() {
  await act(async () => {await new Promise(resolve => setTimeout(resolve, 40));});
}
afterEach(() => {
  act(() => tree.unmount());
  client.clear();
  jest.clearAllMocks();
});

test('large totals stay exact and both owner actions open the correct customer picker', () => {
  act(() => {
    tree = create(<OwnerWork navigation={navigation} collected={123456789.75} outstanding={0}
      overdue={0} loading={false} retry={jest.fn()} />);
  });
  expect(shown()).toContain(formatExactINR(123456789.75));
  press('owner-collect');
  press('owner-order');
  expect(navigate.mock.calls).toEqual([['Customers', {then: 'collect'}], ['Customers', {then: 'order'}]]);
});

test('offline is unavailable, reconnect loads real destinations and hides zero rows', async () => {
  mockCounts.mockResolvedValue({upi: 2, shortOrders: 1, openBeats: ['west']});
  mockDue.mockResolvedValue([]);
  act(() => {tree = create(render(false));});
  expect(shown()).toContain(tNow('home.unavailable'));
  expect(mockCounts).not.toHaveBeenCalled();
  act(() => tree.update(render(true)));
  expect(shown()).toContain(tNow('common.loading'));
  await settle();
  expect(shown()).not.toContain('attention-promises');
  press('attention-upi');
  press('attention-orders');
  press('attention-close');
  expect(navigate.mock.calls).toEqual([['Reconciliation'], ['OrderQueue'], ['DailyClose', {beatId: 'west'}]]);
});

test('failed counts can be retried and a confirmed empty list disappears', async () => {
  mockCounts.mockRejectedValue(new Error('503'));
  mockDue.mockResolvedValue([]);
  act(() => {tree = create(render(true));});
  await settle();
  expect(shown()).toContain(tNow('home.unavailable'));
  mockCounts.mockResolvedValue({upi: 0, shortOrders: 0, openBeats: []});
  press('attention-upi');
  await settle();
  expect(tree.toJSON()).toBeNull();
});
