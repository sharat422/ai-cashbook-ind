import {useFocusEffect} from '@react-navigation/native';
import {useQueryClient} from '@tanstack/react-query';
import React, {useCallback, useMemo, useRef, useState} from 'react';
import {Pressable, RefreshControl, ScrollView, View} from 'react-native';

import {Button, ErrorState, Screen, Text} from '@components/ui';
import type {EntryDetail} from '@features/transactions/domain/entities';
import {
  FeatureTypes,
  StaffHome,
  SummaryCard,
  SummarySkeleton,
  SummaryWidgets,
  TodaysWork,
} from '@features/dashboard/presentation/components';
import {usePermissions} from '@features/auth/hooks';
import {useDashboardSummary} from '@features/dashboard/presentation/hooks/useDashboardSummary';
import {DeviceIntegrityBanner} from '@features/security/presentation/DeviceIntegrityBanner';
import {useExpenseStore} from '@features/expense/presentation/store/expense.store';
import {useIncomeStore} from '@features/income/presentation/store/income.store';
import type {TrendPoint} from '@features/khata/domain/entities';
import {useKhataSummary} from '@features/khata/presentation/hooks/useKhataSummary';
import {useUnreadCount} from '@/services/notifications';
import {tNow, useT} from '@/i18n';
import {PERMISSIONS} from '@features/auth/rbac';
import {confirmLogout} from '@features/sync/syncStatus';
import {SyncStatusBar} from '@features/sync/presentation/SyncStatusBar';
import {MonthEndCard} from '@features/stock/presentation/MonthEndCard';
import {OwnerWork, NeedsAttention} from '../components/OwnerWork';
import {useConnectivity} from '@features/income/presentation/hooks/useConnectivity';
import {BEATS_KEY} from '@features/beats/presentation/hooks';
import {ExportAlertBanner} from '@features/team/presentation/ExportAlertBanner';
import {categoryLabel} from '@/i18n/labels';
import type {SyncStatus} from '@/shared/types/attachment';
import type {AppScreenProps} from '@navigation/types';
import {useAuthStore} from '@store/auth.store';
import {colors} from '@theme/colors';
import {formatINR} from '@utils/currency';
import {formatDisplayDate, todayIST} from '@utils/date';

/** Cap recent activity so a long history never bloats the render tree. */
const RECENT_LIMIT = 8;

interface ActivityItem {
  id: string;
  kind: 'income' | 'expense';
  title: string;
  date: string;
  amount: number;
  createdAt: string;
  syncStatus: SyncStatus;
  /** What the Entry details screen shows when the row is tapped. */
  entry: EntryDetail;
}

/**
 * Owners lead with collections and tasks. Accountants keep the read-only summary.
 */
export function DashboardScreen({
  navigation,
}: AppScreenProps<'Dashboard'>): React.JSX.Element {
  const {role} = usePermissions();
  return role === 'staff' ? <StaffHome navigation={navigation} /> : <OwnerDashboard navigation={navigation} />;
}

