/**
 * W7 on the phone. Off: a visit is saved exactly as before (no reading taken).
 * On: one reading as the visit is saved — or why there isn't one, and the visit
 * still saves; "Save shop location here" in the visit sheet; the owner's switch
 * in Settings; and a flag per visit on the beat report (no map, no coordinates).
 */
import Geolocation from '@react-native-community/geolocation';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import type {BeatRetailer} from '@features/beats/data/beats.remote';
import {VisitLocationSetting} from '@features/beats/presentation/components/VisitLocationSetting';
import {BeatDayListScreen} from '@features/beats/presentation/screens/BeatDayListScreen';
import type {AdherenceReport} from '@features/reports/data/adherence.remote';
import {BeatAdherenceScreen} from '@features/reports/presentation/screens/BeatAdherenceScreen';
import {useAuthStore} from '@store/auth.store';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('@components/ui/Skeleton', () => ({Skeleton: () => null}));
jest.mock('@api/download', () => ({downloadAndShare: jest.fn()}));
jest.mock('@features/customers/presentation/components/ReceivePaymentSheet', () => ({ReceivePaymentSheet: () => null}));
const mockSaveShop = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('@features/beats/data/beats.remote', () => ({
  beatsRemote: {promisesDue: async () => [], saveShopLocation: (...a: unknown[]) => mockSaveShop(...a)},
}));
const mockRecord = jest.fn();
let mockBeats: object[] = [];
jest.mock('@features/beats/presentation/hooks', () => ({
  BEATS_KEY: 'beats',
  useCollectOnBeat: () => ({mutate: jest.fn(), isPending: false}),
  useDayList: () => ({data: mockBeats, isLoading: false, isError: false, isRefetching: false, refetch: jest.fn()}),
  useRecordVisit: () => ({mutate: (...a: unknown[]) => mockRecord(...a), isPending: false}),
}));
jest.mock('@features/beats/data/visitQueue', () => ({
  makeVisitClientId: () => 'v1',
  useVisitQueue: (pick: (s: object) => unknown) => pick({pending: []}),
}));
const mockUpdate = jest.fn(async (p: object) => ({id: 'b1', businessName: 'Gupta Traders', role: 'owner', ...p}));
jest.mock('@features/account/data/account.remote', () => ({accountRemote: {updateBusiness: (p: object) => mockUpdate(p)}}));
let mockReport: AdherenceReport;
jest.mock('@features/reports/data/adherence.remote', () => ({
  adherenceRemote: {report: async () => mockReport, path: () => ''},
}));

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 10)); });
const press = async (r: ReactTestRenderer, match: (p: Record<string, unknown>) => boolean) => {
  await act(async () => { r.root.findAll(n => match(n.props) && typeof n.props.onPress === 'function')[0].props.onPress(); });
  await settle();
};
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');

async function mount(el: React.ReactElement, role = 'staff') {
  useAuthStore.setState({business: {id: 'b1', businessName: 'Gupta Traders', role} as never});
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity}}})}>
      {el}</QueryClientProvider>);
  });
  await settle();
  return r;
}

const shop = (o: Partial<BeatRetailer> = {}): BeatRetailer => ({customerId: 'gupta', fullName: 'Gupta Stores', businessName: null,
  visitOrder: 0, outstandingAmount: 0, overdueAmount: 0, creditLimit: null, lastPromiseDate: null, todayVisit: null, ...o});
const beat = (recordLocation: boolean, r = shop()) =>
  ({id: 'north', name: 'North', weekdays: [], assignedUserId: null, version: 1, assignments: [], retailers: [r], recordLocation});
const dayList = () => <BeatDayListScreen navigation={{navigate: jest.fn()} as never} route={{params: {}} as never} />;

