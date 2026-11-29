import React, {useEffect} from 'react';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS} from '@features/auth/rbac';
import type {AppScreenProps} from '@navigation/types';
import {FlatList, Pressable, View} from 'react-native';

import {EmptyState, Screen, Text} from '@components/ui';
import {useInboxStore, type AppNotification} from '@/services/notifications';
import {useT} from '@/i18n';
import {formatTimestampDate} from '@utils/date';

function NotificationRow({item}: {item: AppNotification}): React.JSX.Element {
  return (
    <View className="rounded-xl border border-border bg-white px-4 py-3">
      <View className="flex-row items-center">
        {!item.read ? (
          <View className="mr-2 h-2 w-2 rounded-full bg-primary" />
        ) : null}
        <Text className="flex-1 font-semibold text-slate-900" numberOfLines={1}>
          {item.title}
        </Text>
      </View>
      <Text className="mt-1 text-sm text-slate-700">{item.body}</Text>
      <Text variant="caption" className="mt-1">
        {formatTimestampDate(item.createdAt)}
      </Text>
    </View>
  );
}

/** In-app notification inbox (the default delivery channel). */
export function NotificationsScreen({navigation}: Partial<AppScreenProps<'Notifications'>> = {}): React.JSX.Element {
  const t = useT();
  const canSet = usePermissions().can(PERMISSIONS.SETTINGS_MANAGE);
  const notifications = useInboxStore(state => state.notifications);
  const markAllRead = useInboxStore(state => state.markAllRead);
  const clear = useInboxStore(state => state.clear);

  // Mark everything read once the inbox is opened.
  useEffect(() => {
    markAllRead();
  }, [markAllRead]);

  return (
    <Screen scroll={false}>
      <View className="flex-1 py-8">
        <View className="mb-4 flex-row items-center justify-between">
          <Text variant="title">{t('notifications.title')}</Text>
          {canSet && navigation ? (
            <Pressable testID="open-notif-prefs" accessibilityLabel={t('notifPrefs.title')}
              onPress={() => navigation.navigate('NotificationPrefs')}>
              <Text className="text-lg">⚙️</Text>
            </Pressable>
          ) : null}
          {notifications.length > 0 ? (
            <Pressable onPress={clear}>
              <Text className="text-sm font-semibold text-danger">
                {t('notifications.clearAll')}
              </Text>
            </Pressable>
          ) : null}
        </View>

        <FlatList
          className="flex-1"
          data={notifications}
          keyExtractor={item => item.id}
          showsVerticalScrollIndicator={false}
          ItemSeparatorComponent={() => <View className="h-2" />}
          ListEmptyComponent={
            <View className="mt-16">
              <EmptyState
                icon="🔔"
                title={t('notifications.emptyTitle')}
                message={t('notifications.emptyMsg')}
              />
            </View>
          }
          renderItem={({item}) => <NotificationRow item={item} />}
        />
      </View>
    </Screen>
  );
}
