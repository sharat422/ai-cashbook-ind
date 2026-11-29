import AsyncStorage from '@react-native-async-storage/async-storage';
import {useEffect} from 'react';
import {AppState} from 'react-native';

import {notificationsRemote, type FeedItem} from '@features/notifications/data/notifications.remote';
import {tNow} from '@/i18n';
import {useInboxStore} from '@/services/notifications';
import {useAuthStore} from '@store/auth.store';
import {formatINR} from '@utils/currency';
import {formatDisplayDate} from '@utils/date';

const CHECK_INTERVAL_MS = 15 * 60_000;
/** A first pull (a new phone, a reinstall) only brings the last week's. */
const RECENT_MS = 7 * 86_400_000;
const cursorKey = (businessId: string) => `server-feed-after:${businessId}`;

/** In the phone's language where the app has the words; else the server's text. */
function words(n: FeedItem): {title: string; body: string} {
  const p = n.params;
  if (n.type === 'recurring_posted') {
    return {title: tNow('recurring.autoPostedTitle', {name: String(p.name)}),
      body: tNow(p.kind === 'income' ? 'recurring.autoPostedIncome' : 'recurring.autoPostedExpense', {
        amount: formatINR(Number(p.amount)), date: p.date ? formatDisplayDate(String(p.date)) : ''})};
  }
  if (n.type === 'reminder_failed') {
    return {title: tNow('reminders.failedTitle', {name: String(p.name)}), body: tNow('reminders.failedBody')};
  }
  return {title: n.title, body: n.body};
}

/**
 * The notifications the server raised for this person (the daily summary, a
 * reminder that didn't go, a recurring entry recorded by itself), into the
 * 🔔 inbox. Push and WhatsApp copies are sent by the server. Safe to call often.
 */
export async function pullServerNotifications(now: number = Date.now()): Promise<number> {
  const {token, business} = useAuthStore.getState();
  if (!token || !business) return 0;
  const after = await AsyncStorage.getItem(cursorKey(business.id));
  let items: FeedItem[];
  try {
    items = await notificationsRemote.feed(after ?? undefined);
  } catch {
    return 0; // offline: next time
  }
  const fresh = after ? items : items.filter(n => now - Date.parse(n.createdAt) < RECENT_MS);
  for (const n of fresh) {
    useInboxStore.getState().add({...words(n), data: {type: n.type, serverId: n.id}});
  }
  if (items.length) await AsyncStorage.setItem(cursorKey(business.id), items[items.length - 1].createdAt);
  return fresh.length;
}

/** Headless: pulls on launch, on every foreground and every 15 minutes while open. */
export function ServerNotificationsPuller(): null {
  useEffect(() => {
    void pullServerNotifications();
    const interval = setInterval(() => void pullServerNotifications(), CHECK_INTERVAL_MS);
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active') void pullServerNotifications();
    });
    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, []);
  return null;
}
