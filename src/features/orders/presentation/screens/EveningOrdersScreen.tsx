import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import React, {useState} from 'react';
import {Alert, Pressable, RefreshControl, ScrollView, View} from 'react-native';

import {FilterChip} from '@components/filters';
import {FormField, TextField} from '@components/form';
import {Button, EmptyState, ErrorState, Screen, Skeleton, Text} from '@components/ui';
import {useCustomers} from '@features/customers/presentation/hooks/useCustomers';
import {IGNORE_REASONS, orderDraftsRemote, type IgnoreReason, type OrderDraft} from '@features/orders/data/orderDrafts.remote';
import {makeBillClientId} from '@features/schemes/presentation/hooks';
import {useT, type TKey} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {formatTimestamp} from '@utils/date';

export const DRAFTS_KEY = 'order-drafts';
const STATUS_STYLE = {new: 'bg-blue-50 text-blue-800', converted: 'bg-green-50 text-green-800',
  ignored: 'bg-slate-100 text-slate-700'} as const;

/**
 * Evening orders (W6): retailers' WhatsApp orders pasted in as they came, then
 * triaged by a person — match the retailer (by phone where possible), build the
 * order lines (a W1 order, booked, keeping the message), or ignore it with a
 * reason. Nothing becomes an order on its own.
 */
