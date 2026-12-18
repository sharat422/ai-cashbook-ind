import React from 'react';
import {act, create} from 'react-test-renderer';

import {TodaysWork} from './TodaysWork';

const mockNavigate = jest.fn();
let mockCan = (_p: string) => true;
let mockBeats: {data?: {retailers: unknown[]}[]; isError?: boolean} = {};
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({navigate: mockNavigate})}));
jest.mock('@features/auth/hooks', () => ({usePermissions: () => ({can: (p: string) => mockCan(p)})}));
jest.mock('@features/beats/presentation/hooks', () => ({useDayList: () => mockBeats}));

type Tree = ReturnType<typeof create>;
const render = (): Tree => {
  let tree!: Tree;
  act(() => {
    tree = create(<TodaysWork />);
  });
  return tree;
};
const tiles = (tree: Tree) => [...new Set(
  tree.root.findAll(n => typeof n.props.testID === 'string' && n.props.testID.startsWith('work-'))
    .map(n => n.props.testID as string))];

beforeEach(() => {
  mockNavigate.mockClear();
  mockCan = () => true;
  mockBeats = {data: [{retailers: Array(5).fill({})}, {retailers: Array(7).fill({})}]};
});

test('four tiles, one tap each to the real screen; the beat tile counts today\'s shops', () => {
  const tree = render();
  expect(tiles(tree)).toEqual(['work-beat', 'work-bill', 'work-collect', 'work-close']);
  expect(JSON.stringify(tree.toJSON())).toContain('12 shops in order');
  expect(JSON.stringify(tree.toJSON())).toContain('Not a GST invoice');
  const tap = (id: string) => act(() => tree.root.findAllByProps({testID: id})[0].props.onPress());
  tap('work-beat');
  tap('work-bill');
  tap('work-collect');
  tap('work-close');
  expect(mockNavigate.mock.calls).toEqual([
    ['BeatDayList'], ['Customers', {then: 'bill'}], ['Customers', {then: 'collect'}], ['DailyClose']]);
});

test('no beat today says so; while loading, no number is made up', () => {
  mockBeats = {data: []};
  expect(JSON.stringify(render().toJSON())).toContain('No beat today');
  mockBeats = {};
  const loading = JSON.stringify(render().toJSON());
  expect(loading).not.toMatch(/\d+ shops/);
});

test('the accountant (read-only) gets no New Bill or Collect Payment', () => {
  mockCan = () => false;
  expect(tiles(render())).toEqual(['work-beat', 'work-close']);
});
