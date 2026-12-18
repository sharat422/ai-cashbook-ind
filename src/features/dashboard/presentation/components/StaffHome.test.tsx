/**
 * The salesman (staff) home: his beat and add-only actions. No business totals,
 * no GST returns or CA export, no other salesmen's beat performance; the server
 * sends him only his own beats.
 */
import React from 'react';
import {Text} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {useAuthStore} from '@store/auth.store';
import {StaffHome} from './StaffHome';

let mockDay: {data: unknown[]} = {data: []};
jest.mock('@features/beats/presentation/hooks', () => ({useDayList: () => mockDay}));
jest.mock('@features/beats/data/visitQueue', () => ({useVisitQueue: () => []}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: function MockSafeAreaView({children}: {children: React.ReactNode}) {
    return children;
  },
}));
jest.mock('@features/sync/presentation/SyncStatusBar', () => ({SyncStatusBar: () => null}));
jest.mock('@features/sync/syncStatus', () => ({confirmLogout: jest.fn()}));

test('his own beat and add actions only: no totals, Tally / CA Export, GSTR-1 / 3B or Beat Performance', () => {
  useAuthStore.setState({business: {id: 'b1', businessName: 'Shop', role: 'staff'} as never});
  const navigate = jest.fn();
  let r!: ReactTestRenderer;
  act(() => {
    r = create(<StaffHome navigation={{navigate} as never} />);
  });
  const shown = r.root.findAll(n => n.type === Text).map(n => [n.props.children].flat().join('')).join('\n');
  for (const hidden of [/Tally/, /CA Export/i, /GSTR/, /GST Report/, /Beat Performance/i, /Cashbook balance/,
    /Collected today/, /Credit given today/, /Outstanding/]) {
    expect(shown).not.toMatch(hidden);
  }
  const buttons = r.root.findAll(n => typeof n.props.title === 'string' && typeof n.props.onPress === 'function');
  act(() => {
    [...new Map(buttons.map(b => [b.props.title, b])).values()].forEach(b => b.props.onPress());
  });
  expect(navigate.mock.calls.map(([route]) => route)).toEqual(['BeatDayList', 'BeatLedger', 'DailyClose', 'VanStock',
    'AITransaction', 'QuickAdd', 'ReceiptCapture']);
});

test('collect and order target the next unvisited assigned shop', () => {
  mockDay = {data: [{id: 'beat', name: 'West', retailers: [
    {customerId: 'done', todayVisit: {}}, {customerId: 'shop', fullName: 'Market'},
  ]}]};
  const navigate = jest.fn();
  let r!: ReactTestRenderer;
  act(() => {r = create(<StaffHome navigation={{navigate} as never} />);});
  for (const testID of ['staff-collect', 'staff-order']) {
    act(() => r.root.findAllByProps({testID})[0].props.onPress());
  }
  expect(navigate).toHaveBeenCalledWith('BeatDayList', {beatId: 'beat', collectCustomerId: 'shop'});
  expect(navigate).toHaveBeenCalledWith('Bill', {beatId: 'beat', book: true, customer: {id: 'shop', fullName: 'Market'}});
});
