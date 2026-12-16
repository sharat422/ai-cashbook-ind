import React, {useState} from 'react';
import {Alert, Pressable, RefreshControl, ScrollView, View} from 'react-native';

import {TextField} from '@components/form';
import {BottomSheet, Button, EmptyState, ErrorState, Screen, Select, Skeleton, Text} from '@components/ui';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS} from '@features/auth/rbac';
import {formatMoney} from '@features/reconciliation/domain/money';
import type {FillRates, Order, OrderStatus, QueueBeat} from '@features/orders/data/orders.remote';
import {useFillRates, useOrderMutations, useOrderQueue} from '@features/orders/presentation/hooks';
import {isOverLimit} from '@features/schemes/data/schemes.remote';
import {makeBillClientId} from '@features/schemes/presentation/hooks';
import {formatQty, isQty} from '@features/stock/domain/qty';
import type {Van} from '@features/stock/data/stock.remote';
import {useStockLevels} from '@features/stock/presentation/hooks';
import {vanLabel} from '@features/stock/presentation/vanLabel';
import {useT, type TKey} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {useAuthStore} from '@store/auth.store';
import {formatDisplayDate, formatTimestamp, todayIST} from '@utils/date';

const STATUS_STYLE: Record<OrderStatus, string> = {
  booked: 'bg-slate-100 text-slate-700',
  loaded: 'bg-blue-50 text-blue-800',
  part_billed: 'bg-amber-50 text-amber-800',
  billed: 'bg-green-50 text-green-800',
  refused: 'bg-red-50 text-red-700',
  cancelled: 'bg-red-50 text-red-700',
};

