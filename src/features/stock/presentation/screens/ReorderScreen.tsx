import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import React, {useState} from 'react';
import {Alert, Pressable, RefreshControl, ScrollView, View} from 'react-native';

import {FilterChip} from '@components/filters';
import {FormField, TextField} from '@components/form';
import {Button, EmptyState, ErrorState, Screen, Skeleton, Text} from '@components/ui';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS} from '@features/auth/rbac';
import {formatMoney} from '@features/reconciliation/domain/money';
import {reorderRemote, type PoStatus, type PurchaseOrder, type SlowMover, type Suggestion, type Suggestions}
  from '@features/stock/data/reorder.remote';
import {stockRemote, type Supplier} from '@features/stock/data/stock.remote';
import {formatQty, isQty} from '@features/stock/domain/qty';
import {makeStockClientId, STOCK_KEY} from '@features/stock/presentation/hooks';
import {StockMoveSheet} from '@features/stock/presentation/StockMoveSheet';
import {useT, type TKey} from '@/i18n';
import {formatDisplayDate} from '@utils/date';

const REORDER_KEY = 'reorder';
const PO_STYLE: Record<PoStatus, string> = {
  ordered: 'bg-blue-50 text-blue-800',
  part_received: 'bg-amber-50 text-amber-800',
  received: 'bg-green-50 text-green-800',
  cancelled: 'bg-slate-100 text-slate-700',
};

/**
 * Reorder (W5): what to order from the supplier, item by item with the maths
 * shown (sold in 14 / 28 days, per day, cover days, stock, on order); the owner
 * picks some, edits the quantities and makes a purchase order to one supplier.
 * Purchase orders: receive against them (a normal purchase, counted off what's
 * still to come) or cancel. Slow movers are listed with the capital they tie up.
 */
