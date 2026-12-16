import React, {useState} from 'react';
import {Alert, Image, Modal, Pressable, RefreshControl, ScrollView, View} from 'react-native';
import {SvgXml} from 'react-native-svg';

import {DateField} from '@components/form';
import {Button, EmptyState, ErrorState, Screen, Skeleton, Text} from '@components/ui';
import {deliveriesRemote, type Delivery, type DeliveryOutcome, type DriverDay, type RunOrder} from '@features/deliveries/data/deliveries.remote';
import {useDeliveryMutations, useDriverDay} from '@features/deliveries/presentation/hooks';
import {formatMoney} from '@features/reconciliation/domain/money';
import {useT, type TKey} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {formatTimestamp, todayIST} from '@utils/date';
import {DeliverySheet, type DeliveryTarget} from '../components/DeliverySheet';

export const OUTCOME_STYLE: Record<DeliveryOutcome | 'pending', string> = {
  delivered: 'bg-green-50 text-green-800',
  short: 'bg-amber-50 text-amber-800',
  refused: 'bg-red-50 text-red-700',
  not_attempted: 'bg-slate-100 text-slate-700',
  pending: 'bg-red-50 text-red-700',
};

/** base64 → text, for a signature's SVG (no atob on older Hermes). */
function fromBase64(b64: string): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let bits = 0, value = 0, out = '';
  for (const ch of b64.replace(/=+$/, '')) {
    value = (value << 6) | abc.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((value >> bits) & 0xff);
    }
  }
  return out;
}

/**
 * The driver's day (W2): every order they carried and what happened to it,
 * PODs and proofs, cash taken, returns and exceptions — and Close the day,
 * which the server refuses while any order has no outcome. The owner opens
 * any driver's day from Deliveries.
 */