/** Monday of this week (IST): the salesman fill rate is by week. */
function weekStart(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const GODOWN = '__godown__';

/**
 * The godown's order queue (W1): open orders by beat, each beat's shops in
 * visit order, with what's still to go out per beat (and what stock can't
 * cover) and today's fill rate. Load puts an order on a van; Deliver bills what
 * went out (less than ordered is fine: the rest stays); Cancel sends nothing more.
 */
export function OrderQueueScreen({navigation}: Partial<AppScreenProps<'OrderQueue'>> = {}): React.JSX.Element {
  const t = useT();
  const {can} = usePermissions();
  const owner = can(PERMISSIONS.ENTRY_EDIT);
  const me = useAuthStore(s => s.user?.id);
  const queue = useOrderQueue();
  const today = todayIST();
  const rates = useFillRates(weekStart(today), today, can(PERMISSIONS.DATA_VIEW));
  const vans: Van[] = useStockLevels().data?.vans ?? [];
  const {load, bill: billOrder, cancel, setRates} = useOrderMutations();
  const [delivering, setDelivering] = useState<Order | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [clientId, setClientId] = useState('');
  const [pricing, setPricing] = useState<Order | null>(null); // the owner's agreed rates
  const [agreed, setAgreed] = useState<Record<string, string>>({});

  const failed = (e: Error) => Alert.alert(t('form.couldNotSave'), e.message);
  const openDelivery = (o: Order) => {
    setQty(Object.fromEntries(o.lines.map(l => [l.itemId, String(Number(l.remaining))]))); // all that's left
    setClientId(makeBillClientId()); // one per dispatch: a retry makes no second bill
    setDelivering(o);
  };
  const lines = delivering ? delivering.lines.filter(l => Number(l.remaining) > 0) : [];
  const valid = lines.every(l => (qty[l.itemId] ?? '') === '' || isQty(qty[l.itemId], true))
    && lines.some(l => Number(qty[l.itemId]) > 0);
  const saveDelivery = (acknowledgeOverLimit = false) => {
    if (!delivering) return;
    billOrder.mutate(
      {id: delivering.id, clientId, acknowledgeOverLimit,
        lines: lines.map(l => ({itemId: l.itemId, quantity: qty[l.itemId] || '0'}))},
      {
        onSuccess: ({bill}) => {
          setDelivering(null);
          Alert.alert(t('bill.savedTitle', {number: bill.billNumber}),
            t('bill.savedMsg', {total: formatMoney(bill.total), name: delivering.customerName}));
        },
        // M1: over the retailer's credit limit — the owner may bill anyway; staff are told to ask.
        onError: e => (isOverLimit(e) && can(PERMISSIONS.DATA_VIEW)
          ? Alert.alert(t('bill.overLimitTitle'), e.message, [{text: t('common.cancel'), style: 'cancel'},
            {text: t('bill.saveAnyway'), style: 'destructive', onPress: () => saveDelivery(true)}])
          : failed(e)),
      },
    );
  };
  const openRates = (o: Order) => {
    setAgreed(Object.fromEntries(o.lines.map(l => [l.itemId, l.price])));
    setPricing(o);
  };
  const rateLines = pricing ? pricing.lines.filter(l => Number(l.remaining) > 0) : [];
  const ratesValid = rateLines.every(l => /^\d+(\.\d{1,2})?$/.test(agreed[l.itemId] ?? ''));
  const saveRates = () => {
    if (!pricing) return;
    setRates.mutate(
      {id: pricing.id, lines: rateLines.map(l => ({itemId: l.itemId, rate: agreed[l.itemId]}))},
      {onSuccess: () => setPricing(null), onError: failed},
    );
  };
  const confirmCancel = (o: Order) =>
    Alert.alert(t('order.cancelTitle'), t('order.cancelMsg', {name: o.customerName}), [
      {text: t('common.no'), style: 'cancel'},
      {text: t('order.cancel'), style: 'destructive', onPress: () => cancel.mutate(o.id, {onError: failed})},
    ]);

  const beats: QueueBeat[] = queue.data?.beats ?? [];
  const allWeeks: FillRates['bySalesmanWeek'] = rates.data?.bySalesmanWeek ?? [];
  const week = allWeeks.filter(r => r.weekOf === weekStart(today));
  return (
    <Screen scroll={false}>
      <ScrollView contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}
        refreshControl={<RefreshControl refreshing={queue.isRefetching} onRefresh={() => queue.refetch()} />}>
        <View className="flex-row items-center justify-between">
          <Text variant="title" className="flex-1">{t('order.queueTitle')}</Text>
          <Pressable testID="open-evening-orders" accessibilityRole="button"
            onPress={() => navigation?.navigate('EveningOrders')} className="rounded-xl bg-green-50 px-3 py-2">
            <Text className="text-sm font-semibold text-green-800">💬 {t('drafts.title')}</Text>
          </Pressable>
        </View>
        <Text variant="caption" className="mt-1">{t('order.queueHint')}</Text>

        {week.length > 0 ? (
          <View testID="fill-rate-week" className="mt-4 rounded-2xl border border-border bg-white p-4" style={{gap: 4}}>
            <Text variant="label">{t('order.fillRateWeek')}</Text>
            {week.map(r => (
              <View key={r.userId} className="flex-row justify-between">
                <Text className="text-sm text-slate-800">{r.name}</Text>
                <Text className="text-sm font-semibold text-slate-900">
                  {t('order.fillRateValue', {pct: r.fillRate ?? '—', delivered: formatQty(r.delivered), ordered: formatQty(r.ordered)})}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {queue.isLoading ? (
          <Skeleton className="mt-4 h-32 w-full" />
        ) : queue.isError ? (
          <ErrorState onRetry={() => queue.refetch()} retrying={queue.isFetching} />
        ) : beats.every(b => b.orders.length === 0) ? (
          <EmptyState icon="📋" title={t('order.emptyTitle')} message={t('order.emptyMsg')} />
        ) : null}

        {beats.map(b => (
          <View key={b.beatId ?? 'none'} testID={`queue-beat-${b.beatId ?? 'none'}`} className="mt-5">
            <View className="flex-row items-center justify-between">
              <Text className="text-lg font-bold text-slate-900">{b.beatName ?? t('order.noBeat')}</Text>
              {b.fillRateToday != null ? (
                <Text testID={`fill-rate-${b.beatId ?? 'none'}`} className="text-sm font-semibold text-slate-700">
                  {t('order.fillRateToday', {pct: b.fillRateToday})}
                </Text>
              ) : null}
            </View>
            {b.totals.length > 0 ? (
              <View className="mt-2 rounded-2xl bg-slate-900 p-3" style={{gap: 2}}>
                <Text className="text-xs font-semibold uppercase text-slate-400">{t('order.toGoOut')}</Text>
                {b.totals.map(x => (
                  <Text key={x.itemId} className="text-sm text-white">
                    {x.name}: {formatQty(x.remaining, x.unit)}
                    {Number(x.short) > 0 ? <Text className="text-red-300">{`  ${t('order.short', {qty: formatQty(x.short, x.unit)})}`}</Text> : null}
                  </Text>
                ))}
              </View>
            ) : null}

            {b.orders.map(o => {
              const mine = o.createdBy === me;
              const onMyVan = o.vanUserId != null && o.vanUserId === me;
              return (
                <View key={o.id} testID={`order-${o.id}`} className="mt-3 rounded-2xl border border-border bg-white p-4">
                  <View className="flex-row items-center justify-between">
                    <Text className="flex-1 text-base font-semibold text-slate-900">{o.customerName}</Text>
                    <Text className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[o.status]}`}>
                      {t(`order.status.${o.status}` as TKey)}
                    </Text>
                  </View>
                  <Text variant="caption">
                    {t('order.bookedBy', {name: o.createdByName, date: formatDisplayDate(o.orderedOn)})}
                    {o.vanUserId ? ` · ${vanLabel(t, vans.find(v => v.userId === o.vanUserId) ?? {name: null, staffName: o.vanUserName})}` : ''}
                  </Text>
                  {o.whatsapp ? (
                    <Text testID={`wa-${o.id}`} className="mt-1 text-xs text-green-800" numberOfLines={2}>
                      💬 {t('drafts.fromWhatsapp', {time: formatTimestamp(o.whatsapp.receivedAt)})}: {o.whatsapp.message}
                    </Text>
                  ) : null}
                  <View className="mt-2" style={{gap: 2}}>
                    {o.lines.map(l => (
                      <Text key={l.id} className="text-sm text-slate-800">
                        {l.name}: {formatQty(l.ordered, l.unit)}
                        {Number(l.delivered) > 0 ? ` · ${t('order.deliveredQty', {qty: formatQty(l.delivered)})}` : ''}
                        {Number(l.short) > 0 ? <Text className="text-red-600">{` · ${t('order.short', {qty: formatQty(l.short)})}`}</Text> : null}
                        {l.rate ? <Text className="text-amber-700">{` · ${t('order.rateAt', {rate: formatMoney(l.rate)})}`}</Text> : null}
                        {l.schemeName ? <Text className="text-green-700">{` · 🎁 ${l.schemeName}`}</Text> : null}
                      </Text>
                    ))}
                  </View>
                  {o.bills.length > 0 ? (
                    <Text variant="caption" className="mt-1">
                      {o.bills.map(x => `${x.billNumber} ${formatMoney(x.total)}`).join(' · ')}
                    </Text>
                  ) : null}

                  {owner ? (
                    <View className="mt-3">
                      <Select
                        label={t('order.loadOn')}
                        value={o.vanUserId ?? GODOWN}
                        options={[GODOWN, ...vans.map(v => v.userId)]}
                        labelOf={v => (v === GODOWN ? `🏬 ${t('stock.godown')}` : vanLabel(t, vans.find(x => x.userId === v)))}
                        onSelect={v => load.mutate({id: o.id, vanUserId: v === GODOWN ? null : v}, {onError: failed})}
                      />
                    </View>
                  ) : null}
                  <View className="mt-3 flex-row" style={{gap: 8}}>
                    {owner || onMyVan ? (
                      <Pressable testID={`deliver-${o.id}`} accessibilityRole="button" onPress={() => openDelivery(o)}
                        className="flex-1 items-center rounded-xl bg-green-50 py-2">
                        <Text className="text-sm font-semibold text-green-800">{t('order.deliver')}</Text>
                      </Pressable>
                    ) : null}
                    {owner ? (
                      <Pressable testID={`rates-${o.id}`} accessibilityRole="button" onPress={() => openRates(o)}
                        className="flex-1 items-center rounded-xl bg-amber-50 py-2">
                        <Text className="text-sm font-semibold text-amber-800">{t('order.rates')}</Text>
                      </Pressable>
                    ) : null}
                    {owner || (mine && o.status === 'booked') ? (
                      <Pressable testID={`cancel-${o.id}`} accessibilityRole="button" onPress={() => confirmCancel(o)}
                        className="flex-1 items-center rounded-xl bg-slate-100 py-2">
                        <Text className="text-sm font-semibold text-slate-800">{t('order.cancel')}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        ))}
      </ScrollView>

      <BottomSheet visible={delivering !== null} onClose={() => setDelivering(null)}
        title={delivering ? t('order.deliverTitle', {name: delivering.customerName}) : ''}>
        <ScrollView className="px-5 pb-8" keyboardShouldPersistTaps="handled">
          <Text variant="caption" className="mb-3">
            {t(delivering?.vanUserId ? 'order.deliverFromVan' : 'order.deliverFromGodown')}
          </Text>
          {lines.map(l => (
            <View key={l.itemId} className="mb-3 flex-row items-center" style={{gap: 10}}>
              <View className="flex-1">
                <Text className="text-sm font-semibold text-slate-900">{l.name}</Text>
                <Text variant="caption">{t('order.leftToDeliver', {qty: formatQty(l.remaining, l.unit)})}</Text>
              </View>
              <View style={{width: 100}}>
                <TextField testID={`deliver-qty-${l.itemId}`} value={qty[l.itemId] ?? ''} keyboardType="decimal-pad"
                  onChangeText={v => setQty(q => ({...q, [l.itemId]: v.replace(/[^\d.]/g, '')}))}
                  accessibilityLabel={t('bill.qtyFor', {name: l.name})} />
              </View>
            </View>
          ))}
          <Text variant="caption" className="mb-3">{t('order.partHint')}</Text>
          <Button testID="deliver-save" title={t('order.deliverSave')} disabled={!valid}
            loading={billOrder.isPending} onPress={() => saveDelivery()} />
        </ScrollView>
      </BottomSheet>
      <BottomSheet visible={pricing !== null} onClose={() => setPricing(null)}
        title={pricing ? t('order.ratesTitle', {name: pricing.customerName}) : ''}>
        <ScrollView className="px-5 pb-8" keyboardShouldPersistTaps="handled">
          <Text variant="caption" className="mb-3">{t('order.ratesHint')}</Text>
          {rateLines.map(l => (
            <View key={l.itemId} className="mb-3 flex-row items-center" style={{gap: 10}}>
              <Text className="flex-1 text-sm font-semibold text-slate-900">{l.name}</Text>
              <View style={{width: 110}}>
                <TextField testID={`rate-${l.itemId}`} value={agreed[l.itemId] ?? ''} keyboardType="decimal-pad"
                  placeholder={t('bill.rate')} accessibilityLabel={t('bill.rateFor', {name: l.name})}
                  onChangeText={v => setAgreed(r => ({...r, [l.itemId]: v.replace(/[^\d.]/g, '')}))} />
              </View>
            </View>
          ))}
          <Button testID="rates-save" title={t('order.ratesSave')} disabled={!ratesValid}
            loading={setRates.isPending} onPress={saveRates} />
        </ScrollView>
      </BottomSheet>
    </Screen>
  );
}
