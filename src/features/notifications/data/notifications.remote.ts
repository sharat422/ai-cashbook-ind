import {apiRequest} from '@api/client';

/**
 * Server notifications (backend/app/alerts.py):
 *   GET/PUT /notifications/preferences   per type, which channels; the daily summary's hour
 *   GET     /notifications/feed?after=   the in-app ones, for the 🔔 inbox
 *   POST/DELETE /push/tokens             this phone's push token (once the push SDK is in)
 */
export const NOTIFICATION_TYPES = ['daily_summary', 'reminder_failed', 'recurring_posted'] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
export const NOTIFICATION_CHANNELS = ['push', 'whatsapp', 'in_app'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export interface NotificationPrefs {
  types: Record<NotificationType, Record<NotificationChannel, boolean>>;
  /** IST hour the daily summary goes (0–23). */
  dailySummaryHour: number;
  /** Push is set up on the server (FCM); WhatsApp to the owner too. */
  pushReady: boolean;
  whatsappReady: boolean;
}

export interface FeedItem {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  params: Record<string, string | number>;
  businessId: string;
  createdAt: string;
}

export const notificationsRemote = {
  prefs: () => apiRequest<NotificationPrefs>('/notifications/preferences', {method: 'GET'}),
  savePrefs: (body: {types?: Partial<Record<NotificationType, Partial<Record<NotificationChannel, boolean>>>>;
    dailySummaryHour?: number}) => apiRequest<NotificationPrefs>('/notifications/preferences', {method: 'PUT', body}),
  feed: (after?: string) =>
    apiRequest<FeedItem[]>(`/notifications/feed${after ? `?after=${encodeURIComponent(after)}` : ''}`, {method: 'GET'}),
  registerToken: (token: string, platform: 'android' | 'ios') =>
    apiRequest<{registered: boolean}>('/push/tokens', {method: 'POST', body: {token, platform}}),
  forgetToken: (token: string, platform: 'android' | 'ios') =>
    apiRequest<{registered: boolean}>('/push/tokens', {method: 'DELETE', body: {token, platform}}),
};
