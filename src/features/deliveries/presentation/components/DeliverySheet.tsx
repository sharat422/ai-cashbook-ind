import {useQuery} from '@tanstack/react-query';
import React, {useEffect, useState} from 'react';
import {Alert, ScrollView, View} from 'react-native';
import {launchCamera} from 'react-native-image-picker';

import {FilterChip} from '@components/filters';
import {FormField, TextField} from '@components/form';
import {BottomSheet, Button, Select, Text} from '@components/ui';
import {DELIVERY_REASONS, type DeliveryReason, type Proof} from '@features/deliveries/data/deliveries.remote';
import {makeDeliveryClientId, useDeliveryMutations} from '@features/deliveries/presentation/hooks';
import {formatMoney} from '@features/reconciliation/domain/money';
import {schemesRemote, type Bill} from '@features/schemes/data/schemes.remote';
import {formatQty, isQty} from '@features/stock/domain/qty';
import {useT, type TKey} from '@/i18n';
import {SignaturePad} from './SignaturePad';

export interface DeliveryTarget {
  customerName: string;
  /** A bill out for delivery: confirm what was taken. */
  billId?: string;
  billNumber?: string;
  /** An order not billed yet: only a refusal or a missed shop. */
  orderId?: string;
}

type Outcome = 'delivered' | 'refused' | 'not_attempted';

/**
 * At the door (W2): what the retailer took (default: all of the bill), who took it,
 * and one optional proof — a signature on the phone or a photo of the signed
 * invoice. Less than billed needs a reason; the rest goes back by a return bill.
 */
