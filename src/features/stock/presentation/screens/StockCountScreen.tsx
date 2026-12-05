import {useQuery, useQueryClient} from '@tanstack/react-query';
import React, {useMemo, useState} from 'react';
import {Alert, ScrollView, View} from 'react-native';

import {FilterChip} from '@components/filters';
import {DateField, TextField} from '@components/form';
import {Button, ErrorState, Screen, Skeleton, Text} from '@components/ui';
import {stockRemote, type CountResult, type StockItem, type Van} from '@features/stock/data/stock.remote';
import {difference, formatQty, isQty, toMilli} from '@features/stock/domain/qty';
import {useConnectivity} from '@features/income/presentation/hooks/useConnectivity';
import {makeStockClientId, useStockLevels, useStockMutations} from '@features/stock/presentation/hooks';
import {vanLabel} from '@features/stock/presentation/vanLabel';
import {useSegregate} from '@features/stock/presentation/ExpiryRiskCard';
import {useT} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {formatTimestamp, todayIST} from '@utils/date';

/**
 * Monthly stock count for one place (godown or a van): system stock next to
 * the physical count, the difference, and on save a logged correction so
 * system stock equals what was counted. The server decides "within ±2%".
 */
export function StockCountScreen(_: AppScreenProps<'StockCount'>): React.JSX.Element {
  const t = useT();
  const levels = useStockLevels();
  const {count} = useStockMutations();
  const online = useConnectivity();
  const [date, setDate] = useState(todayIST());
  // The month of the count's date: confirm (lock) it, or reopen it.
  const queryClient = useQueryClient();
  const monthKey = ['stock', 'month-status', date.slice(0, 7)];
  const month = useQuery({queryKey: monthKey, queryFn: () => stockRemote.monthStatus(date)});
  const [locking, setLocking] = useState(false);
  const changeLock = (lock: boolean) =>
    Alert.alert(lock ? t('stock.lockTitle') : t('stock.unlockTitle'), lock ? t('stock.lockMsg') : t('stock.unlockMsg'), [
      {text: t('common.cancel'), style: 'cancel'},
      {text: lock ? t('stock.lockMonth') : t('stock.unlockMonth'), style: lock ? 'default' : 'destructive', onPress: async () => {
        setLocking(true);
        try {
          await (lock ? stockRemote.lockMonth : stockRemote.unlockMonth)(date.slice(0, 7));
          await queryClient.invalidateQueries({queryKey: ['stock']});
        } catch (e) {
          Alert.alert(t('form.couldNotSave'), e instanceof Error ? e.message : String(e));
        } finally {
          setLocking(false);
        }
      }},
    ]);
  const [where, setWhere] = useState<string>('godown'); // 'godown' or a van user id
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [result, setResult] = useState<CountResult | null>(null);
  const segregate = useSegregate();
  // W4: what the count found past its expiry, proposed for taking out.
  const expired = (result?.lines ?? []).flatMap(l => (l.expired ?? []).map(b => ({itemId: l.itemId, ...b})));
  const takeOutExpired = async () => {
    if (!result) return;
    try {
      for (const b of expired) {
        await segregate.mutateAsync({clientId: makeStockClientId(), itemId: b.itemId, quantity: b.qty,
          location: result.location, vanUserId: result.vanUserId ?? undefined, batch: b.batch, expiry: b.expiry,
          reason: 'expired', date: todayIST()});
      }
      setResult({...result, lines: result.lines.map(l => ({...l, expired: []}))});
      Alert.alert(t('expiry.takenOutTitle'), t('expiry.countTakenOut', {count: expired.length}));
    } catch (e) {
      Alert.alert(t('form.couldNotSave'), e instanceof Error ? e.message : t('common.tryAgainMsg'));
    }
  };
  const [clientId, setClientId] = useState(makeStockClientId);

  const items: StockItem[] = useMemo(() => levels.data?.items ?? [], [levels.data]);
  const vans: Van[] = levels.data?.vans ?? [];
  const system = (id: string) => {
    const it = items.find(i => i.id === id);
    if (!it) return '0';
    return where === 'godown' ? it.godown : it.vans[where] ?? '0.000';
  };

  if (levels.isLoading) {
    return (
      <Screen>
        <Skeleton className="mt-6 h-40 w-full" />
      </Screen>
    );
  }
  if (levels.isError || !levels.data) {
    return (
      <Screen>
        <ErrorState onRetry={() => levels.refetch()} retrying={levels.isFetching} />
      </Screen>
    );
  }

  const entered = Object.entries(counted).filter(([, v]) => v.trim() !== '');
  const invalid = entered.some(([, v]) => !isQty(v, true));
  const pick = (w: string) => {
    setWhere(w);
    setCounted({});
    setResult(null);
    setClientId(makeStockClientId());
  };

  const save = () =>
    count.mutate(
      {
        clientId,
        location: where === 'godown' ? 'godown' : 'van',
        vanUserId: where === 'godown' ? undefined : where,
        date,
        lines: entered.map(([itemId, v]) => ({itemId, counted: v.trim()})),
      },
      {
        onSuccess: (r: CountResult) => {
          setResult(r);
          setCounted({});
          setClientId(makeStockClientId());
        },
        onError: (e: Error) => Alert.alert(t('form.couldNotSave'), e.message),
      },
    );

  const nameOf = (id: string) => items.find(i => i.id === id)?.name ?? '';
  const unitOf = (id: string) => items.find(i => i.id === id)?.unit ?? null;

  return (
    <Screen scroll={false}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}>
        <Text variant="title">{t('stock.countTitle')}</Text>
        <Text variant="caption" className="mt-1">{t('stock.countHint')}</Text>
        {/* A count is the stock at one moment, so it's never saved offline to post later. */}
        <Text testID="count-online-only" variant="caption" className={`mt-1 ${online ? '' : 'font-semibold text-red-700'}`}>
          {online ? t('stock.countOnlineOnly') : t('stock.countNeedsConnection')}
        </Text>
        <View className="mt-4 flex-row flex-wrap" style={{gap: 8}}>
          <FilterChip label={`🏬 ${t('stock.godown')}`} selected={where === 'godown'} onPress={() => pick('godown')} />
          {vans.map(v => (
            <FilterChip key={v.userId} label={vanLabel(t, v)} selected={where === v.userId}
              onPress={() => pick(v.userId)} />
          ))}
        </View>
        <View className="mt-3">
          <DateField value={date} onChange={setDate} />
        </View>
        {month.data ? (
          <View testID="month-lock" className={`mt-3 rounded-xl p-3 ${month.data.locked ? 'bg-slate-100' : 'bg-white'}`} style={{gap: 6}}>
            <Text className="text-sm font-semibold">
              {month.data.locked ? `🔒 ${t('stock.monthLocked', {month: month.data.month})}` : t('stock.monthOpen', {month: month.data.month})}
            </Text>
            {month.data.unlockedAt ? (
              <Text variant="caption">{t('stock.unlockedBy', {
                who: month.data.unlockedBy?.name ?? t('stock.theOwner'), when: formatTimestamp(month.data.unlockedAt)})}</Text>
            ) : null}
            {month.data.locked ? (
              <Button testID="unlock-month" title={t('stock.unlockMonth')} variant="ghost" disabled={locking}
                onPress={() => changeLock(false)} />
            ) : month.data.counted ? (
              <Button testID="lock-month" title={t('stock.lockMonth')} variant="secondary" disabled={locking || !online}
                onPress={() => changeLock(true)} />
            ) : null}
          </View>
        ) : null}

        {result ? (
          <View testID="count-result" className="mt-5 rounded-2xl border border-border bg-white p-4" style={{gap: 10}}>
            <Text className={`text-sm font-bold ${result.allWithinTolerance ? 'text-green-700' : 'text-red-700'}`}>
              {result.allWithinTolerance ? t('stock.countAllMatched') : t('stock.countSomeOff')}
            </Text>
            {result.lines.map(l => (
              <View key={l.itemId} className="flex-row justify-between">
                <Text className="flex-1 text-sm text-slate-900">{nameOf(l.itemId)}</Text>
                <Text className={`text-sm font-semibold ${l.withinTolerance ? 'text-green-700' : 'text-red-700'}`}>
                  {toMilli(l.difference) === 0
                    ? t('stock.exact')
                    : `${formatQty(l.difference, unitOf(l.itemId))}${l.differencePct ? ` (${l.differencePct}%)` : ''}${
                        l.withinTolerance ? ` · ${t('stock.within2')}` : ''
                      }`}
                </Text>
              </View>
            ))}
            <Text variant="caption">{t('stock.countLogged')}</Text>
            {expired.length > 0 ? (
              <View testID="count-expired" className="rounded-xl bg-red-50 p-3" style={{gap: 4}}>
                <Text className="text-sm font-bold text-red-800">{t('expiry.countFound')}</Text>
                {expired.map(b => (
                  <Text key={`${b.itemId}-${b.batch}-${b.expiry}`} className="text-sm text-red-800">
                    {nameOf(b.itemId)}{b.batch ? ` · ${t('expiry.batch', {batch: b.batch})}` : ''} · {formatQty(b.qty, unitOf(b.itemId))}
                  </Text>
                ))}
                <Button testID="count-take-out" title={t('expiry.takeOutExpired')} className="mt-1"
                  loading={segregate.isPending} onPress={takeOutExpired} />
              </View>
            ) : null}
          </View>
        ) : null}

        <View className="mt-5" style={{gap: 10}}>
          {items.map(it => {
            const sys = system(it.id);
            const v = counted[it.id] ?? '';
            const diff = v.trim() && isQty(v, true) ? difference(v, sys) : null;
            return (
              <View key={it.id} className="rounded-2xl border border-border bg-white p-3">
                <View className="flex-row items-center" style={{gap: 10}}>
                  <View className="flex-1">
                    <Text className="text-sm font-semibold text-slate-900">{it.name}</Text>
                    <Text variant="caption">{t('stock.system', {qty: formatQty(sys, it.unit)})}</Text>
                  </View>
                  <View style={{width: 110}}>
                    <TextField
                      value={v}
                      onChangeText={x => setCounted(c => ({...c, [it.id]: x.replace(/[^\d.]/g, '')}))}
                      keyboardType="decimal-pad"
                      placeholder={t('stock.counted')}
                      accessibilityLabel={t('stock.countedFor', {name: it.name})}
                    />
                  </View>
                </View>
                {diff !== null ? (
                  <Text variant="caption" className="mt-1">{t('stock.diff', {qty: formatQty(diff, it.unit)})}</Text>
                ) : null}
              </View>
            );
          })}
        </View>

        <Button title={t('stock.saveCount', {count: entered.length})} className="mt-6"
          disabled={entered.length === 0 || invalid || !online} loading={count.isPending} onPress={save} />
      </ScrollView>
    </Screen>
  );
}