export function EveningOrdersScreen({navigation}: AppScreenProps<'EveningOrders'>): React.JSX.Element {
  const t = useT();
  const qc = useQueryClient();
  const [which, setWhich] = useState<'new' | 'all'>('new');
  const drafts = useQuery<OrderDraft[]>({queryKey: [DRAFTS_KEY, which], queryFn: () => orderDraftsRemote.list(which)});
  const refresh = () => qc.invalidateQueries({queryKey: [DRAFTS_KEY]});
  const failed = (e: Error) => Alert.alert(t('form.couldNotSave'), e.message);

  const [message, setMessage] = useState('');
  const [phone, setPhone] = useState('');
  const [clientId, setClientId] = useState(makeBillClientId);
  const add = useMutation({mutationFn: orderDraftsRemote.add, onSuccess: refresh});
  const match = useMutation({mutationFn: ({id, customerId}: {id: string; customerId: string}) =>
    orderDraftsRemote.match(id, customerId), onSuccess: refresh});
  const ignore = useMutation({mutationFn: ({id, reason, note}: {id: string; reason: IgnoreReason; note?: string}) =>
    orderDraftsRemote.ignore(id, reason, note), onSuccess: refresh});

  const [matching, setMatching] = useState<string | null>(null); // draft id
  const [search, setSearch] = useState('');
  const customers = useCustomers(search.trim());
  const [ignoring, setIgnoring] = useState<{id: string; reason: IgnoreReason | null; note: string} | null>(null);

  const save = () =>
    add.mutate({clientId, message: message.trim(), ...(phone.trim() ? {phone: phone.trim()} : {})}, {
      onSuccess: d => {
        setMessage('');
        setPhone('');
        setClientId(makeBillClientId());
        if (!d.customerId) Alert.alert(t('drafts.addedTitle'), t('drafts.addedUnknown'));
      },
      onError: failed,
    });

  const rows: OrderDraft[] = drafts.data ?? [];
  return (
    <Screen scroll={false}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}
        refreshControl={<RefreshControl refreshing={drafts.isRefetching} onRefresh={() => drafts.refetch()} />}>
        <Text variant="title">{t('drafts.title')}</Text>
        <Text variant="caption" className="mt-1">{t('drafts.hint')}</Text>

        <View className="mt-4 rounded-2xl border border-border bg-white p-4" style={{gap: 8}}>
          <FormField label={t('drafts.message')} required>
            <TextField testID="draft-message" value={message} onChangeText={setMessage} multiline maxLength={4000}
              placeholder={t('drafts.messagePlaceholder')} accessibilityLabel={t('drafts.message')} style={{minHeight: 80}} />
          </FormField>
          <FormField label={t('drafts.phone')} hint={t('drafts.phoneHint')}>
            <TextField testID="draft-phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={30}
              accessibilityLabel={t('drafts.phone')} />
          </FormField>
          <Button testID="draft-add" title={t('drafts.add')} disabled={!message.trim()} loading={add.isPending} onPress={save} />
        </View>

        <View className="mt-4 flex-row" style={{gap: 8}}>
          <FilterChip label={t('drafts.filterNew')} selected={which === 'new'} onPress={() => setWhich('new')} />
          <FilterChip label={t('drafts.filterAll')} selected={which === 'all'} onPress={() => setWhich('all')} />
        </View>

        {drafts.isLoading ? <Skeleton className="mt-4 h-24 w-full" />
          : drafts.isError ? <ErrorState onRetry={() => drafts.refetch()} retrying={drafts.isFetching} />
          : rows.length === 0 ? <EmptyState icon="💬" title={t('drafts.empty')} /> : null}

        {rows.map(d => (
          <View key={d.id} testID={`draft-${d.id}`} className="mt-3 rounded-2xl border border-border bg-white p-4" style={{gap: 6}}>
            <View className="flex-row items-center justify-between">
              <Text className={`flex-1 text-base font-semibold ${d.customerName ? 'text-slate-900' : 'text-amber-800'}`}>
                {d.customerName ?? t('drafts.unknown')}
              </Text>
              <Text className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[d.status]}`}>
                {t(`drafts.status.${d.status}` as TKey)}
              </Text>
            </View>
            <Text variant="caption">
              {t('drafts.received', {time: formatTimestamp(d.receivedAt)})}{d.phone ? ` · ${d.phone}` : ''}
            </Text>
            <Text className="rounded-xl bg-green-50 p-3 text-sm text-slate-800">{d.message}</Text>
            {d.status === 'converted' ? (
              <Text className="text-sm font-semibold text-green-700">✓ {t('drafts.becameOrder')}</Text>
            ) : d.status === 'ignored' ? (
              <Text variant="caption">
                {t('drafts.ignoredAs', {reason: t(`drafts.reason.${d.ignoreReason ?? 'unclear'}` as TKey)})}
                {d.note ? ` · ${d.note}` : ''}
              </Text>
            ) : null}

            {d.status === 'new' && matching === d.id ? (
              <View style={{gap: 6}}>
                <TextField testID={`match-search-${d.id}`} value={search} onChangeText={setSearch} autoFocus
                  placeholder={t('drafts.searchRetailer')} accessibilityLabel={t('drafts.searchRetailer')} />
                {customers.items.slice(0, 5).map(c => (
                  <Pressable key={c.id} testID={`match-${d.id}-${c.id}`} accessibilityRole="button"
                    onPress={() => match.mutate({id: d.id, customerId: c.id}, {
                      onSuccess: () => { setMatching(null); setSearch(''); }, onError: failed})}
                    className="rounded-xl border border-border px-3 py-2">
                    <Text className="text-sm text-slate-900">{c.fullName}{c.mobile ? ` · ${c.mobile}` : ''}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            {d.status === 'new' && ignoring?.id === d.id ? (
              <View style={{gap: 6}}>
                <View className="flex-row flex-wrap" style={{gap: 8}}>
                  {IGNORE_REASONS.map(r => (
                    <FilterChip key={r} testID={`ignore-reason-${r}`} label={t(`drafts.reason.${r}` as TKey)}
                      selected={ignoring.reason === r} onPress={() => setIgnoring({...ignoring, reason: r})} />
                  ))}
                </View>
                <TextField value={ignoring.note} onChangeText={v => setIgnoring({...ignoring, note: v})} maxLength={280}
                  placeholder={t('pod.note')} accessibilityLabel={t('pod.note')} />
                <Button testID={`ignore-save-${d.id}`} title={t('drafts.ignore')} variant="secondary"
                  disabled={!ignoring.reason} loading={ignore.isPending}
                  onPress={() => ignoring.reason && ignore.mutate(
                    {id: d.id, reason: ignoring.reason, note: ignoring.note.trim() || undefined},
                    {onSuccess: () => setIgnoring(null), onError: failed})} />
              </View>
            ) : null}

            {d.status === 'new' ? (
              <View className="mt-1 flex-row flex-wrap" style={{gap: 8}}>
                {d.customerId ? (
                  <Pressable testID={`make-order-${d.id}`} accessibilityRole="button"
                    onPress={() => navigation.navigate('Bill', {customer: {id: d.customerId!, fullName: d.customerName ?? ''},
                      book: true, draftId: d.id})}
                    className="grow basis-[30%] items-center rounded-xl bg-blue-50 py-2">
                    <Text className="text-sm font-semibold text-blue-800">{t('drafts.makeOrder')}</Text>
                  </Pressable>
                ) : null}
                <Pressable testID={`match-open-${d.id}`} accessibilityRole="button"
                  onPress={() => { setMatching(matching === d.id ? null : d.id); setSearch(d.phone ?? ''); }}
                  className="grow basis-[30%] items-center rounded-xl bg-amber-50 py-2">
                  <Text className="text-sm font-semibold text-amber-800">
                    {d.customerId ? t('drafts.changeRetailer') : t('drafts.matchIt')}
                  </Text>
                </Pressable>
                <Pressable testID={`ignore-open-${d.id}`} accessibilityRole="button"
                  onPress={() => setIgnoring(ignoring?.id === d.id ? null : {id: d.id, reason: null, note: ''})}
                  className="grow basis-[30%] items-center rounded-xl bg-slate-100 py-2">
                  <Text className="text-sm font-semibold text-slate-800">{t('drafts.ignore')}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}
