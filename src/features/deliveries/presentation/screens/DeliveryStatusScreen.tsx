import React, {useState} from 'react';
import {Pressable, RefreshControl, ScrollView, View} from 'react-native';

import {DateField} from '@components/form';
import {EmptyState, ErrorState, Screen, Skeleton, Text} from '@components/ui';
import type {DeliveryStatus} from '@features/deliveries/data/deliveries.remote';
import {useDeliveryStatus} from '@features/deliveries/presentation/hooks';
import {useT, type TKey} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {formatTimestamp, todayIST} from '@utils/date';
import {OUTCOME_STYLE} from './DriverDayScreen';

/**
 * The owner's view of a delivery day (W2): per beat, each order out with a driver
 * and what happened — delivered / short / refused / not attempted, or no outcome
 * yet — and each driver's day, closed or not. A driver opens their settlement.
 */
export function DeliveryStatusScreen({navigation}: AppScreenProps<'DeliveryStatus'>): React.JSX.Element {
  const t = useT();
  const [date, setDate] = useState(todayIST());
  const status = useDeliveryStatus(date);
  const s: DeliveryStatus | undefined = status.data;
  return (
    <Screen scroll={false}>
      <ScrollView contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}
        refreshControl={<RefreshControl refreshing={status.isRefetching} onRefresh={() => status.refetch()} />}>
        <Text variant="title">{t('deliveryStatus.title')}</Text>
        <View className="mt-3"><DateField value={date} onChange={setDate} /></View>

        {status.isLoading ? <Skeleton className="mt-4 h-32 w-full" />
          : status.isError ? <ErrorState onRetry={() => status.refetch()} retrying={status.isFetching} />
          : s && s.beats.length === 0 ? <EmptyState icon="🚚" title={t('day.empty')} />
          : null}

        {s && s.drivers.length > 0 ? (
          <View className="mt-4 rounded-2xl border border-border bg-white p-4" style={{gap: 6}}>
            <Text variant="label">{t('deliveryStatus.drivers')}</Text>
            {s.drivers.map(dr => (
              <Pressable key={dr.userId} testID={`driver-${dr.userId}`} accessibilityRole="button"
                onPress={() => navigation.navigate('DriverDay', {userId: dr.userId, date})}
                className="flex-row items-center justify-between py-1">
                <Text className="text-sm font-semibold text-primary">🚚 {dr.name}</Text>
                <Text className={`text-xs ${dr.closedAt ? 'text-green-700' : dr.missing ? 'text-red-600' : 'text-slate-600'}`}>
                  {dr.closedAt ? t('deliveryStatus.closed', {time: formatTimestamp(dr.closedAt)})
                    : t('deliveryStatus.open', {count: dr.missing})}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        {(s?.beats ?? []).map(b => (
          <View key={b.beatId ?? 'none'} testID={`status-beat-${b.beatId ?? 'none'}`} className="mt-5">
            <Text className="text-lg font-bold text-slate-900">{b.beatName ?? t('order.noBeat')}</Text>
            <Text variant="caption">
              {t('deliveryStatus.counts', {delivered: b.counts.delivered, short: b.counts.short, refused: b.counts.refused,
                notAttempted: b.counts.not_attempted, pending: b.counts.pending})}
            </Text>
            {b.orders.map(o => (
              <View key={o.orderId} className="mt-2 flex-row items-center justify-between rounded-xl border border-border bg-white px-3 py-2">
                <View className="flex-1">
                  <Text className="text-sm font-semibold text-slate-900">{o.customerName}</Text>
                  <Text variant="caption">
                    🚚 {o.driverName}{o.reason ? ` · ${t(`pod.reason.${o.reason}` as TKey)}` : ''}
                  </Text>
                </View>
                <Text className={`rounded-full px-2 py-0.5 text-xs ${OUTCOME_STYLE[o.status]}`}>
                  {o.status === 'pending' ? t('day.noOutcome') : t(`pod.outcome.${o.status}` as TKey)}
                </Text>
              </View>
            ))}
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}