export function DeliverySheet({target, onClose}: {target: DeliveryTarget | null; onClose: () => void}): React.JSX.Element {
  const t = useT();
  const {record} = useDeliveryMutations();
  const billed = !!target?.billId;
  const bill = useQuery<Bill>({queryKey: ['bill', target?.billId], queryFn: () => schemesRemote.getBill(target!.billId!), enabled: billed});
  const billLines: Bill['lines'] = bill.data?.lines ?? [];
  const lines = billLines
    .map(l => ({...l, open: String(Number(l.quantity) - Number(l.returnedQty ?? 0))}))
    .filter(l => Number(l.open) > 0);

  const [outcome, setOutcome] = useState<Outcome>('delivered');
  const [qty, setQty] = useState<Record<string, string>>({});
  const [receiver, setReceiver] = useState('');
  const [reason, setReason] = useState<DeliveryReason | null>(null);
  const [note, setNote] = useState('');
  const [proofMode, setProofMode] = useState<'signature' | 'photo' | null>(null);
  const [proof, setProof] = useState<Proof | null>(null);
  const [clientId, setClientId] = useState('');

  useEffect(() => { // a fresh sheet for each target
    if (!target) return;
    setOutcome(target.billId ? 'delivered' : 'refused');
    setQty({});
    setReceiver('');
    setReason(null);
    setNote('');
    setProofMode(null);
    setProof(null);
    setClientId(makeDeliveryClientId());
  }, [target]);

  const taken = (itemId: string, open: string) => qty[itemId] ?? String(Number(open));
  const short = outcome === 'delivered' && lines.some(l => Number(taken(l.itemId, l.open)) < Number(l.open));
  const needsReason = outcome !== 'delivered' || short;
  const valid = (outcome !== 'delivered' || (receiver.trim() !== '' && lines.length > 0
      && lines.every(l => isQty(taken(l.itemId, l.open), true) && Number(taken(l.itemId, l.open)) <= Number(l.open))))
    && (!needsReason || reason !== null);

  const takePhoto = () =>
    launchCamera({mediaType: 'photo', quality: 0.5, maxWidth: 1280, maxHeight: 1280, includeBase64: true, saveToPhotos: false},
      res => {
        const a = res.assets?.[0];
        if (a?.base64) setProof({kind: 'photo', contentType: a.type ?? 'image/jpeg', data: a.base64});
      });

  const save = () => {
    if (!target) return;
    record.mutate(
      {clientId, billId: target.billId, orderId: target.billId ? undefined : target.orderId, outcome,
        ...(needsReason && reason ? {reason} : {}), ...(note.trim() ? {note: note.trim()} : {}),
        ...(outcome === 'delivered' ? {receiverName: receiver.trim(),
          lines: lines.map(l => ({itemId: l.itemId, quantity: taken(l.itemId, l.open)}))} : {}),
        ...(proof ? {proof} : {})},
      {
        onSuccess: d => {
          onClose();
          Alert.alert(t('pod.savedTitle'), d.reversal
            ? t('pod.returnMade', {number: d.reversal.billNumber, amount: formatMoney(d.reversal.total.replace('-', '')),
              name: d.customerName})
            : t(`pod.outcome.${d.outcome}` as TKey));
        },
        onError: e => Alert.alert(t('form.couldNotSave'), e.message),
      },
    );
  };

  return (
    <BottomSheet visible={target !== null} onClose={onClose} title={target ? t('pod.title', {name: target.customerName}) : ''}>
      <ScrollView className="px-5 pb-8" keyboardShouldPersistTaps="handled">
        {target?.billNumber ? <Text variant="caption">{target.billNumber}</Text> : null}
        <View className="mt-2 flex-row flex-wrap" style={{gap: 8}}>
          {(billed ? (['delivered', 'refused', 'not_attempted'] as const) : (['refused', 'not_attempted'] as const)).map(o => (
            <FilterChip key={o} testID={`pod-outcome-${o}`} label={t(`pod.outcome.${o}`)} selected={outcome === o}
              onPress={() => setOutcome(o)} />
          ))}
        </View>
        {!billed ? <Text variant="caption" className="mt-2">{t('pod.notBilled')}</Text> : null}

        {outcome === 'delivered' ? (
          <View className="mt-4" style={{gap: 10}}>
            {lines.map(l => (
              <View key={l.itemId} className="flex-row items-center" style={{gap: 10}}>
                <View className="flex-1">
                  <Text className="text-sm font-semibold text-slate-900">{l.name}</Text>
                  <Text variant="caption">{t('pod.billedQty', {qty: formatQty(l.open, l.unit)})}</Text>
                </View>
                <View style={{width: 100}}>
                  <TextField testID={`pod-qty-${l.itemId}`} value={taken(l.itemId, l.open)} keyboardType="decimal-pad"
                    onChangeText={v => setQty(q => ({...q, [l.itemId]: v.replace(/[^\d.]/g, '')}))}
                    accessibilityLabel={t('bill.qtyFor', {name: l.name})} />
                </View>
              </View>
            ))}
            {short ? <Text testID="pod-short" className="text-sm text-amber-700">{t('pod.shortHint')}</Text> : null}
            <FormField label={t('pod.receiver')} required>
              <TextField testID="pod-receiver" value={receiver} onChangeText={setReceiver} maxLength={100}
                accessibilityLabel={t('pod.receiver')} />
            </FormField>
          </View>
        ) : null}

        {needsReason ? (
          <View className="mt-4">
            <Select label={t('pod.reason')} value={reason} options={DELIVERY_REASONS}
              labelOf={r => t(`pod.reason.${r}` as TKey)} onSelect={setReason} />
          </View>
        ) : null}
        <View className="mt-3">
          <FormField label={t('pod.note')}>
            <TextField testID="pod-note" value={note} onChangeText={setNote} maxLength={280} accessibilityLabel={t('pod.note')} />
          </FormField>
        </View>

        {outcome === 'delivered' ? (
          <View className="mt-4">
            <Text variant="label" className="mb-2">{t('pod.proof')}</Text>
            <View className="flex-row flex-wrap" style={{gap: 8}}>
              <FilterChip testID="pod-proof-signature" label={t('pod.sign')} selected={proofMode === 'signature'}
                onPress={() => { setProofMode('signature'); setProof(null); }} />
              <FilterChip testID="pod-proof-photo" label={t('pod.photo')} selected={proofMode === 'photo'}
                onPress={() => { setProofMode('photo'); setProof(null); takePhoto(); }} />
            </View>
            {proofMode === 'signature' ? (
              <View className="mt-3">
                <SignaturePad onChange={s => setProof(s ? {kind: 'signature', ...s} : null)} />
              </View>
            ) : proofMode === 'photo' && proof ? (
              <Text testID="pod-photo-attached" className="mt-2 text-sm text-green-700">✓ {t('pod.photoTaken')}</Text>
            ) : null}
          </View>
        ) : null}

        <Button testID="pod-save" title={t('pod.save')} className="mt-5" disabled={!valid || (billed && bill.isLoading)}
          loading={record.isPending} onPress={save} />
      </ScrollView>
    </BottomSheet>
  );
}
