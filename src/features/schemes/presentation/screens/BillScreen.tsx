import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import React, {useState} from 'react';
import {Alert, Pressable, ScrollView, View} from 'react-native';

import {NetworkError, WeakSignalError} from '@api/client';
import {connectivity} from '@/services/network/connectivity';
import {FilterChip} from '@components/filters';
import {DateField, TextField} from '@components/form';
import {Button, Screen, Select, Text} from '@components/ui';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS} from '@features/auth/rbac';
import {ItemPicker} from '@features/items/presentation/components/ItemPicker';
import {formatMoney} from '@features/reconciliation/domain/money';
import {isOverLimit, schemesRemote, shortLines, type BillInput, type BillPreview, type PreviewLine,
  type ShortLine} from '@features/schemes/data/schemes.remote';
import {makeBillClientId, useCreateBill} from '@features/schemes/presentation/hooks';
import {ORDERS_KEY, useOrderMutations} from '@features/orders/presentation/hooks';
import {orderDraftsRemote} from '@features/orders/data/orderDrafts.remote';
import type {Order} from '@features/orders/data/orders.remote';
import type {StockItem, Van, VanItem} from '@features/stock/data/stock.remote';
import {LEDGER_KEY} from '@features/customers/presentation/hooks/useCustomerLedger';
import {stockText} from '@features/stock/domain/availability';
import {useConnectivity} from '@features/income/presentation/hooks/useConnectivity';
import {queueStock} from '@features/stock/data/stockQueue';
import {formatQty, isQty} from '@features/stock/domain/qty';
import {useStockLevels, useVanStock} from '@features/stock/presentation/hooks';
import {vanLabel} from '@features/stock/presentation/vanLabel';
import {useT} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {useDebouncedValue} from '@/shared/hooks/useDebouncedValue';
import {todayIST} from '@utils/date';

interface Line {
  itemId: string;
  name: string;
  unit?: string | null;
  trackStock?: boolean;
  stockQty?: number;
  saleableQty?: string;
  /** The item's sale price when picked: the rate box starts here. */
  salePrice: number;
  quantity: string;
  /** Typed by the owner; left out = the item's sale price. */
  rate?: string;
}

const isRate = (r: string | undefined) => r === undefined || /^\d+(\.\d{1,2})?$/.test(r);

/**
 * An item bill to a retailer. Schemes are applied by the server and shown as
 * their own lines; saving puts the total on the retailer's credit and takes
 * the goods (paid + free) out of the godown or the salesperson's van.
 *
 * With `book` (W1, from the beat): the same lines and schemes, saved as an order
 * for the godown's queue — no stock moves and nothing goes on credit until it's
 * delivered. Any product can be booked (not just what's in the van), at its price.
 */