async function visitGupta(r: ReactTestRenderer) {
  await press(r, p => p.testID === 'retailer-gupta');
  await press(r, p => p.label === 'Visited · ordered');
  await press(r, p => p.title === 'Save visit');
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

test('off: the visit saves as before — no reading, no shop location button', async () => {
  mockBeats = [beat(false)];
  const r = await mount(dayList());
  await press(r, p => p.testID === 'retailer-gupta');
  expect(r.root.findAll(n => n.props.testID === 'shop-location')).toHaveLength(0);
  await visitGupta(r);
  expect(Geolocation.getCurrentPosition).not.toHaveBeenCalled();
  expect(mockRecord.mock.calls[0][0]).not.toHaveProperty('location');
  expect(mockRecord.mock.calls[0][0]).not.toHaveProperty('locationMissing');
  act(() => r.unmount());
});

test('on: one reading goes with the visit; refused, the visit still saves with the reason', async () => {
  mockBeats = [beat(true, shop({shopLocationSaved: true}))];
  const r = await mount(dayList());
  await visitGupta(r);
  expect(Geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
  expect(mockRecord.mock.calls[0][0]).toMatchObject({customerId: 'gupta', outcome: 'visited_ordered',
    location: {lat: 17.38527, lng: 78.4867, accuracy: 10, capturedAt: '1970-01-01T00:00:00.000Z'}});

  (Geolocation.getCurrentPosition as jest.Mock).mockImplementationOnce((_ok, fail) => fail({code: 1}));
  await visitGupta(r);
  expect(mockRecord.mock.calls[1][0]).toMatchObject({outcome: 'visited_ordered', locationMissing: 'denied'});
  expect(mockRecord.mock.calls[1][0]).not.toHaveProperty('location');
  act(() => r.unmount());
});

test('"Save shop location here": staff once (then just "saved"); the owner can change it', async () => {
  mockBeats = [beat(true)];
  let r = await mount(dayList());
  await press(r, p => p.testID === 'retailer-gupta');
  expect(words(r)).toContain("This shop's location isn't saved yet");
  await press(r, p => p.testID === 'save-shop-location');
  expect(mockSaveShop).toHaveBeenCalledWith('gupta', {lat: 17.38527, lng: 78.4867, accuracy: 10,
    capturedAt: '1970-01-01T00:00:00.000Z'});
  expect(Alert.alert).toHaveBeenCalledWith('Shop location saved');
  expect(words(r)).toContain('📍 Shop location saved');
  expect(r.root.findAll(n => n.props.testID === 'save-shop-location')).toHaveLength(0); // staff: set once
  act(() => r.unmount());

  mockBeats = [beat(true, shop({shopLocationSaved: true}))];
  r = await mount(dayList(), 'owner');
  await press(r, p => p.testID === 'retailer-gupta');
  expect(r.root.findAll(n => n.props.title === 'Change shop location to here').length).toBeGreaterThan(0);
  act(() => r.unmount());
});

test("the owner's switch, with who sees it in plain words", async () => {
  const r = await mount(<VisitLocationSetting />, 'owner');
  expect(words(r)).toContain('Only you and your accountant see whether a visit was at the shop');
  await act(async () => { r.root.findAll(n => typeof n.props.onValueChange === 'function')[0].props.onValueChange(true); });
  await settle();
  expect(mockUpdate).toHaveBeenCalledWith({recordVisitLocation: true});
  expect(useAuthStore.getState().business?.recordVisitLocation).toBe(true);
  act(() => r.unmount());
});

test('the beat report: a flag per visit — at the outlet, elsewhere, not captured', async () => {
  const none = {planned: 0, visited: 0, ordered: 0, adherence: '0', productive: '0', strike: '0'};
  mockReport = {thisWeek: {from: '2026-11-30', to: '2026-12-06'}, lastWeek: {from: '2026-11-23', to: '2026-11-29'},
    total: {thisWeek: none, lastWeek: none},
    salesmen: [{userId: 'u1', name: 'Ravi', thisWeek: none, lastWeek: none, days: [], beats: [],
      reasons: {notVisited: {}, noOrder: {}}, visitLocations: [
        {visitId: 'a', visitedAt: '2026-12-06T10:15:00+05:30', customerName: 'Gupta Stores', beatName: 'North', flag: 'at_outlet', metres: 30},
        {visitId: 'b', visitedAt: '2026-12-06T11:00:00+05:30', customerName: 'Gupta Stores', beatName: 'North', flag: 'elsewhere', metres: 2002},
        {visitId: 'c', visitedAt: '2026-12-06T12:00:00+05:30', customerName: 'New Shop', beatName: 'North', flag: 'not_captured', reason: 'denied'},
      ]}]};
  const r = await mount(<BeatAdherenceScreen />, 'owner');
  expect(words(r)).toContain('🟢 At outlet 1 · 🔴 Elsewhere 1 · ⚪ Not captured 1');
  await press(r, p => p.testID === 'locations-u1');
  const seen = words(r);
  expect(seen).toContain('Gupta Stores — 🔴 Elsewhere (2.0 km)');
  expect(seen).toContain('New Shop — ⚪ Not captured: Location permission off');
  act(() => r.unmount());
});
