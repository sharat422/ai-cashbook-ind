import React, {useState} from 'react';
import {Alert, Pressable, RefreshControl, ScrollView, View} from 'react-native';

import {EmptyState, ErrorState, Screen, Skeleton, Text} from '@components/ui';
import {beatsRemote, type Beat, type BeatRetailer, type VisitOutcome} from '@features/beats/data/beats.remote';
import {readLocation} from '@features/beats/data/visitLocation';
import {makeVisitClientId, useVisitQueue} from '@features/beats/data/visitQueue';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS} from '@features/auth/rbac';
import {PromisesDueList} from '@features/beats/presentation/components/PromisesDue';
import type {DueReminder} from '@features/reminders/data/reminders.remote';
import {DueRemindersCard} from '@features/reminders/presentation/components/DueRemindersCard';
import {SendReminderSheet} from '@features/reminders/presentation/components/SendReminderSheet';
import {useAuthStore} from '@store/auth.store';
import {
  VisitOutcomeSheet,
  reasonLabel,
  type VisitOutcomeResult,
} from '@features/beats/presentation/components/VisitOutcomeSheet';
import {useCollectOnBeat, useDayList, useRecordVisit} from '@features/beats/presentation/hooks';
import type {Customer} from '@features/customers/domain/entities';
import {
  ReceivePaymentSheet,
  type ReceivePaymentInput,
} from '@features/customers/presentation/components/ReceivePaymentSheet';
import {useT, type TKey} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {formatINR} from '@utils/currency';
import {formatDisplayDate, todayIST} from '@utils/date';

const OUTCOME_STYLE: Record<VisitOutcome, string> = {
  visited_ordered: 'bg-green-100 text-green-800',
  visited_no_order: 'bg-amber-100 text-amber-800',
  not_visited: 'bg-slate-200 text-slate-700',
};

/**
 * The salesperson's day: today's beat(s) in visit order with balance, overdue,
 * credit limit and last promise for each retailer. With a `beatId` (owner
 * opening one beat from the plan) it shows just that beat. The server only
 * returns beats this user may see; nothing is filtered here.
 */
/** The fields AddCredit reads, from what the day-list already has (staff
 *  can't load the full customer list). */
function asCustomer(r: BeatRetailer): Customer {
  return {
    id: r.customerId,
    fullName: r.fullName,
    businessName: r.businessName ?? undefined,
    mobile: '',
    outstandingAmount: r.outstandingAmount,
    isOverdue: r.overdueAmount > 0,
    creditLimit: r.creditLimit ?? undefined,
    createdAt: '',
  };
}

