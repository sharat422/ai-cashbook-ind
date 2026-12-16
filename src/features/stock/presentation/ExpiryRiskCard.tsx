import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import React, {useState} from 'react';
import {Alert, Pressable, View} from 'react-native';

import {FilterChip} from '@components/filters';
import {FormField, TextField} from '@components/form';
import {BottomSheet, Button, Text} from '@components/ui';
import {formatMoney} from '@features/reconciliation/domain/money';
import {stockRemote, type ExpiryRow, type SegregateInput, type Van} from '@features/stock/data/stock.remote';
import {formatQty, isQty} from '@features/stock/domain/qty';
import {makeStockClientId, STOCK_KEY} from '@features/stock/presentation/hooks';
import {vanLabel} from '@features/stock/presentation/vanLabel';
import {useT} from '@/i18n';
import {formatDisplayDate, todayIST} from '@utils/date';

/** Take expired or damaged stock out of what can be sold (W4): its own move, never an edit. */
export function useSegregate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SegregateInput) => stockRemote.segregate(input),
    onSuccess: () => qc.invalidateQueries({queryKey: [STOCK_KEY]}),
  });
}

/**
 * Stock at risk (W4): batches expiring in the next 30 days, or already
 * expired, with quantity and value — soonest first. The owner takes expired or
 * damaged stock out of what can be sold from here.
 */
export function ExpiryRiskCard({vans, canSegregate}: {vans: Van[]; canSegregate: boolean}): React.JSX.Element | null {
  const t = useT();
  const risk = useQuery<ExpiryRow[]>({queryKey: [STOCK_KEY, 'expiry'], queryFn: stockRemote.expiry});
  const segregate = useSegregate();
  const [row, setRow] = useState<ExpiryRow | null>(null);
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState<'expired' | 'damaged'>('expired');
  const [clientId, setClientId] = useState('');
  const rows: ExpiryRow[] = risk.data ?? [];
  if (rows.length === 0) return null;

  const total = rows.reduce((s, r) => s + Number(r.value), 0);
  const open = (r: ExpiryRow) => {
    setRow(r);
    setQty(String(Number(r.qty)));
    setReason(r.expired ? 'expired' : 'damaged');
    setClientId(makeStockClientId());
  };
  const save = () => {
    if (!row) return;
    segregate.mutate(
      {clientId, itemId: row.itemId, quantity: qty, location: row.location, vanUserId: row.vanUserId ?? undefined,
        batch: row.batch, expiry: row.expiry, reason, date: todayIST()},
      {
        onSuccess: () => {
          setRow(null);
          Alert.alert(t('expiry.takenOutTitle'), t('expiry.takenOutMsg', {qty: formatQty(qty, row.unit), item: row.name}));
        },
        onError: e => Alert.alert(t('form.couldNotSave'), e.message),
      },
    );
  };
  const place = (r: ExpiryRow) => (r.location === 'godown' ? `🏬 ${t('stock.godown')}`
    : vanLabel(t, vans.find(v => v.userId === r.vanUserId)));

  return (
    <View testID="expiry-risk" className="rounded-2xl border border-amber-300 bg-amber-50 p-4" style={{gap: 6}}>
      <Text className="text-base font-bold text-amber-900">{t('expiry.title')}</Text>
      <Text variant="caption">{t('expiry.summary', {count: rows.length, value: formatMoney(total.toFixed(2))})}</Text>
      {rows.map(r => (
        <View key={`${r.itemId}-${r.batch}-${r.expiry}-${r.location}-${r.vanUserId ?? ''}`}
          className="flex-row items-center justify-between border-t border-amber-200 pt-2">
          <View className="flex-1">
            <Text className="text-sm font-semibold text-slate-900">
              {r.name}{r.batch ? ` · ${t('expiry.batch', {batch: r.batch})}` : ''}
            </Text>
            <Text variant="caption">
              {place(r)} · {formatQty(r.qty, r.unit)} · {formatMoney(r.value)}
            </Text>
            <Text className={`text-xs font-semibold ${r.expired ? 'text-red-700' : 'text-amber-800'}`}>
              {r.expired ? t('expiry.expiredOn', {date: formatDisplayDate(r.expiry)})
                : t('expiry.daysLeft', {count: r.daysLeft, date: formatDisplayDate(r.expiry)})}
            </Text>
          </View>
          {canSegregate ? (
            <Pressable testID={`take-out-${r.itemId}-${r.batch}`} accessibilityRole="button" onPress={() => open(r)}
              className="rounded-xl bg-white px-3 py-2">
              <Text className="text-sm font-semibold text-red-700">{t('expiry.takeOut')}</Text>
            </Pressable>
          ) : null}
        </View>
      ))}

      <BottomSheet visible={row !== null} onClose={() => setRow(null)}
        title={row ? t('expiry.takeOutTitle', {item: row.name}) : ''}>
        <View className="px-5 pb-8" style={{gap: 10}}>
          {row ? <Text variant="caption">{t('expiry.takeOutHint', {qty: formatQty(row.qty, row.unit)})}</Text> : null}
          <View className="flex-row" style={{gap: 8}}>
            <FilterChip testID="reason-expired" label={t('expiry.reason.expired')} selected={reason === 'expired'}
              onPress={() => setReason('expired')} />
            <FilterChip testID="reason-damaged" label={t('expiry.reason.damaged')} selected={reason === 'damaged'}
              onPress={() => setReason('damaged')} />
          </View>
          <FormField label={t('stock.quantity')} required>
            <TextField testID="take-out-qty" value={qty} keyboardType="decimal-pad"
              onChangeText={v => setQty(v.replace(/[^\d.]/g, ''))} accessibilityLabel={t('stock.quantity')} />
          </FormField>
          <Button testID="take-out-save" title={t('expiry.takeOut')} disabled={!isQty(qty) || (row ? Number(qty) > Number(row.qty) : true)}
            loading={segregate.isPending} onPress={save} />
        </View>
      </BottomSheet>
    </View>
  );
}
