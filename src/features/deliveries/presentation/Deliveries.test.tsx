/**
 * W2 on the phone. At the door the driver confirms what was taken — less than
 * billed needs a reason, a receiver and (optionally) a signature; an order not
 * billed yet can only be refused or missed. The day won't close while an order
 * has no outcome (the server says which).
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {ApiError} from '@api/client';
import {Select} from '@components/ui';
import type {DriverDay} from '../data/deliveries.remote';
import {DeliverySheet} from './components/DeliverySheet';
import {SignaturePad} from './components/SignaturePad';
import {DriverDayScreen} from './screens/DriverDayScreen';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
jest.mock('@components/ui/Skeleton', () => ({Skeleton: () => null}));
jest.mock('@components/form', () => ({...jest.requireActual('@components/form'), DateField: () => null}));
jest.mock('@features/schemes/data/schemes.remote', () => ({
  schemesRemote: {
    getBill: async () => ({id: 'b1', billNumber: 'B-26-27-12', lines: [
      {itemId: 'soap', name: 'Soap', unit: 'box', quantity: '10.000', rate: '100.00', amount: '1000.00', returnedQty: '0.000'}]}),
  },
}));
const mockRecord = jest.fn(async (..._a: unknown[]) => ({id: 'd1', outcome: 'short', customerName: 'Gupta Stores',
  reversal: {id: 'r1', billNumber: 'B-26-27-13', total: '-200.00'}}));
const mockClose = jest.fn();
let mockDay: Partial<DriverDay> = {};
jest.mock('@features/deliveries/data/deliveries.remote', () => ({
  ...jest.requireActual('@features/deliveries/data/deliveries.remote'),
  deliveriesRemote: {
    record: (...a: unknown[]) => mockRecord(...a),
    day: async () => mockDay,
    close: (...a: unknown[]) => mockClose(...a),
    proof: jest.fn(),
  },
}));
// The pad itself is tested below; here a tap "signs".
jest.mock('./components/SignaturePad', () => ({
  ...jest.requireActual('./components/SignaturePad'),
  SignaturePad: ({onChange}: {onChange: (s: object) => void}) =>
    require('react').createElement(require('react-native').Pressable,
      {testID: 'fake-sign', onPress: () => onChange({strokes: ['M10 20 L30 40'], width: 300, height: 150})}),
}));

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const byId = (r: ReactTestRenderer, id: string) => r.root.findAll(n => n.props.testID === id && (n.props.onPress || n.props.onChangeText))[0];
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');

async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity},
      mutations: {gcTime: Infinity}}})}>{el}</QueryClientProvider>);
  });
  await settle();
  return r;
}

beforeEach(() => jest.clearAllMocks());

test('short by 2 at the door: a reason, the receiver and a signature go with it', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const onClose = jest.fn();
  const r = await render(<DeliverySheet target={{customerName: 'Gupta Stores', billId: 'b1', billNumber: 'B-26-27-12'}}
    onClose={onClose} />);
  const qty = byId(r, 'pod-qty-soap');
  expect(qty.props.value).toBe('10'); // all that was billed, to start with
  const save = () => r.root.findAll(n => n.props.testID === 'pod-save' && 'disabled' in n.props)[0];
  await act(async () => { byId(r, 'pod-receiver').props.onChangeText('Ramesh'); });
  expect(save().props.disabled).toBe(false);

  await act(async () => { qty.props.onChangeText('8'); });
  expect(r.root.findAll(n => n.props.testID === 'pod-short').length).toBeGreaterThan(0);
  expect(save().props.disabled).toBe(true); // short needs a reason
  await act(async () => { r.root.findByType(Select).props.onSelect('damaged'); });
  await act(async () => { byId(r, 'pod-proof-signature').props.onPress(); });
  await act(async () => { byId(r, 'fake-sign').props.onPress(); });
  await act(async () => { byId(r, 'pod-save').props.onPress(); });
  await settle();

  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({
    billId: 'b1', outcome: 'delivered', reason: 'damaged', receiverName: 'Ramesh',
    lines: [{itemId: 'soap', quantity: '8'}],
    proof: {kind: 'signature', strokes: ['M10 20 L30 40'], width: 300, height: 150}}));
  expect(onClose).toHaveBeenCalled();
  expect(alert.mock.calls[0][1]).toContain('Return bill B-26-27-13');
  act(() => r.unmount());
});

test('an order not billed yet can only be refused or missed, with a reason', async () => {
  const r = await render(<DeliverySheet target={{customerName: 'Second Shop', orderId: 'o2'}} onClose={jest.fn()} />);
  expect(r.root.findAll(n => n.props.testID === 'pod-outcome-delivered')).toHaveLength(0);
  expect(words(r)).toContain('Not billed yet');
  await act(async () => { byId(r, 'pod-outcome-not_attempted').props.onPress(); });
  await act(async () => { r.root.findByType(Select).props.onSelect('shop_closed'); });
  await act(async () => { byId(r, 'pod-save').props.onPress(); });
  await settle();
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({orderId: 'o2', outcome: 'not_attempted',
    reason: 'shop_closed'}));
  expect(mockRecord.mock.calls[0][0]).not.toHaveProperty('receiverName');
  act(() => r.unmount());
});

test("the day won't close while an order has no outcome; the server says which", async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockDay = {date: '2026-12-05', userId: 'u1', name: 'Ravi', closedAt: null, missing: ['o2'], delivered: 1, short: 0,
    refused: 0, notAttempted: 0, pods: 1, proofs: 1, cashCollected: '500.00', returns: [], exceptions: [], deliveries: [],
    run: [
      {orderId: 'o1', customerName: 'Gupta Stores', beatName: 'North', status: 'billed', outcome: 'delivered', reason: null,
        bills: [{id: 'b1', billNumber: 'B-1', total: '1000.00', confirmed: true}]},
      {orderId: 'o2', customerName: 'Second Shop', beatName: 'North', status: 'loaded', outcome: null, reason: null, bills: []},
    ]};
  mockClose.mockRejectedValueOnce(new ApiError(409, '1 order(s) still need an outcome: Second Shop.'));
  const r = await render(<DriverDayScreen navigation={{navigate: jest.fn()} as any}
    route={{params: {date: '2026-12-05'}} as any} />);
  const seen = words(r);
  expect(seen).toContain('No outcome yet');
  expect(seen).toContain('Second Shop');
  expect(r.root.findAll(n => n.props.testID === 'outcome-o2' && n.props.onPress).length).toBeGreaterThan(0);
  expect(r.root.findAll(n => n.props.testID === 'confirm-b1')).toHaveLength(0); // already confirmed

  await act(async () => { byId(r, 'close-day').props.onPress(); });
  await settle();
  expect(mockClose).toHaveBeenCalledWith('2026-12-05', undefined);
  expect(alert).toHaveBeenCalledWith("Can't close the day yet", expect.stringContaining('Second Shop'));
  act(() => r.unmount());
});

test('the signature pad turns a stroke into path data the server accepts', async () => {
  const onChange = jest.fn();
  const {SignaturePad: Pad} = jest.requireActual('./components/SignaturePad') as {SignaturePad: typeof SignaturePad};
  const r = await render(<Pad onChange={onChange} />);
  const pad = r.root.findAll(n => n.props.testID === 'signature-pad' && n.props.onResponderGrant)[0];
  const touch = (x: number, y: number, ts: number) => ({
    nativeEvent: {locationX: x, locationY: y, pageX: x, pageY: y, timestamp: ts, touches: [], changedTouches: []},
    touchHistory: {numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ts,
      touchBank: [{touchActive: true, startPageX: 0, startPageY: 0, startTimeStamp: 0, currentPageX: x, currentPageY: y,
        currentTimeStamp: ts, previousPageX: 0, previousPageY: 0, previousTimeStamp: 0}]},
  });
  await act(async () => { pad.props.onResponderGrant(touch(10.04, 20, 1)); });
  await act(async () => { pad.props.onResponderMove(touch(30.56, -5, 2)); }); // off the pad: kept on it
  await act(async () => { pad.props.onResponderRelease(touch(30.56, -5, 3)); });
  expect(onChange).toHaveBeenLastCalledWith({strokes: ['M10 20 L30.6 0'], width: 300, height: 160});
  await act(async () => { r.root.findAll(n => n.props.testID === 'signature-pad-clear' && n.props.onPress)[0].props.onPress(); });
  expect(onChange).toHaveBeenLastCalledWith(null);
  act(() => r.unmount());
});
