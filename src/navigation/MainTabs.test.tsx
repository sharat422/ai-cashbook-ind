import React from 'react';
import {Text} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {act, create} from 'react-test-renderer';

import {Screen} from '@components/ui';
import {MainTabFrame, SAFFRON, type MainTab} from './MainTabs';
import {screenLayout} from './screenLayout';

let mockRole = 'owner';
let mockCan = (_p: string) => true;
jest.mock('@features/auth/hooks', () => ({usePermissions: () => ({role: mockRole, can: (p: string) => mockCan(p)})}));
jest.mock('react-native-safe-area-context', () => {
  return {useSafeAreaInsets: () => ({bottom: 34, top: 0}),
    SafeAreaView: function MockSafeAreaView({children}: {children: unknown}) { return children; }};
});

type Tree = ReturnType<typeof create>;
const nav = () => ({navigate: jest.fn(), popTo: jest.fn()});
const render = (tab: MainTab, navigation = nav()): {tree: Tree; navigation: ReturnType<typeof nav>} => {
  let tree!: Tree;
  act(() => {
    tree = create(<MainTabFrame tab={tab} navigation={navigation}><Screen><Text>page</Text></Screen></MainTabFrame>);
  });
  return {tree, navigation};
};
const ids = (tree: Tree, prefix: string) => [...new Set(
  tree.root.findAll(n => typeof n.props.testID === 'string' && n.props.testID.startsWith(prefix))
    .map(n => n.props.testID as string))];
const press = (tree: Tree, testID: string) => act(() => tree.root.findAllByProps({testID})[0].props.onPress());

beforeEach(() => {
  mockRole = 'owner';
  mockCan = () => true;
});

test('Home | Beat | + | Khata | Close, the active tab in saffron, over the bottom safe area', () => {
  const {tree} = render('beat');
  expect(ids(tree, 'tab-')).toEqual(['tab-home', 'tab-beat', 'tab-add', 'tab-khata', 'tab-close']);
  const beat = tree.root.findAllByProps({testID: 'tab-beat'})[0];
  expect(beat.props.accessibilityState).toEqual({selected: true});
  expect(JSON.stringify(beat.findAll(n => n.props.style?.color === SAFFRON).length)).not.toBe('0');
  const home = tree.root.findAllByProps({testID: 'tab-home'})[0];
  expect(home.findAll(n => n.props.style?.color === SAFFRON)).toHaveLength(0); // inactive: grey
  // The bar takes the home-indicator inset; the screen above drops its own bottom inset.
  expect(tree.root.findAll(n => n.props.style?.paddingBottom === 34).length).toBeGreaterThan(0);
  expect(tree.root.findByType(SafeAreaView).props.edges).toEqual(['top']);
});

test('each tab opens its screen in one tap, on top of the dashboard; Home goes back to it', () => {
  const {tree, navigation} = render('home');
  press(tree, 'tab-home'); // already there: nothing
  expect(navigation.popTo).not.toHaveBeenCalled();
  press(tree, 'tab-beat');
  press(tree, 'tab-khata');
  press(tree, 'tab-close');
  expect(navigation.navigate.mock.calls).toEqual([['BeatDayList'], ['KhataDashboard'], ['DailyClose']]);
  expect(navigation.popTo).toHaveBeenCalledWith('Dashboard');
  const onKhata = render('khata');
  press(onKhata.tree, 'tab-home');
  expect(onKhata.navigation.popTo).toHaveBeenCalledWith('Dashboard');
  expect(onKhata.navigation.navigate).not.toHaveBeenCalled();
});

test('+ opens Quick Add with exactly its four rows, each opening its screen', () => {
  const {tree, navigation} = render('home');
  press(tree, 'tab-add');
  expect(JSON.stringify(tree.toJSON())).toContain('Quick Add');
  expect(ids(tree, 'feature-')).toEqual(['feature-newBill', 'feature-collect', 'feature-scanReceipt', 'feature-addExpense']);
  for (const row of ['feature-newBill', 'feature-collect', 'feature-scanReceipt', 'feature-addExpense']) {
    press(tree, 'tab-add');
    press(tree, row);
    expect(ids(tree, 'feature-')).toEqual([]); // the sheet closed
  }
  expect(navigation.navigate.mock.calls).toEqual([
    ['Customers', {then: 'bill'}], ['Customers', {then: 'collect'}], ['ReceiptCapture'], ['QuickAdd', {type: 'expense'}]]);
});

test('read-only accountant: no +; staff: no bar (their own home)', () => {
  mockCan = () => false;
  expect(ids(render('home').tree, 'tab-')).toEqual(['tab-home', 'tab-beat', 'tab-khata', 'tab-close']);
  mockRole = 'staff';
  const staff = render('home').tree;
  expect(ids(staff, 'tab-')).toEqual([]);
  expect(staff.root.findByType(SafeAreaView).props.edges).toEqual(['top', 'bottom']);
});

test('only the four main screens get the bar', () => {
  const layout = (name: string) => {
    let tree!: Tree;
    act(() => {
      tree = create(screenLayout({route: {name}, children: <Text>x</Text>,
        navigation: {...nav(), canGoBack: () => true, goBack: jest.fn()}}));
    });
    return ids(tree, 'tab-').length > 0;
  };
  expect(['Dashboard', 'BeatDayList', 'KhataDashboard', 'DailyClose'].map(layout)).toEqual([true, true, true, true]);
  expect(['Settings', 'Customers', 'Bill', 'Stock'].map(layout)).toEqual([false, false, false, false]);
});
