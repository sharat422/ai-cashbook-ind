import React from 'react';
import {act, create} from 'react-test-renderer';

import en from '@/i18n/locales/en.json';
import {FeatureSheet} from './FeatureSheet';
import {FEATURE_TYPES, FeatureTypes} from './FeatureTypes';

const mockNavigate = jest.fn();
let mockCan = (_p: string) => true;
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({navigate: mockNavigate})}));
jest.mock('@features/auth/hooks', () => ({usePermissions: () => ({can: (p: string) => mockCan(p)})}));
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({bottom: 0})}));

type Tree = ReturnType<typeof create>;
const render = (): Tree => {
  let tree!: Tree;
  act(() => {
    tree = create(<FeatureTypes />);
  });
  return tree;
};
const ids = (tree: Tree, prefix: string) => [...new Set(
  tree.root.findAll(n => typeof n.props.testID === 'string' && n.props.testID.startsWith(prefix))
    .map(n => n.props.testID as string))];
const press = (tree: Tree, testID: string) => act(() => tree.root.findAllByProps({testID})[0].props.onPress());
const text = (tree: Tree, testID: string) => tree.root.findAllByProps({testID})[0].findAll(() => true)
  .flatMap(n => n.children.filter(c => typeof c === 'string')).join(' ');

/** Opens each type's popup; returns its rows, and checks the tile's "<n> features" is that many. */
function rowsByType(tree: Tree): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const type of ids(tree, 'type-')) {
    press(tree, type);
    out[type] = ids(tree, 'feature-');
    expect(text(tree, type)).toContain(`${out[type].length} features`);
    act(() => tree.root.findAll(n => n.props.onClose)[0].props.onClose());
  }
  return out;
}

beforeEach(() => {
  mockNavigate.mockClear();
  mockCan = () => true;
});

test('the six types, in order, each with its features from the owner\'s table', () => {
  const tree = render();
  expect(ids(tree, 'type-')).toEqual(['type-beat', 'type-bills', 'type-customers', 'type-stock', 'type-money', 'type-reports']);
  const rows = rowsByType(tree);
  expect(rows['type-beat']).toEqual(['feature-todayBeat', 'feature-beatLedger', 'feature-beatPerformance', 'feature-outstanding']);
  expect(rows['type-money']).toEqual(['feature-income', 'feature-expense', 'feature-cashCounter', 'feature-entries',
    'feature-recurring', 'feature-categorize']);
  expect(rows['type-stock']).toEqual(['feature-stock', 'feature-godownToVan', 'feature-deliveries', 'feature-reorder',
    'feature-items', 'feature-addItem']);
  expect(Object.values(rows).flat()).toHaveLength(30);
});

/** Each popup row and the one screen it opens (the owner's grouping table). */
const ROUTE: Record<string, unknown[]> = {
  todayBeat: ['BeatDayList'], beatLedger: ['BeatLedger'], beatPerformance: ['BeatAdherence'],
  outstanding: ['CustomerInsights'],
  newGstBill: ['Customers', {then: 'bill'}], gstReport: ['GstReports'], gstr: ['GstReports'], tally: ['GstReports'],
  customers: ['Customers'], khata: ['KhataDashboard'], addCustomer: ['CustomerForm'], statements: ['BulkStatements'],
  stock: ['Stock'], godownToVan: ['Stock'], deliveries: ['DeliveryStatus'], reorder: ['Reorder'], items: ['Items'], addItem: ['ItemForm'],
  income: ['QuickAdd', {type: 'income'}], expense: ['QuickAdd', {type: 'expense'}], cashCounter: ['CashCounter'],
  entries: ['TransactionHistory'], recurring: ['Recurring'], categorize: ['Categorize'],
  profitLoss: ['Reports'], dailySummary: ['DailySummary'], businessSummary: ['Business'],
  scanReceipt: ['ReceiptCapture'], aiEntry: ['AITransaction'], askAi: ['Assistant'],
};

test('each tile opens its own popup; each row closes it and opens exactly its screen', () => {
  const tree = render();
  const opened: string[] = [];
  for (const [type, rows] of Object.entries(rowsByType(tree))) {
    const full = FEATURE_TYPES.find(ft => `type-${ft.key}` === type)!.full;
    for (const row of rows) {
      press(tree, type);
      expect(ids(tree, 'feature-')).toEqual(rows); // this type's popup, under its full name
      expect(tree.root.findByType(FeatureSheet).props.title).toBe((en as Record<string, string>)[full]);
      mockNavigate.mockClear();
      press(tree, row);
      expect(ids(tree, 'feature-')).toEqual([]); // closed
      const key = row.slice('feature-'.length);
      expect(mockNavigate.mock.calls).toEqual([ROUTE[key]]);
      opened.push(key);
    }
  }
  expect(opened.sort()).toEqual(Object.keys(ROUTE).sort()); // all 30, each once
});

test('the salesman (staff, add only) sees no Tally / CA Export, GSTR-1 / 3B, GST report, Beat Performance or Outstanding', () => {
  mockCan = p => p === 'entry.create';
  // rowsByType also checks each tile's "<n> features" is the rows he sees; Stock has none, so no tile.
  expect(rowsByType(render())).toEqual({
    'type-beat': ['feature-todayBeat', 'feature-beatLedger'],
    'type-bills': ['feature-newGstBill'],
    'type-customers': ['feature-addCustomer'],
    'type-money': ['feature-income', 'feature-expense', 'feature-cashCounter'],
    'type-reports': ['feature-scanReceipt', 'feature-aiEntry'],
  });
});

test('the accountant (read-only) sees only what they may open, and the counts follow', () => {
  mockCan = p => ['data.view', 'reports.view', 'reports.export'].includes(p);
  const rows = rowsByType(render());
  expect(Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length]))).toEqual(
    {'type-beat': 4, 'type-bills': 3, 'type-customers': 2, 'type-stock': 4, 'type-money': 2, 'type-reports': 4});
  expect(Object.values(rows).flat()).not.toContain('feature-income');
});

test('each popup: the full type name, the hint line, at most 6 real rows named for screen readers', () => {
  expect(Math.max(...FEATURE_TYPES.map(type => type.features.length))).toBeLessThanOrEqual(6);
  const tree = render();
  press(tree, 'type-stock');
  const sheet = JSON.stringify(tree.toJSON());
  expect(sheet).toContain('Stock & Delivery');
  expect(sheet).toContain('Tap a feature to open its screen');
  const row = tree.root.findAllByProps({testID: 'feature-deliveries'})[0];
  expect([row.props.accessibilityRole, row.props.accessibilityLabel, row.props.accessibilityHint])
    .toEqual(['button', 'Deliveries', "Today's deliveries"]);
  press(tree, 'feature-deliveries');
  expect(mockNavigate).toHaveBeenCalledWith('DeliveryStatus');
});