export function DriverDayScreen({route}: AppScreenProps<'DriverDay'>): React.JSX.Element {
  const t = useT();
  const userId = route.params?.userId;
  const [date, setDate] = useState(route.params?.date ?? todayIST());
  const day = useDriverDay(date, userId);
  const {close} = useDeliveryMutations();
  const [target, setTarget] = useState<DeliveryTarget | null>(null);
  const [proof, setProof] = useState<{kind: string; contentType: string; data: string} | null>(null);

  const showProof = (d: Delivery) =>
    deliveriesRemote.proof(d.id).then(setProof, e => Alert.alert(t('form.couldNotSave'), e.message));
  const closeDay = () =>
    close.mutate({date, userId}, {
      onSuccess: () => Alert.alert(t('day.closeTitle'), t('day.closedMsg')),
      onError: e => Alert.alert(t('day.cantClose'), e.message),
    });

  const d: DriverDay | undefined = day.data;
  return (
    <Screen scroll={false}>
      <ScrollView contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}
        refreshControl={<RefreshControl refreshing={day.isRefetching} onRefresh={() => day.refetch()} />}>
        <Text variant="title">{userId && d ? t('day.titleFor', {name: d.name}) : t('day.title')}</Text>
        <View className="mt-3"><DateField value={date} onChange={setDate} /></View>

        {day.isLoading ? <Skeleton className="mt-4 h-32 w-full" />
          : day.isError ? <ErrorState onRetry={() => day.refetch()} retrying={day.isFetching} />
          : d ? (
          <>
            {d.closedAt ? (
              <Text testID="day-closed" className="mt-4 rounded-xl bg-green-50 p-3 text-sm font-semibold text-green-800">
                ✓ {t('day.closedAt', {time: formatTimestamp(d.closedAt)})}
              </Text>
            ) : null}
            <View testID="day-summary" className="mt-4 flex-row flex-wrap rounded-2xl bg-slate-900 p-4" style={{rowGap: 10}}>
              <Figure label={t('day.pods')} value={String(d.pods)} />
              <Figure label={t('day.proofs')} value={String(d.proofs)} />
              <Figure label={t('day.cash')} value={formatMoney(d.cashCollected)} />
              <Figure label={t('day.returns')} value={String(d.returns.length)} />
              <Figure label={t('day.exceptions')} value={String(d.exceptions.length)} />
            </View>

            <Text variant="label" className="mt-5">{t('day.run')}</Text>
            {d.run.length === 0 ? <EmptyState icon="🚚" title={t('day.empty')} /> : null}
            {d.run.map((o: RunOrder) => {
              const open = o.bills.filter(b => !b.confirmed);
              const unbilled = o.status === 'loaded' || o.status === 'part_billed';
              return (
                <View key={o.orderId} testID={`run-${o.orderId}`} className="mt-3 rounded-2xl border border-border bg-white p-4">
                  <View className="flex-row items-center justify-between">
                    <Text className="flex-1 text-base font-semibold text-slate-900">{o.customerName}</Text>
                    <Text className={`rounded-full px-2 py-0.5 text-xs ${OUTCOME_STYLE[o.outcome ?? 'pending']}`}>
                      {o.outcome ? t(`pod.outcome.${o.outcome}` as TKey) : t('day.noOutcome')}
                    </Text>
                  </View>
                  {o.beatName ? <Text variant="caption">{o.beatName}</Text> : null}
                  {o.reason ? <Text variant="caption">{t(`pod.reason.${o.reason}` as TKey)}</Text> : null}
                  <View className="mt-3 flex-row flex-wrap" style={{gap: 8}}>
                    {open.map(b => (
                      <Pressable key={b.id} testID={`confirm-${b.id}`} accessibilityRole="button"
                        onPress={() => setTarget({customerName: o.customerName, billId: b.id, billNumber: b.billNumber})}
                        className="grow basis-[45%] items-center rounded-xl bg-green-50 py-2">
                        <Text className="text-sm font-semibold text-green-800">{t('day.confirm')} · {b.billNumber}</Text>
                      </Pressable>
                    ))}
                    {unbilled && !o.outcome ? (
                      <Pressable testID={`outcome-${o.orderId}`} accessibilityRole="button"
                        onPress={() => setTarget({customerName: o.customerName, orderId: o.orderId})}
                        className="grow basis-[45%] items-center rounded-xl bg-slate-100 py-2">
                        <Text className="text-sm font-semibold text-slate-800">{t('day.recordOutcome')}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              );
            })}

            {d.returns.length > 0 ? <Text variant="label" className="mt-5">{t('day.returns')}</Text> : null}
            {d.returns.map(r => (
              <Text key={r.billNumber} className="mt-1 text-sm text-slate-800">
                {r.billNumber} · {r.customerName} · {formatMoney(r.total)}
              </Text>
            ))}
            {d.deliveries.some(x => x.proofKind) ? <Text variant="label" className="mt-5">{t('day.proofsList')}</Text> : null}
            {d.deliveries.filter(x => x.proofKind).map(x => (
              <Pressable key={x.id} testID={`proof-${x.id}`} accessibilityRole="button" onPress={() => showProof(x)}
                className="mt-1 py-1">
                <Text className="text-sm font-semibold text-primary">
                  {x.proofKind === 'signature' ? '✍️' : '📷'} {x.customerName} · {x.receiverName ?? ''}
                </Text>
              </Pressable>
            ))}
            {d.exceptions.length > 0 ? <Text variant="label" className="mt-5">{t('day.exceptions')}</Text> : null}
            {d.exceptions.map(x => (
              <Text key={x.id} className="mt-1 text-sm text-slate-800">
                {x.customerName} · {t(`pod.outcome.${x.outcome}` as TKey)}
                {x.reason ? ` · ${t(`pod.reason.${x.reason}` as TKey)}` : ''}{x.note ? ` · ${x.note}` : ''}
              </Text>
            ))}

            {!d.closedAt ? (
              <Button testID="close-day" title={t('day.close')} className="mt-6" loading={close.isPending} onPress={closeDay} />
            ) : null}
          </>
        ) : null}
      </ScrollView>

      <DeliverySheet target={target} onClose={() => setTarget(null)} />
      <Modal visible={proof !== null} transparent animationType="fade" onRequestClose={() => setProof(null)}>
        <Pressable className="flex-1 items-center justify-center bg-black/60 p-6" onPress={() => setProof(null)}>
          <View testID="proof-view" className="w-full rounded-2xl bg-white p-4" style={{height: 320}}>
            {proof?.kind === 'signature' ? <SvgXml xml={fromBase64(proof.data)} width="100%" height="100%" />
              : proof ? <Image source={{uri: `data:${proof.contentType};base64,${proof.data}`}} style={{flex: 1}} resizeMode="contain" />
              : null}
          </View>
        </Pressable>
      </Modal>
    </Screen>
  );
}

function Figure({label, value}: {label: string; value: string}) {
  return (
    <View className="w-1/2">
      <Text className="text-xs text-slate-400">{label}</Text>
      <Text className="text-base font-bold text-white">{value}</Text>
    </View>
  );
}