export function BeatDayListScreen({route, navigation}: AppScreenProps<'BeatDayList'>): React.JSX.Element {
  const t = useT();
  const beatId = route.params?.beatId;
  const query = useDayList(beatId);
  const record = useRecordVisit();
  const queued = useVisitQueue(s => s.pending);
  const [open, setOpen] = useState<{beatId: string; retailer: BeatRetailer} | null>(null);
  const collect = useCollectOnBeat();
  // amount: a promise's still to be paid, to start the payment with.
  const [paying, setPaying] = useState<{beatId: string; retailer: BeatRetailer; amount?: number} | null>(null);
  const requested = route.params?.collectCustomerId;
  const opened = React.useRef<string>();
  React.useEffect(() => {
    if (!requested || opened.current === requested || !beatId) {return;}
    const beats: Beat[] | undefined = query.data;
    const retailer = beats?.find(b => b.id === beatId)?.retailers.find(r => r.customerId === requested);
    if (retailer) {
      opened.current = requested;
      setPaying({beatId, retailer});
    }
  }, [beatId, requested, query.data]);
  const today = todayIST();
  const [reminding, setReminding] = useState<DueReminder | null>(null);
  const businessName = useAuthStore(s => s.business?.businessName);

  const onCollect = (input: ReceivePaymentInput) => {
    if (!paying) return;
    collect.mutate(
      {customerId: paying.retailer.customerId, input: {...input, beatId: paying.beatId}},
      {
        onSuccess: () => setPaying(null),
        onError: err => Alert.alert(t('form.couldNotSave'), err.message),
      },
    );
  };

  const {can} = usePermissions();
  // W7: only when the owner turned it on — one reading as the visit is saved; a refusal still saves the visit.
  const locating = !!query.data?.find((b: Beat) => b.id === open?.beatId)?.recordLocation;
  const [reading, setReading] = useState(false);
  const [savingShop, setSavingShop] = useState(false);

  const onSaveShopLocation = async () => {
    if (!open) return;
    setSavingShop(true);
    try {
      const r = await readLocation();
      if (!('location' in r)) {
        Alert.alert(t('visitLoc.noFixTitle'), t(`visitLoc.missing.${r.locationMissing}` as TKey));
        return;
      }
      await beatsRemote.saveShopLocation(open.retailer.customerId, r.location);
      setOpen({...open, retailer: {...open.retailer, shopLocationSaved: true}});
      query.refetch();
      Alert.alert(t('visitLoc.shopSaved'));
    } catch (err) {
      Alert.alert(t('form.couldNotSave'), err instanceof Error ? err.message : '');
    } finally {
      setSavingShop(false);
    }
  };

  const onSave = async (result: VisitOutcomeResult) => {
    if (!open) return;
    let where = {};
    if (locating) {
      setReading(true);
      where = await readLocation();
      setReading(false);
    }
    record.mutate(
      {
        clientId: makeVisitClientId(),
        beatId: open.beatId,
        customerId: open.retailer.customerId,
        visitedAt: new Date().toISOString(),
        ...result,
        ...where,
      },
      {
        onSuccess: saved => {
          setOpen(null);
          if (!saved) Alert.alert(t('beats.savedOffline'));
        },
        onError: err => Alert.alert(t('form.couldNotSave'), err.message),
      },
    );
  };

  if (query.isLoading) {
    return (
      <Screen>
        <Skeleton className="mt-6 h-24 w-full" />
      </Screen>
    );
  }
  if (query.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => query.refetch()} retrying={query.isFetching} />
      </Screen>
    );
  }

  const beats: Beat[] = query.data ?? [];
  return (
    <Screen scroll={false}>
      <ScrollView
        contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}
        refreshControl={
          <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} />
        }>
        <View className="flex-row items-center justify-between">
          <Text variant="title" className="flex-1">{beatId ? beats[0]?.name : t('beats.todayTitle')}</Text>
          <Pressable testID="open-orders" accessibilityRole="button" onPress={() => navigation.navigate('OrderQueue')}
            className="rounded-xl bg-slate-100 px-3 py-2">
            <Text className="text-sm font-semibold text-slate-800">📋 {t('order.queueShort')}</Text>
          </Pressable>
          <Pressable testID="open-deliveries" accessibilityRole="button" accessibilityLabel={t('day.title')}
            onPress={() => navigation.navigate('DriverDay')} className="ml-2 rounded-xl bg-slate-100 px-3 py-2">
            <Text className="text-sm font-semibold text-slate-800">🚚</Text>
          </Pressable>
        </View>
        {beats.length === 0 ? (
          <EmptyState icon="🗺️" title={t('beats.noBeatToday')} message={t('beats.noBeatTodayMsg')} />
        ) : null}

        {beats.map(beat => (
          <View key={beat.id} className="mt-6">
            {!beatId ? <Text variant="label">{beat.name}</Text> : null}
            {beat.progress && beat.progress.planned > 0 ? (
              <View testID={`progress-${beat.id}`} className="mt-2 rounded-xl bg-slate-900 px-3 py-2">
                <Text className="text-sm font-semibold text-white">
                  {t('adherence.visitedOf', {visited: beat.progress.visited, planned: beat.progress.planned,
                    ordered: beat.progress.ordered})}
                </Text>
                <Text className="text-xs text-slate-300">
                  {t('adherence.rates', {adherence: beat.progress.adherence, productive: beat.progress.productive,
                    strike: beat.progress.strike})}
                </Text>
              </View>
            ) : null}
            {beat.retailers.length === 0 ? (
              <Text variant="caption" className="mt-2">
                {t('beats.noRetailers')}
              </Text>
            ) : null}
            <PromisesDueList
              rows={beat.retailers
                .filter(r => r.promise && r.promise.date <= today)
                .map(r => ({customerId: r.customerId, fullName: r.fullName, ...r.promise!,
                  overdue: r.promise!.date < today}))
                .sort((a, b) => a.date.localeCompare(b.date))}
              onPress={row => {
                const retailer = beat.retailers.find(r => r.customerId === row.customerId)!;
                setPaying({beatId: beat.id, retailer, amount: row.remaining ?? undefined});
              }}
            />
            <DueRemindersCard beatId={beat.id} onPress={setReminding} />
            {beat.retailers.map((r, i) => {
              const pending = queued.find(
                v => v.beatId === beat.id && v.customerId === r.customerId,
              );
              const outcome = pending?.outcome ?? r.todayVisit?.outcome;
              const reason = pending?.reason ?? r.todayVisit?.reason;
              return (
                <Pressable
                  key={r.customerId}
                  testID={`retailer-${r.customerId}`}
                  accessibilityRole="button"
                  onPress={() => setOpen({beatId: beat.id, retailer: r})}
                  className="mt-3 rounded-2xl border border-border bg-white p-4">
                  <View className="flex-row items-center justify-between">
                    <Text className="flex-1 text-base font-semibold text-slate-900">
                      {i + 1}. {r.fullName}
                    </Text>
                    {outcome ? (
                      <Text className={`rounded-full px-2 py-0.5 text-xs ${OUTCOME_STYLE[outcome]}`}>
                        {t(`beats.outcome.${outcome}` as TKey)}
                        {pending ? ` · ${t('beats.pendingSync')}` : ''}
                      </Text>
                    ) : null}
                  </View>
                  {r.businessName ? <Text variant="caption">{r.businessName}</Text> : null}
                  <View className="mt-3 flex-row flex-wrap" style={{rowGap: 6}}>
                    <Figure label={t('beats.balance')} value={formatINR(r.outstandingAmount)} />
                    <Figure
                      label={t('beats.overdue')}
                      value={formatINR(r.overdueAmount)}
                      alert={r.overdueAmount > 0}
                    />
                    <Figure
                      label={t('beats.creditLimit')}
                      value={r.creditLimit != null ? formatINR(r.creditLimit) : t('beats.noLimit')}
                      alert={r.creditLimit != null && r.outstandingAmount > r.creditLimit}
                    />
                    <Figure
                      label={t('beats.lastPromise')}
                      value={r.lastPromiseDate ? formatDisplayDate(r.lastPromiseDate) : '—'}
                    />
                  </View>
                  {reason ? (
                    <Text variant="caption" className="mt-2">
                      {reasonLabel(t, reason)}
                    </Text>
                  ) : null}
                  <View className="mt-3 flex-row flex-wrap" style={{gap: 8}}>
                    <Pressable
                      testID={`collect-${r.customerId}`}
                      accessibilityRole="button"
                      onPress={() => setPaying({beatId: beat.id, retailer: r})}
                      className="grow basis-[45%] items-center rounded-xl bg-green-50 py-2">
                      <Text className="text-sm font-semibold text-green-800">
                        {t('beats.collect')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() =>
                        navigation.navigate('AddCredit', {customer: asCustomer(r), beatId: beat.id})
                      }
                      className="grow basis-[45%] items-center rounded-xl bg-slate-100 py-2">
                      <Text className="text-sm font-semibold text-slate-800">
                        {t('beats.giveCredit')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() =>
                        navigation.navigate('Bill', {
                          customer: {id: r.customerId, fullName: r.fullName},
                          beatId: beat.id,
                        })
                      }
                      className="grow basis-[45%] items-center rounded-xl bg-amber-50 py-2">
                      <Text className="text-sm font-semibold text-amber-800">{t('bill.short')}</Text>
                    </Pressable>
                    <Pressable
                      testID={`book-${r.customerId}`}
                      accessibilityRole="button"
                      onPress={() =>
                        navigation.navigate('Bill', {
                          customer: {id: r.customerId, fullName: r.fullName},
                          beatId: beat.id,
                          book: true,
                        })
                      }
                      className="grow basis-[45%] items-center rounded-xl bg-blue-50 py-2">
                      <Text className="text-sm font-semibold text-blue-800">{t('order.bookShort')}</Text>
                    </Pressable>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ))}
      </ScrollView>

      <VisitOutcomeSheet
        visible={open !== null}
        retailerName={open?.retailer.fullName ?? ''}
        dues={open?.retailer.outstandingAmount ?? 0}
        saving={record.isPending || reading}
        onClose={() => setOpen(null)}
        onSave={r => void onSave(r)}
        shopLocation={locating && open ? (open.retailer.shopLocationSaved ? 'saved' : 'none') : undefined}
        canChangeShop={can(PERMISSIONS.BEATS_MANAGE)}
        savingShop={savingShop}
        onSaveShopLocation={() => void onSaveShopLocation()}
      />
      <ReceivePaymentSheet
        visible={paying !== null}
        outstanding={paying?.retailer.outstandingAmount ?? 0}
        submitting={collect.isPending}
        onClose={() => setPaying(null)}
        onSubmit={onCollect}
        customerId={paying?.retailer.customerId}
        dayBeatId={paying?.beatId}
        initialAmount={paying?.amount}
      />
      {reminding ? (
        <SendReminderSheet
          visible
          customer={{id: reminding.customerId, fullName: reminding.fullName, mobile: reminding.mobile,
            outstandingAmount: reminding.outstandingAmount, isOverdue: reminding.reason === 'overdue', createdAt: ''}}
          outstanding={reminding.outstandingAmount}
          businessName={businessName}
          onClose={() => setReminding(null)}
        />
      ) : null}
    </Screen>
  );
}

function Figure({label, value, alert}: {label: string; value: string; alert?: boolean}) {
  return (
    <View className="w-1/2">
      <Text variant="caption">{label}</Text>
      <Text className={`text-sm font-semibold ${alert ? 'text-red-600' : 'text-slate-900'}`}>
        {value}
      </Text>
    </View>
  );
}
