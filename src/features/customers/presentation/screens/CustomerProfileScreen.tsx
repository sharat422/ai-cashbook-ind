import {ApiError} from '@api/client';
import {useMutation, useQueryClient} from '@tanstack/react-query';
import React, {useMemo, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Pressable,
  View,
} from 'react-native';

import {FilterChip} from '@components/filters';
import {
  Avatar,
  EmptyState,
  ErrorBoundary,
  ErrorState,
  Screen,
  SuccessOverlay,
  Text,
  heroAmountSize,
} from '@components/ui';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS} from '@features/auth/rbac';
import type {LedgerEntryView} from '@features/customers/domain/ledger';
import {
  ReceivePaymentSheet,
  RiskInsightCard,
  StatusBadge,
  LEDGER_LIST_WINDOW,
  TimelineItem,
  type ReceivePaymentInput,
} from '@features/customers/presentation/components';
import {STATUS_STYLE} from '@features/customers/presentation/components/statusStyle';
import {
  useCustomerLedger,
  useLedgerMutations,
  useRiskPrediction,
} from '@features/customers/presentation/hooks';
import {CreditLimitSheet} from '@features/customer-intel/presentation/components/CreditLimitSheet';
import {creditLimitStatus} from '@features/customer-intel/store/creditLimit.store';
import {customerRemote} from '@features/customers/data/customer.remote';
import {CUSTOMERS_KEY} from '@features/customers/presentation/hooks/useCustomers';
import {useConnectivity} from '@features/income/presentation/hooks';
import {SendReminderSheet} from '@features/reminders/presentation/components';
import {useT, type TKey} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {useAuthStore} from '@store/auth.store';
import {colors} from '@theme/colors';
import {formatINR} from '@utils/currency';

type Filter = 'all' | 'credit' | 'payment';

const FILTERS: Array<{labelKey: TKey; value: Filter}> = [
  {labelKey: 'customers.filterAll', value: 'all'},
  {labelKey: 'customers.filterCredit', value: 'credit'},
  {labelKey: 'customers.filterPayments', value: 'payment'},
];

