/**
 * W3 on the phone: the owner's beat performance report shows the server's
 * numbers — 64 / 75 / 48 for 32 of 50 visited and 24 ordered, 0% (not blank)
 * for a salesman with no visits — steps back a week, and exports Excel / PDF
 * of the same week.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';

import type {AdherenceReport} from '../data/adherence.remote';
import {BeatAdherenceScreen} from './screens/BeatAdherenceScreen';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('@components/ui/Skeleton', () => ({Skeleton: () => null}));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
const mockDownload = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('@api/download', () => ({downloadAndShare: (...a: unknown[]) => mockDownload(...a)}));
const s = (planned: number, visited: number, ordered: number, adherence: string, productive: string, strike: string) =>
  ({planned, visited, ordered, adherence, productive, strike});
const REPORT: AdherenceReport = {
  thisWeek: {from: '2026-11-30', to: '2026-12-06'}, lastWeek: {from: '2026-11-23', to: '2026-11-29'},
  total: {thisWeek: s(55, 32, 24, '58.2', '75', '43.6'), lastWeek: s(0, 0, 0, '0', '0', '0')},
  salesmen: [
    {userId: 'ravi', name: 'Ravi', thisWeek: s(50, 32, 24, '64', '75', '48'), lastWeek: s(0, 0, 0, '0', '0', '0'),
      days: [], beats: [{beatId: 'north', beatName: 'North', thisWeek: s(50, 32, 24, '64', '75', '48'), lastWeek: s(0, 0, 0, '0', '0', '0')}],
      reasons: {notVisited: {shop_closed: 6}, noOrder: {stock_enough: 5}}},
    {userId: 'sita', name: 'Sita', thisWeek: s(5, 0, 0, '0', '0', '0'), lastWeek: s(0, 0, 0, '0', '0', '0'),
      days: [], beats: [], reasons: {notVisited: {}, noOrder: {}}},
  ],
};
const mockReport = jest.fn(async (..._a: unknown[]) => REPORT);
jest.mock('@features/reports/data/adherence.remote', () => ({
  adherenceRemote: {
    report: (...a: unknown[]) => mockReport(...a),
    path: (week: string, kind: string) => `/reports/beat-adherence.${kind}?weekOf=${week}`,
  },
}));

const settle = () => act(async () => { await new Promise(res => setTimeout(res, 0)); });
const words = (node: ReactTestInstance) => node.findAll(n => (n.type as unknown) === 'Text').map(n =>
  [n.props.children].flat(Infinity).filter(x => typeof x === 'string' || typeof x === 'number').join('')).join('\n');

test("the server's numbers, 0% for no visits, a week back, and the same week exported", async () => {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity}}})}>
      <BeatAdherenceScreen />
    </QueryClientProvider>);
  });
  await settle();
  const ravi = words(r.root.findAll(n => n.props.testID === 'salesman-ravi')[0]);
  expect(ravi).toContain('Visited 32 of 50 · ordered 24');
  expect(ravi).toMatch(/64%[\s\S]*75%[\s\S]*48%/);
  expect(ravi).toContain('North: Adherence 64% · productive 75% · strike 48%');
  const sita = words(r.root.findAll(n => n.props.testID === 'salesman-sita')[0]);
  expect(sita).toMatch(/0%[\s\S]*0%[\s\S]*0%/); // not blank
  const reasons = words(r.root).match(/Not visited: .*/)?.[0];
  expect(reasons).toContain('Shop closed 6');

  const week = mockReport.mock.calls[0][0] as string;
  await act(async () => {
    r.root.findAll(n => n.props.accessibilityLabel === 'Previous week' && n.props.onPress)[0].props.onPress();
  });
  await settle();
  const back = mockReport.mock.calls[mockReport.mock.calls.length - 1][0] as string;
  expect(new Date(`${week}T00:00:00Z`).getTime() - new Date(`${back}T00:00:00Z`).getTime()).toBe(7 * 86_400_000);

  await act(async () => { r.root.findAll(n => n.props.testID === 'adherence-xlsx' && n.props.onPress)[0].props.onPress(); });
  await settle();
  expect(mockDownload).toHaveBeenCalledWith(`/reports/beat-adherence.xlsx?weekOf=${back}`, `Beat_adherence_${back}.xlsx`,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  act(() => r.unmount());
});
