/**
 * I1 on the phone: pick a file (or open one with Bolcash), check the columns
 * on one screen, see each row as new / update / unchanged or why it can't be
 * imported — nothing saved — then import and see what happened.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {Alert, Linking} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import type {ItemImportPreview} from '@features/items/data/itemImport.remote';
import {sharedFile, useSharedFile} from '@features/items/presentation/useSharedFile';
import {navigationRef} from '@navigation/navigationRef';
import {formatINR} from '@utils/currency';
import {ItemImportScreen} from './ItemImportScreen';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('@react-native-documents/picker', () => ({
  pick: async () => [{uri: 'file:///rates.xlsx', name: 'rates.xlsx', type: 'application/vnd.ms-excel'}],
  types: {allFiles: '*/*'},
  errorCodes: {OPERATION_CANCELED: 'OPERATION_CANCELED'},
  isErrorWithCode: () => false,
}));
const mockDownload = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('@api/download', () => ({downloadAndShare: (...a: unknown[]) => mockDownload(...a)}));
const mockPreview = jest.fn();
const mockRun = jest.fn();
jest.mock('@features/items/data/itemImport.remote', () => ({
  ...jest.requireActual('@features/items/data/itemImport.remote'),
  itemImportRemote: {preview: (...a: unknown[]) => mockPreview(...a), run: (...a: unknown[]) => mockRun(...a)},
}));
jest.mock('@react-navigation/native', () => ({
  createNavigationContainerRef: () => ({isReady: () => false, navigate: () => undefined}),
}));
let mockStatus = 'authenticated';
jest.mock('@store/auth.store', () => ({...jest.requireActual('@store/auth.store'), useAuthStatus: () => mockStatus}));

const MAPPING = {name: 0, code: 1, type: 2, salePrice: 3, purchasePrice: 4, unit: 5, hsn: 6, gst: 7, opening: 8, trackStock: 9};
const preview = (over: Partial<ItemImportPreview> = {}): ItemImportPreview => ({
  fileName: 'rates.xlsx', headerRow: 1, mapping: MAPPING, missing: [],
  headers: ['Name', 'Code', 'Type', 'Sale price', 'Purchase price', 'Unit', 'HSN', 'GST %', 'Opening stock', 'Track stock'],
  sample: ['Item 0000', 'C0000', 'product', '10', '8', 'pcs', '3401', '18', '50', 'yes'],
  rowCount: 200, counts: {new: 190, update: 5, skip: 0, failed: 5}, openingForExisting: 5,
  rows: [
    {row: 2, name: 'Item 0000', code: 'C0000', status: 'new', changes: [], stock: 'opening', opening: '50.000', unit: 'pcs'},
    {row: 5, name: 'Item 0003', code: 'C0003', status: 'update', changes: [{field: 'salePrice', from: 13, to: 14}],
      stock: 'ignored', opening: '70.000', unit: 'pcs'},
  ],
  issues: [{row: 42, name: 'Item 0040', reason: 'bad_gst', rate: '12'},
    {row: 7, name: 'Soap', reason: 'duplicate_in_file', rows: '9'}],
  ...over,
});

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const words = (r: ReactTestRenderer) => r.root.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');
const tap = (r: ReactTestRenderer, tid: string) =>
  act(async () => { await r.root.findAll(n => n.props.testID === tid && typeof n.props.onPress === 'function')[0].props.onPress(); });

async function mount(params?: object): Promise<ReactTestRenderer> {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity}}})}>
      <ItemImportScreen navigation={{goBack: jest.fn()} as any} route={{params} as any} />
    </QueryClientProvider>);
  });
  await settle();
  return r;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockPreview.mockImplementation(async () => preview());
});

