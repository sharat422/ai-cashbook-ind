import React from 'react';
import {Alert, View} from 'react-native';

import {FilterChip} from '@components/filters';
import {ErrorState, Screen, Skeleton, Text} from '@components/ui';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannel,
  type NotificationType,
} from '@features/notifications/data/notifications.remote';
import {useNotificationPrefs} from '@features/notifications/presentation/hooks';
import {useT, type TKey} from '@/i18n';

/**
 * Settings → Notification settings: for each kind of notification, which
 * channels — push to this phone, WhatsApp to your own number, the 🔔 inbox —
 * and the daily summary's hour. Saved on the server, so it holds on every phone.
 */
export function NotificationPrefsScreen(): React.JSX.Element {
  const t = useT();
  const {prefs, query, save} = useNotificationPrefs();
  const toggle = (kind: NotificationType, channel: NotificationChannel) => {
    if (!prefs) return;
    save.mutate({types: {[kind]: {[channel]: !prefs.types[kind][channel]}}}, {
      onError: e => Alert.alert(t('form.couldNotSave'), e instanceof Error ? e.message : t('common.tryAgainMsg')),
    });
  };

  return (
    <Screen>
      <View className="py-6" style={{gap: 14}}>
        <Text variant="title">{t('notifPrefs.title')}</Text>
        <Text variant="subtitle">{t('notifPrefs.subtitle')}</Text>
        {query.isLoading ? <Skeleton className="h-40 w-full" /> : query.isError || !prefs ? (
          <ErrorState onRetry={() => query.refetch()} retrying={query.isFetching} />
        ) : (
          <>
            {NOTIFICATION_TYPES.map(kind => (
              <View key={kind} testID={`prefs-${kind}`} className="rounded-2xl border border-border bg-white p-4" style={{gap: 8}}>
                <Text className="text-base font-semibold">{t(`notifPrefs.type.${kind}` as TKey)}</Text>
                <View className="flex-row flex-wrap" style={{gap: 8}}>
                  {NOTIFICATION_CHANNELS.map(channel => (
                    <FilterChip key={channel} testID={`prefs-${kind}-${channel}`}
                      label={t(`notifPrefs.channel.${channel}` as TKey)}
                      selected={prefs.types[kind][channel]} onPress={() => toggle(kind, channel)} />
                  ))}
                </View>
                {kind === 'daily_summary' ? (
                  <Text variant="caption">{t('notifPrefs.summaryAt', {hour: `${String(prefs.dailySummaryHour).padStart(2, '0')}:00`})}</Text>
                ) : null}
              </View>
            ))}
            {!prefs.pushReady ? <Text variant="caption">{t('notifPrefs.pushNotReady')}</Text> : null}
            {!prefs.whatsappReady ? <Text variant="caption">{t('notifPrefs.whatsappNotReady')}</Text> : null}
          </>
        )}
      </View>
    </Screen>
  );
}