function OwnerDashboard({navigation}: Pick<AppScreenProps<'Dashboard'>, 'navigation'>): React.JSX.Element {
  const t = useT();
  const {can} = usePermissions();
  // Accountants are read-only: no add / scan / categorise / cash-count actions.
  const canAdd = can(PERMISSIONS.ENTRY_CREATE);
  const online = useConnectivity();
  const qc = useQueryClient();
  const [more, setMore] = useState(false);
  const refreshWork = useCallback(() => {
    if (canAdd) {
      void qc.invalidateQueries({queryKey: ['dashboard-attention']});
      void qc.invalidateQueries({queryKey: [BEATS_KEY]});
    }
  }, [canAdd, qc]);
  const business = useAuthStore(state => state.business);
  const logout = useAuthStore(state => state.logout);
  const incomes = useIncomeStore(state => state.entries);
  const expenses = useExpenseStore(state => state.entries);
  const unreadCount = useUnreadCount();

  const {data, isLoading, isError, error, refetch, isRefetching} =
    useDashboardSummary();

  const activity = useMemo<ActivityItem[]>(() => {
    const merged: ActivityItem[] = [
      ...incomes.map(e => ({
        id: e.id,
        kind: 'income' as const,
        title: categoryLabel(t, e.category),
        date: e.date,
        amount: e.amount,
        createdAt: e.createdAt,
        syncStatus: e.syncStatus,
        entry: {id: e.syncStatus === 'synced' ? e.id : undefined, kind: 'income' as const, amount: e.amount, category: e.category, date: e.date, notes: e.notes,
          attachmentUrl: e.attachmentUrl, attachmentUri: e.attachment?.uri, syncStatus: e.syncStatus},
      })),
      ...expenses.map(e => ({
        id: e.id,
        kind: 'expense' as const,
        title: e.vendor ? `${categoryLabel(t, e.category)} · ${e.vendor}` : categoryLabel(t, e.category),
        date: e.date,
        amount: e.amount,
        createdAt: e.createdAt,
        syncStatus: e.syncStatus,
        entry: {id: e.syncStatus === 'synced' ? e.id : undefined, purchase: !!e.purchaseId, kind: 'expense' as const, amount: e.amount, category: e.category, date: e.date, vendor: e.vendor,
          notes: e.notes, attachmentUrl: e.attachmentUrl, attachmentUri: e.attachment?.uri, syncStatus: e.syncStatus},
      })),
    ];
    return merged
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, RECENT_LIMIT);
  }, [incomes, expenses, t]);

  // Collected today, credit given today and outstanding come from the khata (the
  // server's ledger). Without confirmed figures the cards show a dash.
  const today = todayIST();
  const khata = useKhataSummary(useMemo(() => ({from: today, to: today, branch: 'all', business: 'all'}), [today]));
  const ledger = online && !khata.isError && khata.data?.source === 'remote' ? khata.data : null;
  const figures = data ? {
    cashInHand: data.cashBalance,
    collectedToday: ledger ? ledger.todayCollections : null,
    creditToday: ledger ? (ledger.trend.find((p: TrendPoint) => p.date === today)?.billed ?? 0) : null,
    outstanding: ledger ? ledger.totalReceivable : null,
  } : null;
  // A payment or bill saved elsewhere changes the khata: fetch it again on every return here.
  const refetchKhata = khata.refetch;
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) {
      firstFocus.current = false; // the query's own first fetch covers the first visit
      return;
    }
    refreshWork();
    void refetchKhata();
  }, [refetchKhata, refreshWork]));

  const onRefresh = useCallback(() => {
    refreshWork();
    refetch();
    void refetchKhata();
  }, [refetch, refetchKhata, refreshWork]);

  const onLogout = () => {
    confirmLogout(t, logout);
  };

  const showSkeleton = isLoading && !data;
  const showError = isError && !data;

  return (
    <Screen scroll={false}>
      <ScrollView
        className="flex-1"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }>
        {/* Header */}
        <View className="flex-row items-start justify-between">
          <View className="flex-1 pr-3">
            <Text variant="caption">{t('dashboard.welcome')}</Text>
            <Text variant="title" className="mt-1">
              {business?.businessName ?? t('dashboard.yourBusiness')}
            </Text>
          </View>
          <View className="flex-row items-center" style={{gap: 8}}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('dashboard.notifications')}
              onPress={() => navigation.navigate('Notifications')}
              className="min-h-[48px] min-w-[48px] items-center justify-center rounded-full border border-border bg-white">
              <Text className="text-lg">🔔</Text>
              {unreadCount > 0 ? (
                <View className="absolute -right-1 -top-1 h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1">
                  <Text className="text-[10px] font-bold text-white">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </Text>
                </View>
              ) : null}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('dashboard.settings')}
              onPress={() => navigation.navigate('Settings')}
              className="min-h-[48px] min-w-[48px] items-center justify-center rounded-full border border-border bg-white">
              <Text className="text-lg">⚙️</Text>
            </Pressable>
          </View>
        </View>
        {canAdd ? (
          <>
            <OwnerWork navigation={navigation} collected={ledger?.todayCollections ?? null}
              outstanding={ledger?.totalReceivable ?? null} overdue={ledger?.overdueAmount ?? null}
              loading={online && khata.isLoading} retry={onRefresh} />
            <SyncStatusBar />
            <NeedsAttention navigation={navigation} online={online} />
            <Button testID="home-more" className="mt-4" variant="secondary"
              title={t('home.more') + (more ? '  −' : '  +')} onPress={() => setMore(v => !v)} />
          </>
        ) : null}
        {(!canAdd || more) && <>
        {/* Secondary figures and administration. */}
        <View className="mt-5">
          {showSkeleton ? (
            <SummarySkeleton />
          ) : showError ? (
            <ErrorState
              message={error?.message}
              onRetry={onRefresh}
              retrying={isRefetching}
            />
          ) : figures ? (
            <>
              {data?.source === 'local' ? (
                <Text className="mb-2 text-xs font-medium text-amber-700">
                  {t('dashboard.localFigures')}
                </Text>
              ) : null}
              {canAdd ? (
                <View className="flex-row gap-2">
                  <SummaryCard label={t('home.cashInHand')} amount={figures.cashInHand} accent="balance" />
                  <SummaryCard label={t('home.creditToday')} amount={figures.creditToday} />
                </View>
              ) : <SummaryWidgets figures={figures} />}
            </>
          ) : null}
        </View>

        {!canAdd && <SyncStatusBar />}
        <TodaysWork />
        <FeatureTypes />
        </>}

        {canAdd ? null : (
          <Text testID="read-only-banner" className="mt-4 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
            {t('access.readOnlyBanner')}
          </Text>
        )}
        {/* AC4: an accountant exported something: the owner is told (the export already happened). */}
        <ExportAlertBanner onOpen={() => navigation.navigate('AccountantActivity', {})} />
        {can(PERMISSIONS.ENTRY_EDIT) ? <MonthEndCard onPress={() => navigation.navigate('StockCount')} /> : null}
        {/* Non-blocking warning if the device looks rooted/jailbroken */}
        <DeviceIntegrityBanner />

        {/* Recent activity */}
        <View className="mt-8 mb-2 flex-row items-center justify-between">
          <Text variant="label">{t('dashboard.recentActivity')}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => navigation.navigate('TransactionHistory')}>
            <Text className="text-sm font-semibold text-primary">
              {t('dashboard.viewAll')}
            </Text>
          </Pressable>
        </View>
        {activity.length === 0 ? (
          <Text variant="caption">{t('dashboard.noTransactions')}</Text>
        ) : (
          <View style={{gap: 8}}>
            {activity.map(item => (
              <ActivityRow key={`${item.kind}-${item.id}`} item={item}
                onPress={() => navigation.navigate('TransactionDetail', {entry: item.entry})} />
            ))}
          </View>
        )}

        <View className="mt-8">
          <Button
            title={t('common.logout')}
            variant="secondary"
            onPress={onLogout}
          />
        </View>
      </ScrollView>
    </Screen>
  );
}

function ActivityRow({item, onPress}: {item: ActivityItem; onPress: () => void}): React.JSX.Element {
  const isIncome = item.kind === 'income';
  return (
    <Pressable testID={`activity-${item.id}`} accessibilityRole="button" onPress={onPress}
      className="flex-row items-center justify-between rounded-xl border border-border bg-white px-4 py-3">
      <View className="flex-1 pr-3">
        <Text className="font-semibold text-slate-900" numberOfLines={1}>
          {item.title}
        </Text>
        <Text variant="caption">{formatDisplayDate(item.date)}</Text>
      </View>
      <View className="items-end">
        <Text
          className={`font-semibold ${
            isIncome ? 'text-success' : 'text-danger'
          }`}>
          {isIncome ? '+' : '−'}
          {formatINR(item.amount)}
        </Text>
        {item.syncStatus !== 'synced' ? (
          <Text className="text-[10px] font-medium text-amber-600">
            {item.syncStatus === 'pending' ? tNow('sync.pending') : tNow('sync.failed')}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