export function ReorderScreen(): React.JSX.Element {
  const t = useT();
  const {can} = usePermissions();
  const owner = can(PERMISSIONS.ENTRY_EDIT);
  const qc = useQueryClient();
  const [tab, setTab] = useState<'suggest' | 'orders'>('suggest');
  const suggestions = useQuery<Suggestions>({queryKey: [STOCK_KEY, REORDER_KEY], queryFn: reorderRemote.suggestions});
  const orders = useQuery<PurchaseOrder[]>({queryKey: [STOCK_KEY, REORDER_KEY, 'orders'], queryFn: () => reorderRemote.list('all'),
    enabled: tab === 'orders'});
  const suppliers = useQuery<Supplier[]>({queryKey: ['suppliers'], queryFn: stockRemote.suppliers, enabled: owner});
  const refresh = () => qc.invalidateQueries({queryKey: [STOCK_KEY]});
  const failed = (e: Error) => Alert.alert(t('form.couldNotSave'), e.message);

  // Picked lines: item → quantity (starts at the suggestion).
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [supplier, setSupplier] = useState('');
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [editingCover, setEditingCover] = useState<{itemId: string; value: string} | null>(null);
  const [receiving, setReceiving] = useState<{po: PurchaseOrder; line: PurchaseOrder['lines'][number]} | null>(null);
  const [clientId, setClientId] = useState(makeStockClientId);

  const create = useMutation({mutationFn: reorderRemote.create, onSuccess: refresh});
  const cover = useMutation({mutationFn: ({itemId, days}: {itemId: string; days: number | null}) =>
    reorderRemote.setCover(itemId, days), onSuccess: refresh});
  const cancel = useMutation({mutationFn: reorderRemote.cancel, onSuccess: refresh});

  const s: Suggestions | undefined = suggestions.data;
  const items: Suggestion[] = s?.items ?? [];
  const slow: SlowMover[] = s?.slowMovers ?? [];
  const lines = Object.entries(picked).filter(([, q]) => isQty(q));
  const typed = supplier.trim().toLowerCase();
  const supplierList: Supplier[] = suppliers.data ?? [];
  const poList: PurchaseOrder[] | undefined = orders.data;
  const matches: Supplier[] = supplierId || !typed ? [] : supplierList
    .filter(x => x.name.toLowerCase().includes(typed)).slice(0, 5);

  const toggle = (r: Suggestion) =>
    setPicked(p => {
      const next = {...p};
      if (r.itemId in next) delete next[r.itemId];
      else next[r.itemId] = String(Number(r.suggested));
      return next;
    });
  const makeOrder = () =>
    create.mutate(
      {clientId, ...(supplierId ? {supplierId} : {supplier: supplier.trim()}),
        lines: lines.map(([itemId, quantity]) => {
          const r = items.find(x => x.itemId === itemId);
          return {itemId, quantity, ...(r && Number(r.purchasePrice) > 0 ? {unitPrice: r.purchasePrice} : {})};
        })},
      {
        onSuccess: po => {
          setPicked({});
          setClientId(makeStockClientId());
          Alert.alert(t('reorder.createdTitle', {number: po.number}), t('reorder.createdMsg', {supplier: po.supplierName}));
          setTab('orders');
        },
        onError: failed,
      },
    );
  const saveCover = () => {
    if (!editingCover) return;
    const days = editingCover.value.trim() ? Number(editingCover.value) : null;
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) {
      Alert.alert(t('form.couldNotSave'), t('reorder.coverRange'));
      return;
    }
    cover.mutate({itemId: editingCover.itemId, days}, {onSuccess: () => setEditingCover(null), onError: failed});
  };
  const confirmCancel = (po: PurchaseOrder) =>
    Alert.alert(t('reorder.cancelTitle', {number: po.number}), t('reorder.cancelMsg'), [
      {text: t('common.no'), style: 'cancel'},
      {text: t('reorder.cancel'), style: 'destructive', onPress: () => cancel.mutate(po.id, {onError: failed})},
    ]);

  const active = tab === 'suggest' ? suggestions : orders;
  return (
    <Screen scroll={false}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}
        refreshControl={<RefreshControl refreshing={active.isRefetching} onRefresh={() => active.refetch()} />}>
        <Text variant="title">{t('reorder.title')}</Text>
        <View className="mt-3 flex-row" style={{gap: 8}}>
          <FilterChip testID="tab-suggest" label={t('reorder.tabSuggest')} selected={tab === 'suggest'} onPress={() => setTab('suggest')} />
          <FilterChip testID="tab-orders" label={t('reorder.tabOrders')} selected={tab === 'orders'} onPress={() => setTab('orders')} />
        </View>

        {active.isLoading ? <Skeleton className="mt-4 h-32 w-full" />
          : active.isError ? <ErrorState onRetry={() => active.refetch()} retrying={active.isFetching} /> : null}

        {tab === 'suggest' && s ? (
          <>
            <Text variant="caption" className="mt-2">{t('reorder.hint', {days: s.defaultCover})}</Text>
            {items.length === 0 ? <EmptyState icon="📦" title={t('reorder.noneTitle')} message={t('reorder.noneMsg')} /> : null}
            {items.map(r => {
              const on = r.itemId in picked;
              return (
                <View key={r.itemId} testID={`suggest-${r.itemId}`} className="mt-3 rounded-2xl border border-border bg-white p-4">
                  <View className="flex-row items-center justify-between">
                    <Text className="flex-1 text-base font-semibold text-slate-900">{r.name}</Text>
                    <Text className="text-base font-bold text-primary">
                      {t('reorder.suggested', {qty: formatQty(r.suggested, r.unit)})}
                    </Text>
                  </View>
                  <Text variant="caption" className="mt-1">
                    {t('reorder.sold', {q28: formatQty(r.sold28), q14: formatQty(r.sold14), daily: formatQty(r.daily, r.unit)})}
                  </Text>
                  <Text variant="caption">
                    {t('reorder.maths', {cover: r.coverDays, need: formatQty(r.need), stock: formatQty(r.stock),
                      onOrder: formatQty(r.onOrder), suggested: formatQty(r.suggested)})}
                  </Text>
                  {editingCover?.itemId === r.itemId ? (
                    <View className="mt-2 flex-row items-center" style={{gap: 8}}>
                      <View style={{width: 90}}>
                        <TextField testID={`cover-${r.itemId}`} value={editingCover.value} keyboardType="number-pad"
                          onChangeText={v => setEditingCover({itemId: r.itemId, value: v.replace(/\D/g, '')})}
                          placeholder={String(s.defaultCover)} accessibilityLabel={t('reorder.coverDays')} />
                      </View>
                      <Button testID={`cover-save-${r.itemId}`} title={t('reorder.saveCover')} variant="secondary"
                        fullWidth={false} loading={cover.isPending} onPress={saveCover} />
                    </View>
                  ) : owner ? (
                    <Pressable testID={`cover-edit-${r.itemId}`} accessibilityRole="button"
                      onPress={() => setEditingCover({itemId: r.itemId, value: r.coverIsDefault ? '' : String(r.coverDays)})}
                      className="mt-1 self-start">
                      <Text className="text-sm font-semibold text-primary">
                        ✎ {t(r.coverIsDefault ? 'reorder.coverDefault' : 'reorder.coverOwn', {days: r.coverDays})}
                      </Text>
                    </Pressable>
                  ) : null}
                  {owner ? (
                    <View className="mt-3 flex-row items-center" style={{gap: 8}}>
                      <FilterChip testID={`pick-${r.itemId}`} label={t('reorder.pick')} selected={on} onPress={() => toggle(r)} />
                      {on ? (
                        <View style={{width: 100}}>
                          <TextField testID={`qty-${r.itemId}`} value={picked[r.itemId]} keyboardType="decimal-pad"
                            onChangeText={v => setPicked(p => ({...p, [r.itemId]: v.replace(/[^\d.]/g, '')}))}
                            accessibilityLabel={t('bill.qtyFor', {name: r.name})} />
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            })}

            {owner && lines.length > 0 ? (
              <View className="mt-4 rounded-2xl border border-primary bg-white p-4" style={{gap: 8}}>
                <FormField label={t('stock.supplier')} required>
                  <TextField testID="po-supplier" value={supplier} maxLength={200}
                    onChangeText={v => { setSupplier(v); setSupplierId(null); }} accessibilityLabel={t('stock.supplier')} />
                </FormField>
                {matches.map(m => (
                  <Pressable key={m.id} testID={`po-supplier-${m.id}`} onPress={() => { setSupplier(m.name); setSupplierId(m.id); }}>
                    <Text className="py-1 text-sm text-primary">{m.name}</Text>
                  </Pressable>
                ))}
                <Button testID="po-create" title={t('reorder.create', {count: lines.length})}
                  disabled={!supplier.trim()} loading={create.isPending} onPress={makeOrder} />
              </View>
            ) : null}

            {slow.length > 0 ? (
              <View testID="slow-movers" className="mt-6 rounded-2xl border border-amber-300 bg-amber-50 p-4" style={{gap: 4}}>
                <Text className="text-base font-bold text-amber-900">{t('reorder.slowTitle')}</Text>
                <Text variant="caption">
                  {t('reorder.slowHint', {value: formatMoney(slow.reduce((a, x) => a + Number(x.value), 0).toFixed(2))})}
                </Text>
                {slow.map(x => (
                  <Text key={x.itemId} className="text-sm text-slate-800">
                    {x.name}: {formatQty(x.stock, x.unit)} · {formatMoney(x.value)} · {t('reorder.suggested', {qty: '0'})}
                  </Text>
                ))}
              </View>
            ) : null}
          </>
        ) : null}

        {tab === 'orders' && poList ? (
          <>
            {poList.length === 0 ? <EmptyState icon="🧾" title={t('reorder.noOrders')} /> : null}
            {poList.map(po => (
              <View key={po.id} testID={`po-${po.id}`} className="mt-3 rounded-2xl border border-border bg-white p-4">
                <View className="flex-row items-center justify-between">
                  <Text className="flex-1 text-base font-semibold text-slate-900">{po.number} · {po.supplierName}</Text>
                  <Text className={`rounded-full px-2 py-0.5 text-xs ${PO_STYLE[po.status]}`}>
                    {t(`reorder.status.${po.status}` as TKey)}
                  </Text>
                </View>
                <Text variant="caption">{t('reorder.orderedOn', {date: formatDisplayDate(po.orderedOn)})}</Text>
                {po.lines.map(l => (
                  <View key={l.itemId} className="mt-2 flex-row items-center justify-between">
                    <Text className="flex-1 text-sm text-slate-800">
                      {l.name}: {t('reorder.receivedOf', {received: formatQty(l.received), ordered: formatQty(l.ordered, l.unit)})}
                      {Number(l.outstanding) > 0 ? ` · ${t('reorder.toCome', {qty: formatQty(l.outstanding)})}` : ''}
                    </Text>
                    {owner && Number(l.outstanding) > 0 && (po.status === 'ordered' || po.status === 'part_received') ? (
                      <Pressable testID={`receive-${po.id}-${l.itemId}`} accessibilityRole="button"
                        onPress={() => setReceiving({po, line: l})} className="rounded-xl bg-green-50 px-3 py-1.5">
                        <Text className="text-sm font-semibold text-green-800">{t('reorder.receive')}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ))}
                {owner && (po.status === 'ordered' || po.status === 'part_received') ? (
                  <Pressable testID={`po-cancel-${po.id}`} accessibilityRole="button" onPress={() => confirmCancel(po)}
                    className="mt-3 self-start">
                    <Text className="text-sm font-semibold text-red-700">{t('reorder.cancel')}</Text>
                  </Pressable>
                ) : null}
              </View>
            ))}
          </>
        ) : null}
      </ScrollView>

      <StockMoveSheet
        action={receiving ? 'purchase' : null}
        item={receiving ? {id: receiving.line.itemId, name: receiving.line.name, unit: receiving.line.unit} : null}
        vans={[]}
        order={receiving ? {id: receiving.po.id, number: receiving.po.number, supplierId: receiving.po.supplierId,
          supplierName: receiving.po.supplierName, qty: receiving.line.outstanding, unitPrice: receiving.line.unitPrice} : undefined}
        onClose={() => setReceiving(null)}
      />
    </Screen>
  );
}