export function CustomerProfileScreen({
  navigation,
  route,
}: AppScreenProps<'CustomerProfile'>): React.JSX.Element {
  const {can} = usePermissions();
  const canAdd = can(PERMISSIONS.ENTRY_CREATE);
  const canEdit = can(PERMISSIONS.ENTRY_EDIT);
  const t = useT();
  const {customer} = route.params;
  const ledgerQuery = useCustomerLedger(customer.id);
  const {receivePayment} = useLedgerMutations(customer.id);
  const online = useConnectivity();

  const [paymentOpen, setPaymentOpen] = useState(route.params.collect === true);
  const [paidAmount, setPaidAmount] = useState<number | null>(null);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [limitOpen, setLimitOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');

  const queryClient = useQueryClient();
  const [creditLimit, setCreditLimitValue] = useState(customer.creditLimit);
  const [limitVersion, setLimitVersion] = useState(customer.creditLimitVersion ?? 0);
  const saveLimit = useMutation({
    mutationFn: (amount: number | null) => customerRemote.setCreditLimit(customer.id, amount, limitVersion),
    onSuccess: updated => {
      setCreditLimitValue(updated.creditLimit);
      setLimitVersion(updated.creditLimitVersion ?? 0);
      setLimitOpen(false);
      queryClient.invalidateQueries({queryKey: [CUSTOMERS_KEY]});
    },
    onError: async err => {
      // Changed on another device first: the server's limit wins, and we say so.
      if (err instanceof ApiError && err.status === 409) {
        const fresh = await customerRemote.getById(customer.id).catch(() => null);
        if (fresh) {
          setCreditLimitValue(fresh.creditLimit);
          setLimitVersion(fresh.creditLimitVersion ?? 0);
        }
        setLimitOpen(false);
        Alert.alert(t('customers.limitChangedTitle'), err.message);
        return;
      }
      Alert.alert(t('form.couldNotSave'), err.message);
    },
  });
  const businessName = useAuthStore(s => s.business?.businessName);

  const ledger = ledgerQuery.data;
  const outstanding = ledger?.outstanding ?? customer.outstandingAmount;
  const limitInfo = creditLimitStatus(Math.max(outstanding, 0), creditLimit);
  const status =
    outstanding <= 0 ? 'no-dues' : customer.isOverdue ? 'overdue' : 'pending';
  const style = STATUS_STYLE[status];

  const entries = useMemo<LedgerEntryView[]>(() => {
    const all: LedgerEntryView[] = ledger?.entries ?? [];
    return filter === 'all' ? all : all.filter(e => e.type === filter);
  }, [ledger, filter]);

  const risk = useRiskPrediction(customer, ledger);

  const daysOverdue =
    customer.isOverdue && customer.lastTransactionDate
      ? Math.max(
          0,
          Math.round(
            (Date.now() - new Date(customer.lastTransactionDate).getTime()) /
              86_400_000,
          ),
        )
      : 0;
  const relationshipScore = risk ? 100 - risk.prediction.score : 60;

  const onReceivePayment = (input: ReceivePaymentInput) => {
    receivePayment.mutate(input, {
      onSuccess: () => {
        setPaymentOpen(false);
        setPaidAmount(input.amount);
      },
      onError: err => Alert.alert(t('form.couldNotSave'), err.message),
    });
  };

  const ListHeader = (
    <View className="pb-2 pt-6">
      {/* Customer information */}
      <View className="items-center">
        <Avatar name={customer.fullName} size={84} />
        <Text variant="title" className="mt-3 text-center">
          {customer.fullName}
        </Text>
        {customer.businessName ? (
          <Text variant="subtitle" className="mt-0.5">
            {customer.businessName}
          </Text>
        ) : null}
        <View className="mt-2">
          <StatusBadge status={status} />
        </View>
      </View>

      {/* Outstanding balance hero */}
      <View className="mt-6 rounded-3xl bg-slate-900 px-5 py-6">
        <Text className="text-xs font-medium uppercase tracking-wide text-slate-400">
          {t('customers.outstanding')}
        </Text>
        <Text
          className={`mt-2 ${heroAmountSize(formatINR(Math.max(outstanding, 0)))} font-bold ${
            status === 'no-dues' ? 'text-white' : style.amount
          }`}
          numberOfLines={1}>
          {formatINR(Math.max(outstanding, 0))}
        </Text>
        <View className="mt-4 flex-row" style={{gap: 12}}>
          <View className="flex-1 rounded-2xl bg-white/5 p-3">
            <Text className="text-[11px] uppercase text-slate-400">
              {t('customers.creditHistory')}
            </Text>
            <Text className="mt-1 text-base font-semibold text-amber-300">
              {formatINR(ledger?.totalCredit ?? 0)}
            </Text>
          </View>
          <View className="flex-1 rounded-2xl bg-white/5 p-3">
            <Text className="text-[11px] uppercase text-slate-400">
              {t('customers.paymentHistory')}
            </Text>
            <Text className="mt-1 text-base font-semibold text-green-300">
              {formatINR(ledger?.totalPayment ?? 0)}
            </Text>
          </View>
        </View>
      </View>

      {/* Credit limit alert (#18) */}
      {limitInfo.status !== 'ok' ? (
        <View
          className={`mt-3 rounded-xl px-4 py-3 ${
            limitInfo.status === 'exceeded' ? 'bg-red-50' : 'bg-amber-50'
          }`}>
          <Text
            className={`text-sm font-medium ${
              limitInfo.status === 'exceeded' ? 'text-danger' : 'text-amber-800'
            }`}>
            {limitInfo.status === 'exceeded'
              ? t('customers.limitExceeded', {amount: formatINR(limitInfo.over)})
              : t('customers.limitApproaching', {
                  amount: formatINR(creditLimit ?? 0),
                })}
          </Text>
        </View>
      ) : null}

      {/* Primary actions — hidden for read-only roles (accountant) */}
      {canAdd ? (
      <View className="mt-5 flex-row" style={{gap: 12}}>
        <ActionButton
          label={t('customers.addCredit')}
          tone="credit"
          onPress={() => navigation.navigate('AddCredit', {customer: {...customer, creditLimit}})}
        />
        <ActionButton
          label={t('customers.receivePayment')}
          tone="payment"
          onPress={() => setPaymentOpen(true)}
        />
      </View>
      ) : null}

      {/* Secondary actions */}
      <View className="mt-3 flex-row flex-wrap" style={{gap: 8}}>
        {canAdd ? (
          <SecondaryAction
            label={t('customers.request')}
            onPress={() => navigation.navigate('RequestPayment', {customer})}
          />
        ) : null}
        {canAdd ? (
          <SecondaryAction
            label={t('customers.reminder')}
            onPress={() => setReminderOpen(true)}
          />
        ) : null}
        <SecondaryAction
          label={t('customers.statement')}
          onPress={() => navigation.navigate('CustomerStatement', {customer})}
        />
        {canAdd ? (
          <SecondaryAction
            label={t('customers.collect')}
            onPress={() =>
              navigation.navigate('CollectionAssistant', {
                name: customer.fullName,
                mobile: customer.mobile,
                amount: Math.max(outstanding, 0),
                daysOverdue,
                relationshipScore,
              })
            }
          />
        ) : null}
        {canAdd ? (
          <SecondaryAction
            label={t('bill.new')}
            onPress={() => navigation.navigate('Bill', {customer: {id: customer.id, fullName: customer.fullName}})}
          />
        ) : null}
        <SecondaryAction
          label={t('schemes.log')}
          onPress={() =>
            navigation.navigate('SchemeReport', {customerId: customer.id, customerName: customer.fullName})
          }
        />
        {canEdit ? (
          <SecondaryAction
            label={t('customers.limit')}
            onPress={() => setLimitOpen(true)}
          />
        ) : null}
        {canEdit ? (
          <SecondaryAction
            label={t('customers.edit')}
            onPress={() => navigation.navigate('CustomerForm', {customer})}
          />
        ) : null}
        <SecondaryAction
          label={t('visits.forShop')}
          onPress={() => navigation.navigate('VisitHistory', {customerId: customer.id, title: customer.fullName})}
        />
        <SecondaryAction
          label={t('customers.call')}
          onPress={() => Linking.openURL(`tel:${customer.mobile}`)}
        />
      </View>

      {/* Contact details */}
      <View className="mt-6 rounded-2xl border border-border bg-white px-4">
        <Detail label={t('customers.mobile')} value={`+91 ${customer.mobile}`} />
        <Detail label={t('customers.gst')} value={customer.gstNumber} />
        <Detail label={t('customers.address')} value={customer.address} />
        <Detail label={t('form.notes')} value={customer.notes} />
      </View>

      {/* Payment score (#17) — good-payer score = 100 − risk. */}
      {risk ? (
        <View className="mt-6 rounded-2xl border border-border bg-white p-4">
          <View className="flex-row items-center justify-between">
            <View>
              <Text variant="caption">{t('customers.paymentScore')}</Text>
              <Text className="text-3xl font-bold text-slate-900">
                {100 - risk.prediction.score}
                <Text className="text-base font-normal text-muted">/100</Text>
              </Text>
            </View>
            <View
              className={`rounded-full px-3 py-1 ${
                risk.prediction.category === 'low'
                  ? 'bg-green-50'
                  : risk.prediction.category === 'medium'
                  ? 'bg-amber-50'
                  : 'bg-red-50'
              }`}>
              <Text
                className={`text-xs font-semibold ${
                  risk.prediction.category === 'low'
                    ? 'text-success'
                    : risk.prediction.category === 'medium'
                    ? 'text-amber-700'
                    : 'text-danger'
                }`}>
                {risk.prediction.category === 'low'
                  ? t('customers.riskLow')
                  : risk.prediction.category === 'medium'
                  ? t('customers.riskMedium')
                  : t('customers.riskHigh')}
              </Text>
            </View>
          </View>
          <View className="mt-4 flex-row rounded-xl bg-slate-50 p-3" style={{gap: 8}}>
            <ScoreStat
              label={t('customers.usuallyPays')}
              value={`${Math.round(risk.features.avgPaymentDelayDays)}d`}
            />
            <ScoreStat
              label={t('customers.currentOverdue')}
              value={formatINR(customer.isOverdue ? Math.max(outstanding, 0) : 0)}
            />
            <ScoreStat
              label={t('customers.history')}
              value={t('customers.txns', {count: risk.features.historyCount})}
            />
          </View>
        </View>
      ) : null}

      {/* AI payment-risk insight (isolated: a failure here won't break the
          rest of the profile, so Edit/Add credit stay reachable). */}
      {risk ? (
        <View className="mt-6">
          <ErrorBoundary>
            <RiskInsightCard
              prediction={risk.prediction}
              features={risk.features}
            />
          </ErrorBoundary>
        </View>
      ) : null}

      {/* Timeline header + filters */}
      <View className="mt-7 flex-row items-center justify-between">
        <Text variant="label">{t('customers.timeline')}</Text>
        <Text variant="caption">
          {ledger ? t('customers.entries', {count: ledger.entries.length}) : ''}
        </Text>
      </View>
      <View className="mt-3 flex-row" style={{gap: 8}}>
        {FILTERS.map(f => (
          <FilterChip
            key={f.value}
            label={t(f.labelKey)}
            selected={filter === f.value}
            onPress={() => setFilter(f.value)}
          />
        ))}
      </View>
      <View className="h-3" />
    </View>
  );

  return (
    <Screen scroll={false}>
      <FlatList
        {...LEDGER_LIST_WINDOW}
        data={entries}
        keyExtractor={item => item.id}
        renderItem={({item, index}) => (
          <TimelineItem entry={item} isLast={index === entries.length - 1} customerId={customer.id}
            onOpenBill={billId => navigation.navigate('BillDetail', {billId})}
            onOpenInvoice={entry => navigation.navigate('GstInvoice', {customer, entry})} />
        )}
        ListHeaderComponent={ListHeader}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{paddingBottom: 32}}
        ListEmptyComponent={
          ledgerQuery.isLoading ? (
            <View className="py-10">
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : ledgerQuery.isError ? (
            <ErrorState
              message={ledgerQuery.error?.message ?? t('customers.loadActivityError')}
              onRetry={ledgerQuery.refetch}
            />
          ) : (
            <EmptyState
              icon="🧾"
              title={t('customers.noTxnTitle')}
              message={t('customers.noTxnMsg')}
            />
          )
        }
      />

      <ReceivePaymentSheet
        visible={paymentOpen}
        outstanding={Math.max(outstanding, 0)}
        submitting={receivePayment.isPending}
        offline={!online}
        onClose={() => setPaymentOpen(false)}
        onSubmit={onReceivePayment}
        customerId={customer.id}
      />

      <SuccessOverlay
        visible={paidAmount !== null}
        confetti
        holdMs={2200}
        title={t('customers.received', {amount: formatINR(paidAmount ?? 0)})}
        subtitle={
          online ? t('customers.paymentRecorded') : t('customers.savedWillSync')
        }
        onDone={() => setPaidAmount(null)}
      />

      <SendReminderSheet
        visible={reminderOpen}
        customer={customer}
        outstanding={Math.max(outstanding, 0)}
        businessName={businessName}
        onClose={() => setReminderOpen(false)}
      />

      <CreditLimitSheet
        visible={limitOpen}
        current={creditLimit}
        customerName={customer.fullName}
        onClose={() => setLimitOpen(false)}
        onSave={amt => saveLimit.mutate(amt)}
        onRemove={() => saveLimit.mutate(null)}
      />
    </Screen>
  );
}

function ActionButton({
  label,
  tone,
  onPress,
}: {
  label: string;
  tone: 'credit' | 'payment';
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className={`h-12 flex-1 items-center justify-center rounded-xl ${
        tone === 'credit' ? 'bg-amber-500' : 'bg-success'
      }`}>
      <Text className="text-sm font-semibold text-white">{label}</Text>
    </Pressable>
  );
}

function SecondaryAction({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="rounded-full border border-border bg-white px-3.5 py-2">
      <Text className="text-sm font-medium text-slate-700">{label}</Text>
    </Pressable>
  );
}

function ScoreStat({
  label,
  value,
}: {
  label: string;
  value: string;
}): React.JSX.Element {
  return (
    <View className="flex-1">
      <Text className="text-[10px] uppercase text-muted">{label}</Text>
      <Text className="mt-0.5 text-sm font-semibold text-slate-900" numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

function Detail({
  label,
  value,
}: {
  label: string;
  value?: string;
}): React.JSX.Element | null {
  if (!value) return null;
  return (
    <View className="py-3">
      <Text variant="caption">{label}</Text>
      <Text className="mt-0.5 text-base text-slate-900">{value}</Text>
    </View>
  );
}