export function BillScreen({navigation, route}: AppScreenProps<'Bill'>): React.JSX.Element {
  const t = useT();
  const {customer, beatId, book = false, draftId} = route.params;
  const {can} = usePermissions();
  const seesAll = can(PERMISSIONS.DATA_VIEW); // owner/accountant: any place, the catalogue (searched, paged)
  const canEditRate = can(PERMISSIONS.ENTRY_EDIT); // the owner: a bill's rate, or an order's agreed rate
  const online = useConnectivity();
  const levels = useStockLevels(seesAll && !book);
  const myVan = useVanStock(undefined, !seesAll && !book);
  const vans: Van[] = seesAll ? levels.data?.vans ?? [] : [];
  const vanItems: VanItem[] = myVan.data ?? []; // staff: only what's in their van

  const [where, setWhere] = useState<string>(seesAll ? 'godown' : 'myvan'); // 'godown' | 'myvan' | van user id
  const [date, setDate] = useState(todayIST());
  const [lines, setLines] = useState<Line[]>([]);
  const [clientId] = useState(makeBillClientId);
  const createBill = useCreateBill();
  const {book: bookOrder} = useOrderMutations();

  const input: BillInput = {
    clientId,
    customerId: customer.id,
    date,
    location: where === 'godown' ? 'godown' : 'van',
    vanUserId: where === 'godown' || where === 'myvan' ? undefined : where,
    beatId,
    lines: lines.filter(l => isQty(l.quantity) && isRate(l.rate))
      .map(l => ({itemId: l.itemId, quantity: l.quantity, ...(l.rate !== undefined ? {rate: l.rate} : {})})),
  };
  const debounced = useDebouncedValue(input);
  const preview = useQuery<BillPreview>({
    queryKey: ['bill-preview', debounced],
    queryFn: () => schemesRemote.preview(debounced),
    enabled: debounced.lines.length > 0,
    retry: false,
  });

  const unused = vanItems.filter(p => !lines.some(l => l.itemId === p.id));
  const option = (p: VanItem) => unused.some(other => other.id !== p.id && other.name === p.name)
    ? p.name + ' · ' + p.id : p.name;
  const byName = new Map(unused.map(p => [option(p), p]));
  const byItem = React.useMemo(() => new Map<string, StockItem>(levels.data?.items.map((i: StockItem) => [i.id, i])), [levels.data]);
  type Product = Omit<Line, 'itemId' | 'quantity' | 'rate'> & {id: string};
  const availability = (id: string, item: Pick<Line, 'trackStock' | 'unit' | 'stockQty' | 'saleableQty'>) => {
    if (book) {
      return stockText(t, {tracked: item.trackStock, unit: item.unit, physical: item.stockQty?.toFixed(3),
        saleable: item.saleableQty}, !online);
    }
    if (!seesAll) {
      const van = vanItems.find(v => v.id === id);
      return stockText(t, {physical: van?.quantity, saleable: van?.saleable, unit: van?.unit},
        !online || myVan.isError || myVan.isPaused);
    }
    const row = byItem.get(id);
    const godown = where === 'godown';
    return stockText(t, {tracked: item.trackStock, unit: row?.unit ?? item.unit,
      physical: godown ? row?.godown : row && (row.vans[where] ?? '0'),
      saleable: godown ? row?.saleableGodown : row?.saleableVans && (row.saleableVans[where] ?? '0')},
    !online || levels.isError || levels.isPaused);
  };
  const addLine = (p: Product) =>
    setLines(ls => [...ls, {itemId: p.id, name: p.name, salePrice: p.salePrice, quantity: '',
      unit: p.unit, trackStock: p.trackStock, stockQty: p.stockQty, saleableQty: p.saleableQty}]);
  const nameOf = (id: string) => lines.find(l => l.itemId === id)?.name ?? '';
  const priceOf = (id: string) => String(lines.find(l => l.itemId === id)?.salePrice ?? '');
  const setRate = (itemId: string, r: string) =>
    setLines(ls => ls.map(l => (l.itemId === itemId ? {...l, rate: r.replace(/[^\d.]/g, '')} : l)));
  const setQty = (itemId: string, q: string) =>
    setLines(ls => ls.map(l => (l.itemId === itemId ? {...l, quantity: q.replace(/[^\d.]/g, '')} : l)));

  const qc = useQueryClient();
  // No signal: the bill (or order) waits on this phone in the offline queue. The
  // server prices a bill, applies schemes and numbers it when it syncs; an order
  // keeps the time it was booked, so it counts on that day.
  const orderInput = {clientId, customerId: customer.id, beatId, lines: input.lines};
  const queue = (weakSignal = false) => {
    if (draftId) { // a WhatsApp draft's order is made on the server, linked to the message: not queued
      Alert.alert(t('form.couldNotSave'), t('drafts.needsSignal'));
      return;
    }
    const extra = {lineNames: Object.fromEntries(lines.map(l => [l.itemId, l.name])),
      ...(weakSignal ? {weakSignal} : {})};
    if (book) {
      queueStock({op: 'order', input: {...orderInput, orderedAt: new Date().toISOString()}, itemName: customer.fullName, ...extra});
      Alert.alert(t('bill.queuedTitle'), t('order.queuedMsg', {name: customer.fullName}));
    } else {
      queueStock({op: 'bill', input: {...input, clientId}, itemName: customer.fullName, ...extra});
      qc.invalidateQueries({queryKey: [LEDGER_KEY]});
      Alert.alert(t('bill.queuedTitle'), t('bill.queuedMsg', {name: customer.fullName}));
    }
    navigation.goBack();
  };
  const offline = preview.error instanceof NetworkError;
  // M2: the lines the server found short, for the bill as it was sent (gone once it changes).
  const [short, setShort] = useState<{key: string; lines: ShortLine[]} | null>(null);
  const shortKey = JSON.stringify([input.location, input.vanUserId, input.lines]);
  const shortNow = short?.key === shortKey ? short.lines : null;
  // One tap bills what's there: only if every short item is a line here and something is left to bill.
  const canBillAvailable = !!shortNow && shortNow.every(s => lines.some(l => l.itemId === s.itemId))
    && lines.some(l => Number(shortNow.find(s => s.itemId === l.itemId)?.available ?? 1) > 0);
  // M1: limit, owed, this bill, what's left — from the server's preview, before saving (bills only).
  const credit = book ? null : preview.data?.credit ?? null;
  const over = !!credit && Number(credit.overBy) > 0;

  const convertDraft = useMutation({
    mutationFn: (i: typeof orderInput) => orderDraftsRemote.convert(draftId!, i),
    onSuccess: () => {
      qc.invalidateQueries({queryKey: [ORDERS_KEY]});
      qc.invalidateQueries({queryKey: ['order-drafts']});
    },
  });
  const onBooked = (order: Order) => {
    const short = order.lines.filter(l => Number(l.short) > 0)
      .map(l => `${l.name} ${formatQty(l.short, l.unit ?? undefined)}`);
    Alert.alert(
      t('order.bookedTitle'),
      [t('order.bookedMsg', {name: customer.fullName}), short.length ? t('order.bookedShort', {items: short.join(', ')}) : '']
        .filter(Boolean).join('\n\n'),
    );
    navigation.goBack();
  };
  const onBookFailed = (e: Error) => (e instanceof NetworkError ? queue() : Alert.alert(t('form.couldNotSave'), e.message));
  const saveOrder = () => (draftId
    ? convertDraft.mutate(orderInput, {onSuccess: r => onBooked(r.order), onError: onBookFailed})
    : bookOrder.mutate(orderInput, {onSuccess: onBooked, onError: onBookFailed}));

  const save = async () => {
    if (offline) return queue();
    try {
      await connectivity.beforeSave(); // weak signal: queue now, don't wait for a timeout (IM2)
    } catch (e) {
      return queue(e instanceof WeakSignalError);
    }
    if (book) return saveOrder();
    // M1: over the credit limit — the owner confirms first (the server refuses without it; staff can't).
    if (over && seesAll) return confirmOver(t('bill.overLimitOwner', {amount: formatMoney(credit!.overBy)}));
    sendBill();
  };
  type Extra = Pick<BillInput, 'acknowledgeOverLimit' | 'billAvailable'>;
  const confirmOver = (message: string, extra: Extra = {}): void =>
    Alert.alert(t('bill.overLimitTitle'), message, [{text: t('common.cancel'), style: 'cancel'},
      {text: t('bill.saveAnyway'), style: 'destructive', onPress: () => sendBill({...extra, acknowledgeOverLimit: true})}]);
  const sendBill = (extra: Extra = {}): void =>
    createBill.mutate(
      {...input, ...extra},
      {
        onSuccess: bill => {
          const rest = extra.billAvailable && shortNow
            ? t('bill.restBooked', {items: shortNow.map(s => `${s.name} ${formatQty(s.short, s.unit ?? undefined)}`).join(', ')})
            : '';
          if (rest) qc.invalidateQueries({queryKey: [ORDERS_KEY]});
          Alert.alert(
            t('bill.savedTitle', {number: bill.billNumber}),
            [t('bill.savedMsg', {total: formatMoney(bill.total), name: customer.fullName}), rest].filter(Boolean).join('\n\n'),
          );
          navigation.goBack();
        },
        onError: e => {
          const s = shortLines(e);
          return e instanceof NetworkError ? queue()
            : s ? setShort({key: shortKey, lines: s}) // M2: which items, and by how much
            : isOverLimit(e) && seesAll ? confirmOver(e.message, extra) // the preview was a moment old
            : Alert.alert(t('form.couldNotSave'), e.message);
        },
      },
    );

  const p: BillPreview | undefined = preview.data;
  const ready = input.lines.length > 0 && input.lines.length === lines.length;
  return (
    <Screen scroll={false}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}>
        <Text variant="title">{t(book ? 'order.bookTitle' : 'bill.title')}</Text>
        <Text variant="subtitle" className="mt-1">{customer.fullName}</Text>
        {!book ? <Text testID="item-bill-scope" className="mt-2 text-sm font-semibold text-amber-900">
          {t('home.newBillSub')}
        </Text> : null}

        {book ? null : (<>
        <View className="mt-4 flex-row flex-wrap" style={{gap: 8}}>
          {seesAll ? (
            <FilterChip label={`🏬 ${t('stock.godown')}`} selected={where === 'godown'} onPress={() => setWhere('godown')} />
          ) : (
            <FilterChip label={t('stock.myVan')} selected onPress={() => undefined} />
          )}
          {vans.map(v => (
            <FilterChip key={v.userId} label={vanLabel(t, v)} selected={where === v.userId}
              onPress={() => setWhere(v.userId)} />
          ))}
        </View>
        <View className="mt-3">
          <DateField value={date} onChange={setDate} />
        </View>
        </>)}

        <View className="mt-5" style={{gap: 10}}>
          {lines.map(l => {
            const pl: PreviewLine | undefined = p?.lines.find((x: PreviewLine) => x.itemId === l.itemId);
            return (
              <View key={l.itemId} testID={`bill-line-${l.itemId}`} className="rounded-2xl border border-border bg-white p-3">
                <View className="flex-row items-center" style={{gap: 10}}>
                  <Text className="flex-1 text-sm font-semibold text-slate-900">{nameOf(l.itemId)}</Text>
                  <View style={{width: 90}}>
                    <TextField value={l.quantity} onChangeText={q => setQty(l.itemId, q)} keyboardType="decimal-pad"
                      placeholder={t('stock.quantity')} accessibilityLabel={t('bill.qtyFor', {name: nameOf(l.itemId)})} />
                  </View>
                  {canEditRate ? (
                    <View style={{width: 90}}>
                      <TextField testID={`bill-rate-${l.itemId}`} value={l.rate ?? priceOf(l.itemId)}
                        onChangeText={r => setRate(l.itemId, r)} keyboardType="decimal-pad" placeholder={t('bill.rate')}
                        accessibilityLabel={t('bill.rateFor', {name: nameOf(l.itemId)})} />
                    </View>
                  ) : null}
                  <Pressable accessibilityLabel={t('bill.removeLine')} onPress={() => setLines(ls => ls.filter(x => x.itemId !== l.itemId))}>
                    <Text className="text-lg text-slate-400">✕</Text>
                  </Pressable>
                </View>
                <Text variant="caption" testID={`availability-${l.itemId}`}>{availability(l.itemId, l)}</Text>
                {pl ? (
                  <Text variant="caption" className="mt-1">
                    {formatQty(pl.quantity, pl.unit)} × {formatMoney(pl.rate)} = {formatMoney(pl.amount)}
                  </Text>
                ) : null}
                {pl?.rateChanged ? (
                  <Text testID={`rate-changed-${l.itemId}`} className="text-xs font-semibold text-amber-700">{t('bill.rateChanged')}</Text>
                ) : null}
                {pl?.scheme ? (
                  <View testID={`scheme-line-${l.itemId}`} className="mt-2 rounded-xl bg-green-50 px-3 py-2">
                    <Text className="text-sm font-semibold text-green-800">🎁 {pl.scheme.name}</Text>
                    <Text className="text-xs text-green-800">
                      {Number(pl.scheme.freeQty) > 0
                        ? t('bill.freeGoods', {qty: formatQty(pl.scheme.freeQty), item: pl.scheme.freeItemName ?? ''})
                        : t('bill.discount', {amount: formatMoney(pl.scheme.discount)})}
                      {' · '}
                      {t('bill.schemeValue', {amount: formatMoney(pl.scheme.value)})}
                    </Text>
                    {pl.scheme.group ? (
                      <Text testID={`scheme-group-${l.itemId}`} className="text-xs text-green-800">{pl.scheme.group}</Text>
                    ) : null}
                  </View>
                ) : null}
                {pl?.notApplied.map((x: PreviewLine['notApplied'][number]) => (
                  <Text key={x.schemeId} variant="caption" className="mt-1">⏸ {x.name}: {x.reason}</Text>
                ))}
              </View>
            );
          })}
        </View>

        {seesAll || book ? (
          <View className="mt-3">
            <ItemPicker testID="bill-item-picker" label={t('bill.addItem')} placeholder={t('bill.addItemPlaceholder')}
              availability={item => availability(item.id, item)}
              excludeIds={lines.map(l => l.itemId)} onPick={addLine} source={book ? 'orders' : 'catalogue'} />
          </View>
        ) : unused.length > 0 ? (
          <View className="mt-3">
            <Select
              label={t('bill.addItem')}
              placeholder={t('bill.addItemPlaceholder')}
              options={unused.map(option)}
              labelOf={key => {
                const product = byName.get(key);
                return product ? product.name + ' · ' + availability(product.id, product) : key;
              }}
              value={null}
              onSelect={name => {
                const p = byName.get(name);
                if (p) addLine(p);
              }}
            />
          </View>
        ) : myVan.isError || myVan.isPaused ? (
          <Button title={t('home.unavailable') + ' · ' + t('common.retry')} variant="ghost" onPress={() => void myVan.refetch()} />
        ) : myVan.isLoading ? <Text variant="caption">{t('common.loading')}</Text> : vanItems.length === 0 ? (
          <Text variant="caption" className="mt-3">{t('stock.vanEmptyMsg')}</Text>
        ) : null}

        {offline ? (
          <Text testID="bill-offline" className="mt-4 text-sm text-amber-700">
            {t(book ? 'order.offlineHint' : 'bill.offlineHint')}
          </Text>
        ) : preview.isError ? (
          <Text className="mt-4 text-sm text-danger">{(preview.error as Error).message}</Text>
        ) : p ? (
          <View testID="bill-totals" className="mt-5 rounded-2xl bg-slate-900 p-4" style={{gap: 6}}>
            <Total label={t('bill.subtotal')} value={formatMoney(p.subtotal)} />
            <Total label={t('bill.schemeDiscount')} value={`−${formatMoney(p.discount)}`} />
            {p.billScheme ? (
              <Text testID="bill-scheme" className="text-xs text-green-300">
                🎁 {t('bill.billScheme', {name: p.billScheme.name, amount: formatMoney(p.billScheme.discount)})}
              </Text>
            ) : null}
            {(p.billNotApplied ?? []).map(x => (
              <Text key={x.schemeId} className="text-xs text-slate-300">⏸ {x.name}: {x.reason}</Text>
            ))}
            <Total label={t('bill.total')} value={formatMoney(p.total)} bold />
          </View>
        ) : null}

        {credit && !offline ? (
          <View testID="bill-credit" className={`mt-3 rounded-2xl p-4 ${over ? 'bg-red-50' : 'bg-slate-50'}`} style={{gap: 4}}>
            {([['bill.creditLimit', credit.limit], ['bill.creditOwed', credit.outstanding], ['bill.creditThisBill', credit.bill],
              ['bill.creditRemaining', credit.remaining]] as const).map(([key, value]) => (
              <View key={key} className="flex-row justify-between">
                <Text className="text-sm text-slate-700">{t(key)}</Text>
                <Text className={`text-sm font-semibold ${key === 'bill.creditRemaining' && over ? 'text-danger' : 'text-slate-900'}`}>
                  {formatMoney(value)}
                </Text>
              </View>
            ))}
            {over ? (
              <Text testID="bill-over-limit" className="mt-1 text-sm font-semibold text-danger">
                {t(seesAll ? 'bill.overLimitOwner' : 'bill.overLimitStaff', {amount: formatMoney(credit.overBy)})}
              </Text>
            ) : null}
          </View>
        ) : null}

        {shortNow ? (
          <View testID="bill-short" className="mt-3 rounded-2xl bg-amber-50 p-4" style={{gap: 4}}>
            <Text className="text-sm font-semibold text-amber-900">{t('bill.shortTitle')}</Text>
            {shortNow.map(s => (
              <Text key={s.itemId} testID={`bill-short-${s.itemId}`} className="text-sm text-amber-900">
                {t('bill.shortLine', {name: s.name, ordered: formatQty(s.ordered, s.unit ?? undefined),
                  available: formatQty(s.available, s.unit ?? undefined), short: formatQty(s.short, s.unit ?? undefined)})}
              </Text>
            ))}
            {canBillAvailable ? (
              <>
                <Button testID="bill-available" title={t('bill.billAvailable')} className="mt-2"
                  loading={createBill.isPending} onPress={() => sendBill({billAvailable: true})} />
                <Text variant="caption">{t('bill.billAvailableHint')}</Text>
              </>
            ) : (
              <Text variant="caption">{t('bill.shortFix')}</Text>
            )}
          </View>
        ) : null}

        <Text variant="caption" className="mt-4">{t(book ? 'order.hint' : 'bill.hint')}</Text>
        <Button testID="bill-save" title={t(book ? 'order.book' : 'bill.save')} className="mt-3"
          disabled={!ready || (!p && !offline) || preview.isFetching || (over && !seesAll)}
          loading={createBill.isPending || bookOrder.isPending || convertDraft.isPending} onPress={save} />
      </ScrollView>
    </Screen>
  );
}

function Total({label, value, bold}: {label: string; value: string; bold?: boolean}) {
  return (
    <View className="flex-row justify-between">
      <Text className={`text-sm ${bold ? 'font-bold' : ''} text-white`}>{label}</Text>
      <Text className={`text-sm ${bold ? 'font-bold' : 'font-semibold'} text-white`}>{value}</Text>
    </View>
  );
}
