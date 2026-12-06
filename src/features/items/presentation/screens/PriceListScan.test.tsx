/**
 * I2 on the phone: two photos of one printed list → ONE read → a draft where a
 * row the reader wasn't sure of must be checked before anything goes on; a price
 * edited here is what's imported; the draft goes to the I1 import as a CSV.
 */
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {ApiError} from '@api/client';
import {draftCsv, toDraft, type PriceListRow} from '@features/items/domain/priceListDraft';
import {PriceListScanScreen} from './PriceListScanScreen';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('react-native-image-picker', () => ({
  launchCamera: (_o: unknown, cb: (r: object) => void) =>
    cb({assets: [{uri: 'file:///p1.jpg', fileName: 'p1.jpg', type: 'image/jpg'}]}),
  launchImageLibrary: (_o: unknown, cb: (r: object) => void) =>
    cb({assets: [{uri: 'file:///p2.jpg', fileName: 'p2.jpg', type: 'image/jpeg'}]}),
}));
jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(), types: {pdf: 'application/pdf', images: 'image/*'},
  errorCodes: {OPERATION_CANCELED: 'OPERATION_CANCELED'}, isErrorWithCode: () => false,
}));
const mockWrite = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('react-native-fs', () => ({CachesDirectoryPath: '/cache', writeFile: (...a: unknown[]) => mockWrite(...a)}));
const mockScan = jest.fn();
jest.mock('@features/items/data/itemImport.remote', () => ({priceListRemote: {scan: (...a: unknown[]) => mockScan(...a)}}));

const row = (name: string, mrp: number | null, rate: number | null, confidence = 0.95, unsure: string[] = []): PriceListRow =>
  ({name, code: null, mrp, sale_price: rate, purchase_price: null, unit: 'pcs', hsn: '3401', gst: 18, confidence, unsure});
const READ = [row('Lux Soap 100g', 38, 32.5), row('Surf Excel 1kg', 1250, null), row('Vim Bar 200g', 25, 21, 0.4)];

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');
const tap = (r: ReactTestRenderer, tid: string) =>
  act(async () => { await r.root.findAll(n => n.props.testID === tid && typeof n.props.onPress === 'function')[0].props.onPress(); });
const button = (r: ReactTestRenderer, tid: string) =>
  r.root.findAll(n => n.props.testID === tid && 'disabled' in n.props)[0];

let popTo: jest.Mock;
async function mount(): Promise<ReactTestRenderer> {
  popTo = jest.fn();
  let r!: ReactTestRenderer;
  await act(async () => { r = create(<PriceListScanScreen navigation={{popTo} as any} route={{} as any} />); });
  return r;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

test('two photos, one read; a flagged row is checked, a price edited, a row dropped; the CSV goes to the I1 import', async () => {
  mockScan.mockResolvedValueOnce({rows: READ});
  const r = await mount();
  await tap(r, 'price-camera');
  await tap(r, 'price-gallery');
  expect(words(r)).toContain('Pages: 2');
  await tap(r, 'price-read');
  await settle();
  expect(mockScan).toHaveBeenCalledTimes(1);
  expect(mockScan.mock.calls[0][0]).toEqual([{uri: 'file:///p1.jpg', name: 'p1.jpg', type: 'image/jpeg'},
    {uri: 'file:///p2.jpg', name: 'p2.jpg', type: 'image/jpeg'}]);

  let seen = words(r);
  expect(seen).toContain('3 items read · 1 need a look');
  expect(seen).toContain('Not read clearly — check this row');
  expect(seen).toContain('Where no rate is printed, the sale price is the MRP.');
  expect(button(r, 'price-continue').props.disabled).toBe(true); // never imported unchecked

  // Edit a price, check the blurred row, drop one.
  await tap(r, 'price-edit-0');
  await act(async () => { r.root.findAll(n => n.props.testID === 'price-salePrice-0' && n.props.onChangeText)[0].props.onChangeText('30'); });
  await tap(r, 'price-ok-2');
  await tap(r, 'price-drop-1');
  seen = words(r);
  expect(seen).toContain('2 items read · 0 need a look');
  expect(button(r, 'price-continue').props.disabled).toBe(false);

  await tap(r, 'price-continue');
  await settle();
  const [path, csv] = mockWrite.mock.calls[0] as [string, string];
  expect(path).toMatch(/^\/cache\/price-list-\d+\.csv$/);
  expect(csv).toBe('﻿Name,Code,Type,Sale price,Purchase price,Unit,HSN,GST %,Opening stock,Track stock\r\n'
    + 'Lux Soap 100g,,,30,,pcs,3401,18,,\r\nVim Bar 200g,,,21,,pcs,3401,18,,');
  expect(popTo).toHaveBeenCalledWith('ItemImport', {file: {uri: `file://${path}`, name: 'price-list.csv', type: 'text/csv'}});
  act(() => r.unmount());
});

test('no key on the server: the setup message, no draft', async () => {
  mockScan.mockRejectedValueOnce(new ApiError(503, "Reading price lists isn't set up on the server right now…", '',
    'price_list_ai_setup'));
  const r = await mount();
  await tap(r, 'price-camera');
  await tap(r, 'price-read');
  await settle();
  expect(Alert.alert).toHaveBeenCalledWith("Couldn't read the list", "Reading price lists isn't set up on the server right now…");
  expect(r.root.findAll(n => n.props.testID === 'price-continue')).toHaveLength(0);
  act(() => r.unmount());
});

test('the draft: unsure fields flag a row; a name with a comma is quoted in the CSV', () => {
  const [d] = toDraft([row('Tea, 250g "Gold"', 120, 100, 0.9, ['sale_price', 'mrp'])]);
  expect((({unsure, checked}) => ({unsure, checked}))(d)).toEqual({unsure: ['salePrice'], checked: false});
  expect(draftCsv([d]).split('\r\n')[1]).toBe('"Tea, 250g ""Gold""",,,100,,pcs,3401,18,,');
});