test('pick → the guessed columns, each row and every problem, nothing saved; change a column; import', async () => {
  const r = await mount();
  await tap(r, 'item-import-template');
  expect(mockDownload).toHaveBeenCalledWith('/items/import/template.xlsx', 'bolcash_items.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  await tap(r, 'item-import-pick');
  await settle();
  expect(mockPreview).toHaveBeenCalledWith({uri: 'file:///rates.xlsx', name: 'rates.xlsx', type: 'application/vnd.ms-excel'},
    undefined, false);
  const seen = words(r);
  for (const s of ['Check the columns', 'D: Sale price (10)', 'Nothing is saved yet', 'New items: 190',
    'Items to update: 5', 'Rows with problems: 5',
    "Row 42 · Item 0040: GST 12% isn't allowed for this item (12% only for bricks and tiles)",
    'Row 7 · Soap: Same item as row 9: keep one',
    'Row 2 · Item 0000 — new · opening stock 50 pcs',
    `Row 5 · Item 0003 — update · Sale price ${formatINR(13)} → ${formatINR(14)} · stock kept as it is`]) {
    expect(seen).toContain(s);
  }
  expect(mockRun).not.toHaveBeenCalled();

  // The owner says the sale price is in another column: the dry run again, with it.
  await act(async () => { r.root.findByProps({testID: 'item-map-salePrice'}).findAll(n => n.props.onSelect)[0].props.onSelect('4'); });
  await settle();
  expect(mockPreview.mock.calls[1][1]).toEqual({...MAPPING, salePrice: 4});
  // Reset existing items' godown stock: asked for, and previewed with it.
  await act(async () => { r.root.findByProps({testID: 'item-reset-stock'}).findAll(n => n.props.onValueChange)[0].props.onValueChange(true); });
  await settle();
  expect(mockPreview.mock.calls[2][2]).toBe(true);

  mockRun.mockResolvedValueOnce({created: 190, updated: 5, skipped: 0, failed: 5,
    issues: [{row: 42, name: 'Item 0040', reason: 'bad_gst', rate: '12'}]});
  await tap(r, 'item-import-run');
  const [title, , buttons] = (Alert.alert as jest.Mock).mock.calls[0];
  expect(title).toBe('Import 195 items?');
  await act(async () => { await buttons[1].onPress(); });
  await settle();
  expect(mockRun).toHaveBeenCalledWith(expect.objectContaining({name: 'rates.xlsx'}), MAPPING, true);
  const done = words(r);
  for (const s of ['Import done', 'Created: 190', 'Updated: 5', 'Failed: 5', "Row 42 · Item 0040: GST 12% isn't allowed"]) {
    expect(done).toContain(s);
  }
  act(() => r.unmount());
});

test('a file opened with Bolcash goes through the same preview', async () => {
  const file = {uri: 'content://com.whatsapp.provider.media/item/9', name: 'items.xlsx',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
  const r = await mount({file});
  expect(mockPreview).toHaveBeenCalledWith(file, undefined, false);
  expect(words(r)).toContain('New items: 190');
  act(() => r.unmount());
});

test('which links are spreadsheets, and the link opens the import once signed in', async () => {
  expect(sharedFile('bolcash://invite/abc')).toBeNull();
  expect(sharedFile(null)).toBeNull();
  expect(sharedFile('file:///var/mobile/Inbox/rate%20list.csv')).toEqual(
    {uri: 'file:///var/mobile/Inbox/rate%20list.csv', name: 'rate list.csv', type: 'text/csv'});
  expect(sharedFile('content://com.whatsapp.provider.media/item/9')?.name).toBe('items.xlsx');

  const url = 'content://com.whatsapp.provider.media/item/9';
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(url);
  jest.spyOn(navigationRef, 'isReady').mockReturnValue(true);
  const navigate = jest.spyOn(navigationRef, 'navigate').mockImplementation(() => undefined);
  function Probe({ready}: {ready: boolean}) {
    useSharedFile(ready);
    return null;
  }
  mockStatus = 'unauthenticated';
  let r!: ReactTestRenderer;
  await act(async () => { r = create(<Probe ready />); });
  await settle();
  expect(navigate).not.toHaveBeenCalled(); // waits for sign-in
  mockStatus = 'authenticated';
  await act(async () => { r.update(<Probe ready />); });
  expect(navigate).toHaveBeenCalledWith('ItemImport', {file: sharedFile(url)});
  act(() => r.unmount());
});
