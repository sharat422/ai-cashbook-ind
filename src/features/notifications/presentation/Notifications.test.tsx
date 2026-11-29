/**
 * Notifications on the phone: the server's notifications come into the 🔔 inbox
 * (in the phone's language where the app has the words), each once; the inbox
 * keeps well over 50; the settings screen switches a type's channels.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import type {FeedItem, NotificationPrefs} from '@features/notifications/data/notifications.remote';
import {useInboxStore} from '@/services/notifications';
import {useAuthStore} from '@store/auth.store';
import {NotificationPrefsScreen} from './screens/NotificationPrefsScreen';
import {pullServerNotifications} from './ServerFeed';

jest.setTimeout(60_000);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('@components/ui/Skeleton', () => ({Skeleton: () => null}));
const mockFeed = jest.fn();
const mockSave = jest.fn();
let mockPrefs: NotificationPrefs;
jest.mock('@features/notifications/data/notifications.remote', () => ({
  NOTIFICATION_TYPES: ['daily_summary', 'reminder_failed', 'recurring_posted'],
  NOTIFICATION_CHANNELS: ['push', 'whatsapp', 'in_app'],
  notificationsRemote: {
    feed: (...a: unknown[]) => mockFeed(...a),
    prefs: async () => mockPrefs,
    savePrefs: (b: unknown) => mockSave(b),
  },
}));

const item = (id: string, over: Partial<FeedItem>): FeedItem => ({id, type: 'daily_summary', title: '🟢 Today: ₹500.00 profit',
  body: 'Income: ₹500.00 · Expense: ₹0.00', params: {}, businessId: 'b1', createdAt: new Date().toISOString(), ...over});

beforeEach(async () => {
  await AsyncStorage.clear();
  useInboxStore.setState({notifications: []});
  useAuthStore.setState({token: 't', preferredLanguage: 'en', business: {id: 'b1', businessName: 'Gupta Traders', role: 'owner'}} as never);
  mockFeed.mockReset();
});

test("the server's notifications come into the inbox once, in the phone's words", async () => {
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
  mockFeed.mockResolvedValueOnce([
    item('n0', {createdAt: old}), // a new phone: last week's only
    item('n1', {}),
    item('n2', {type: 'recurring_posted', title: 'x', body: 'y',
      params: {name: 'Shop rent', amount: 10000, kind: 'expense', date: '2026-11-29'}}),
    item('n3', {type: 'reminder_failed', params: {name: 'Gupta Stores'}}),
  ]);
  expect(await pullServerNotifications()).toBe(3);
  const titles = useInboxStore.getState().notifications.map(n => n.title);
  expect(titles).toEqual(["⚠️ Reminder to Gupta Stores didn't go", '🔁 Shop rent recorded', '🟢 Today: ₹500.00 profit']);
  expect(useInboxStore.getState().notifications[1].body).toBe('₹10,000 expense recorded automatically for 29 Nov 2026.');

  mockFeed.mockResolvedValueOnce([]);
  await pullServerNotifications();
  expect(mockFeed).toHaveBeenLastCalledWith(expect.any(String)); // only what came after the last one
  expect(useInboxStore.getState().notifications).toHaveLength(3);
});

test('signed out or offline: nothing pulled, nothing lost', async () => {
  mockFeed.mockRejectedValueOnce(new Error('offline'));
  expect(await pullServerNotifications()).toBe(0);
  useAuthStore.setState({token: null} as never);
  expect(await pullServerNotifications()).toBe(0);
});

test('the inbox keeps far more than 50', () => {
  for (let i = 0; i < 120; i++) useInboxStore.getState().add({title: `n${i}`, body: ''});
  expect(useInboxStore.getState().notifications).toHaveLength(120);
});

test('the settings screen switches one channel of one type', async () => {
  const on = {push: true, whatsapp: false, in_app: true};
  mockPrefs = {types: {daily_summary: on, reminder_failed: on, recurring_posted: on}, dailySummaryHour: 20,
    pushReady: false, whatsappReady: false};
  mockSave.mockReset().mockResolvedValue({...mockPrefs, types: {...mockPrefs.types, daily_summary: {...on, push: false}}});
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <NotificationPrefsScreen />
    </QueryClientProvider>);
  });
  await act(async () => { await new Promise(res => setTimeout(res, 20)); });
  const chip = (id: string) => r.root.findAll(n => n.props.testID === id && n.props.onPress)[0];
  expect(chip('prefs-daily_summary-push').props.selected).toBe(true);
  await act(async () => chip('prefs-daily_summary-push').props.onPress());
  expect(mockSave).toHaveBeenCalledWith({types: {daily_summary: {push: false}}});
  await act(async () => { await new Promise(res => setTimeout(res, 10)); });
  expect(chip('prefs-daily_summary-push').props.selected).toBe(false);
  act(() => r.unmount());
});
