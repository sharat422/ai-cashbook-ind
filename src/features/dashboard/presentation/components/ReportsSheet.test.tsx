import React from 'react';
import {act, create} from 'react-test-renderer';

import {ReportsSheet} from './ReportsSheet';

const mockNavigate = jest.fn();
let mockCan = (_p: string) => true;
jest.mock('@react-navigation/native', () => ({useNavigation: () => ({navigate: mockNavigate})}));
jest.mock('@features/auth/hooks', () => ({usePermissions: () => ({can: (p: string) => mockCan(p)})}));
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({bottom: 0})}));

const open = () => {
  const onClose = jest.fn();
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<ReportsSheet visible onClose={onClose} />);
  });
  return {tree, onClose};
};
const rows = (tree: ReturnType<typeof create>) => [...new Set(
  tree.root.findAll(n => typeof n.props.testID === 'string' && n.props.testID.startsWith('report-'))
    .map(n => n.props.testID as string))];

beforeEach(() => {
  mockNavigate.mockClear();
  mockCan = () => true;
});

/** The dashboard's Reports tab: a popup of report types; a tap opens that report. */
test('every report type, and a tap closes the popup and opens that report', () => {
  const {tree, onClose} = open();
  expect(rows(tree)).toEqual(['report-profit', 'report-daily', 'report-gst', 'report-stock', 'report-beats',
    'report-deliveries', 'report-reorder', 'report-schemes', 'report-khata']);
  expect(JSON.stringify(tree.toJSON())).toContain('Profit & loss');

  act(() => tree.root.findAllByProps({testID: 'report-gst'})[0].props.onPress());
  expect(onClose).toHaveBeenCalled();
  expect(mockNavigate).toHaveBeenCalledWith('GstReports');
  act(() => tree.root.findAllByProps({testID: 'report-schemes'})[0].props.onPress());
  expect(mockNavigate).toHaveBeenLastCalledWith('SchemeReport', {});
});

test('a report the role may not see is not offered', () => {
  mockCan = p => p !== 'reports.view';
  const {tree} = open();
  expect(rows(tree)).not.toContain('report-gst');
  expect(rows(tree)).not.toContain('report-beats');
  expect(rows(tree)).toContain('report-profit');
});
