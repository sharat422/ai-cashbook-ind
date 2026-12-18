import React from 'react';
import {ScrollView, View} from 'react-native';

import {Button, Screen, Text} from '@components/ui';
import {istDate, todayIST} from '@utils/date';
import type {Beat} from '@features/beats/data/beats.remote';
import {useDayList} from '@features/beats/presentation/hooks';
import {useVisitQueue} from '@features/beats/data/visitQueue';
import {useT} from '@/i18n';
import {confirmLogout} from '@features/sync/syncStatus';
import {SyncStatusBar} from '@features/sync/presentation/SyncStatusBar';
import type {AppScreenProps} from '@navigation/types';
import {useAuthStore} from '@store/auth.store';

/**
 * Home screen for the **staff** role (add-only). Staff can record transactions
 * but have no access to dashboards, lists, reports or settings — so we show a
 * focused set of "add" actions instead of the full dashboard.
 */
export function StaffHome({
  navigation,
}: Pick<AppScreenProps<'Dashboard'>, 'navigation'>): React.JSX.Element {
  const t = useT();
  const business = useAuthStore(s => s.business);
  const day = useDayList();
  const pending = useVisitQueue(s => s.pending);
  const beats: Beat[] | undefined = day.data;
  const today = todayIST();
  const next = beats?.flatMap(beat => beat.retailers.map(shop => ({beat, shop})))
    .find(({beat, shop}) => !shop.todayVisit && !pending.some(v =>
      v.beatId === beat.id && v.customerId === shop.customerId && !v.lastError && istDate(new Date(v.visitedAt)) === today));
  const logout = useAuthStore(s => s.logout);

  const onLogout = () => {
    confirmLogout(t, logout);
  };

  return (
    <Screen scroll={false}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}>
        <Text variant="caption">{t('dashboard.welcome')}</Text>
        <Text variant="title" className="mt-1">
          {business?.businessName ?? t('dashboard.yourBusiness')}
        </Text>
        <Text variant="subtitle" className="mt-1">
          {t('staff.subtitle')}
        </Text>
        <SyncStatusBar />

        <View className="mt-8" style={{gap: 12}}>
          <Button
            title={t('beats.todayTitle')}
            onPress={() => navigation.navigate('BeatDayList')}
          />
          {day.isError || day.isPaused ? (
            <Button title={t('home.unavailable') + ' · ' + t('common.retry')} variant="ghost" onPress={() => void day.refetch()} />
          ) : day.isLoading ? <Text variant="caption">{t('common.loading')}</Text> :
            next ? (
              <View testID="staff-next" className="gap-3 rounded-2xl border border-border bg-white p-4">
                <Text variant="caption">{next.beat.name} · {t('home.nextShop')}</Text>
                <Text variant="label">{next.shop.fullName}</Text>
                <Button testID="staff-collect" title={t('home.collect')} onPress={() =>
                  navigation.navigate('BeatDayList', {beatId: next.beat.id, collectCustomerId: next.shop.customerId})} />
                <Button testID="staff-order" title={t('order.book')} variant="secondary" onPress={() =>
                  navigation.navigate('Bill', {customer: {id: next.shop.customerId, fullName: next.shop.fullName},
                    beatId: next.beat.id, book: true})} />
              </View>
            ) : !day.data?.length ? <Text variant="caption">{t('beats.noBeatToday')}</Text> : null}
          <Button
            title={t('beats.ledgerTitle')}
            variant="secondary"
            onPress={() => navigation.navigate('BeatLedger')}
          />
          <Button
            title={t('close.title')}
            variant="secondary"
            onPress={() => navigation.navigate('DailyClose')}
          />
          <Button
            title={t('stock.myVan')}
            variant="secondary"
            onPress={() => navigation.navigate('VanStock')}
          />
          <Button
            title={t('dashboard.aiEntry')}
            onPress={() => navigation.navigate('AITransaction')}
          />
          <Button
            title={t('dashboard.addTransaction')}
            onPress={() => navigation.navigate('QuickAdd')}
          />
          <Button
            title={t('dashboard.scanReceipt')}
            variant="secondary"
            onPress={() => navigation.navigate('ReceiptCapture')}
          />
        </View>

        <View className="mt-10">
          <Button
            title={t('common.logout')}
            variant="ghost"
            onPress={onLogout}
          />
        </View>
      </ScrollView>
    </Screen>
  );
}
