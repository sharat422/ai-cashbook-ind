import {useQuery} from '@tanstack/react-query';
import React, {useState} from 'react';
import {Pressable, View} from 'react-native';

import {apiRequest} from '@api/client';
import {Button, Text} from '@components/ui';
import {beatsRemote} from '@features/beats/data/beats.remote';
import {BEATS_KEY} from '@features/beats/presentation/hooks';
import {PromisesDueCard} from '@features/beats/presentation/components/PromisesDue';
import type {AppScreenProps} from '@navigation/types';
import {useAuthStore} from '@store/auth.store';
import {todayIST} from '@utils/date';
import {useT} from '@/i18n';
import {SummaryCard} from './SummaryCard';

type Navigation = AppScreenProps<'Dashboard'>['navigation'];
type Attention = {upi: number; shortOrders: number; openBeats: string[]};

export function OwnerWork({navigation, collected, outstanding, overdue, loading, retry}: {
  navigation: Navigation; collected: number | null; outstanding: number | null; overdue: number | null;
  loading: boolean; retry: () => void;
}) {
  const t = useT();
  return (
    <View className="mt-4 gap-3">
      <View className="flex-row">
        <SummaryCard label={t('home.collectedToday')} amount={collected} accent="income" />
      </View>
      <View className="flex-row gap-2">
        <SummaryCard label={t('home.f.outstanding')} amount={outstanding} />
        <SummaryCard label={t('business.overdue')} amount={overdue} />
      </View>
      {collected === null && (loading ? <Text variant="caption">{t('common.loading')}</Text> :
        <Button title={t('home.unavailable') + ' · ' + t('common.retry')} variant="ghost" onPress={retry} />)}
      <Button testID="owner-collect" title={t('home.collect')}
        onPress={() => navigation.navigate('Customers', {then: 'collect'})} />
      <Button testID="owner-order" title={t('order.book')} variant="secondary"
        onPress={() => navigation.navigate('Customers', {then: 'order'})} />
    </View>
  );
}

export function NeedsAttention({navigation, online}: {navigation: Navigation; online: boolean}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const business = useAuthStore(s => s.business?.id);
  const counts = useQuery({queryKey: ['dashboard-attention', business, todayIST()],
    queryFn: () => apiRequest<Attention>('/dashboard/attention'), enabled: online, retry: 1, refetchOnReconnect: 'always'});
  const due = useQuery({queryKey: [BEATS_KEY, 'promises-due', business],
    queryFn: () => beatsRemote.promisesDue(), enabled: online, retry: 1, refetchOnReconnect: 'always'});
  const data = online && !counts.isError ? counts.data : undefined;
  const promises = online && !due.isError ? due.data : undefined;
  const rows = [
    {key: 'upi', label: t('home.upiPending'), count: data?.upi, open: () => navigation.navigate('Reconciliation')},
    {key: 'promises', label: t('promises.title'), count: promises?.length, open: () => setExpanded(v => !v)},
    {key: 'orders', label: t('home.shortOrders'), count: data?.shortOrders, open: () => navigation.navigate('OrderQueue')},
    {key: 'close', label: t('home.openBeats'), count: data?.openBeats.length,
      open: () => navigation.navigate('DailyClose', {beatId: data?.openBeats[0]})},
  ].filter(row => row.count !== 0);
  if (!rows.length) {return null;}
  return (
    <View testID="needs-attention" className="mt-4 rounded-2xl border border-border bg-white p-4">
      <Text variant="label">{t('home.attention')}</Text>
      {rows.map(row => {
        const loading = online && (row.key === 'promises' ? due.isLoading : counts.isLoading);
        return (
          <Pressable key={row.key} testID={'attention-' + row.key} accessibilityRole="button"
            className="min-h-[48px] flex-row items-center justify-between gap-2 border-b border-border"
            disabled={loading || !online} onPress={row.count === undefined
              ? () => void (row.key === 'promises' ? due : counts).refetch() : row.open}>
            <Text className="flex-1 text-sm">{row.label}</Text>
            <Text className="text-sm font-semibold text-primary">
              {row.count ?? (loading ? t('common.loading') : t('home.unavailable'))}
              {row.count !== undefined ? ' ›' : online && !loading ? ' · ' + t('common.retry') : ''}
            </Text>
          </Pressable>
        );
      })}
      {expanded && !!promises?.length && <PromisesDueCard />}
    </View>
  );
}
