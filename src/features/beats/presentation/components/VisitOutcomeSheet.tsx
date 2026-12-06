import React, {useEffect, useState} from 'react';
import {View} from 'react-native';

import {FilterChip} from '@components/filters';
import {AmountInput, DateField, FormField, TextField} from '@components/form';
import {BottomSheet, Button, Text} from '@components/ui';
import type {VisitOutcome} from '@features/beats/data/beats.remote';
import {useT, type TKey} from '@/i18n';
import {toISODate} from '@utils/date';

export const OUTCOMES: VisitOutcome[] = ['visited_ordered', 'visited_no_order', 'not_visited'];

/** Preset reasons per outcome, saved as stable codes so reports read the same
 *  in every language; "other" saves the typed text instead. */
const REASONS: Record<VisitOutcome, string[]> = {
  visited_ordered: [],
  visited_no_order: ['stock_enough', 'price_issue', 'owner_away', 'order_later', 'refused', 'other'],
  not_visited: ['shop_closed', 'no_time', 'owner_away', 'refused', 'other'],
};

export interface VisitOutcomeResult {
  outcome: VisitOutcome;
  reason?: string;
  promiseDate?: string;
  promiseAmount?: number;
}

export interface VisitOutcomeSheetProps {
  visible: boolean;
  retailerName: string;
  /** What the retailer owes: a promise to pay is asked for only when they owe
   *  money, and its amount starts as all of it. */
  dues: number;
  saving?: boolean;
  onClose: () => void;
  onSave: (result: VisitOutcomeResult) => void;
  /** W7: set only when the business records visit location — is the shop's own location saved? */
  shopLocation?: 'none' | 'saved';
  /** The owner may replace a saved shop location; staff set it once. */
  canChangeShop?: boolean;
  savingShop?: boolean;
  onSaveShopLocation?: () => void;
}

/** A preset reason code → its label; free text (an "other" reason) as is. */
export function reasonLabel(t: ReturnType<typeof useT>, reason: string): string {
  const all = new Set(Object.values(REASONS).flat());
  return all.has(reason) ? t(`beats.reason.${reason}` as TKey) : reason;
}

export function VisitOutcomeSheet({
  visible,
  retailerName,
  dues,
  saving,
  onClose,
  onSave,
  shopLocation,
  canChangeShop,
  savingShop,
  onSaveShopLocation,
}: VisitOutcomeSheetProps): React.JSX.Element {
  const t = useT();
  const [outcome, setOutcome] = useState<VisitOutcome | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [otherText, setOtherText] = useState('');
  const [promiseDate, setPromiseDate] = useState('');
  const [promiseAmount, setPromiseAmount] = useState(NaN);

  useEffect(() => {
    if (visible) {
      setOutcome(null);
      setReason(null);
      setOtherText('');
      setPromiseDate('');
      setPromiseAmount(dues > 0 ? dues : NaN);
    }
  }, [visible, dues]);

  const reasonText = reason === 'other' ? otherText.trim() : reason;
  const needsReason = outcome !== null && REASONS[outcome].length > 0;
  const canSave = outcome !== null && (!needsReason || !!reasonText);
  const inAYear = new Date(Date.now() + 365 * 86_400_000);

  return (
    <BottomSheet visible={visible} onClose={onClose} title={retailerName}>
      <View className="px-5 pb-5 pt-1" style={{gap: 16}}>
        <FormField label={t('beats.outcome')} required>
          <View className="flex-row flex-wrap" style={{gap: 8}}>
            {OUTCOMES.map(o => (
              <FilterChip
                key={o}
                label={t(`beats.outcome.${o}` as TKey)}
                selected={outcome === o}
                onPress={() => {
                  setOutcome(o);
                  setReason(null);
                }}
              />
            ))}
          </View>
        </FormField>

        {needsReason ? (
          <FormField label={t('beats.reasonLabel')} required>
            <View className="flex-row flex-wrap" style={{gap: 8}}>
              {REASONS[outcome].map(r => (
                <FilterChip
                  key={r}
                  label={t(`beats.reason.${r}` as TKey)}
                  selected={reason === r}
                  onPress={() => setReason(r)}
                />
              ))}
            </View>
            {reason === 'other' ? (
              <TextField
                className="mt-2"
                value={otherText}
                onChangeText={setOtherText}
                maxLength={280}
                placeholder={t('beats.reasonPlaceholder')}
              />
            ) : null}
          </FormField>
        ) : null}

        {dues > 0 && outcome !== 'not_visited' ? (
          <FormField label={t('beats.promiseDate')} hint={t('beats.promiseHint')}>
            {promiseDate ? (
              <View style={{gap: 8}}>
                <DateField value={promiseDate} onChange={setPromiseDate} maximumDate={inAYear} />
                <Text variant="caption">{t('beats.promiseAmount')}</Text>
                <AmountInput value={promiseAmount} onChange={setPromiseAmount} />
                <FilterChip label={t('beats.noPromise')} removable onPress={() => setPromiseDate('')} />
              </View>
            ) : (
              <FilterChip
                label={t('beats.addPromise')}
                onPress={() => setPromiseDate(toISODate(new Date(Date.now() + 86_400_000)))}
              />
            )}
          </FormField>
        ) : null}

        {shopLocation ? (
          <View testID="shop-location" className="rounded-xl bg-slate-50 p-3" style={{gap: 8}}>
            <Text variant="caption">
              {shopLocation === 'saved' ? `📍 ${t('visitLoc.shopSaved')}` : t('visitLoc.shopNone')}
            </Text>
            {shopLocation === 'none' || canChangeShop ? (
              <Button testID="save-shop-location" variant="secondary" loading={savingShop} onPress={onSaveShopLocation}
                title={t(shopLocation === 'saved' ? 'visitLoc.changeShop' : 'visitLoc.saveShop')} />
            ) : null}
            <Text variant="caption">{t('visitLoc.notedOnSave')}</Text>
          </View>
        ) : null}

        {!canSave && outcome !== null ? (
          <Text variant="caption">{t('beats.pickReason')}</Text>
        ) : null}
        <Button
          title={t('beats.saveVisit')}
          loading={saving}
          disabled={!canSave}
          onPress={() =>
            outcome &&
            onSave({
              outcome,
              reason: reasonText || undefined,
              promiseDate: promiseDate || undefined,
              // An amount goes with a date; left empty, it's a promise with no amount.
              promiseAmount: promiseDate && promiseAmount > 0 ? promiseAmount : undefined,
            })
          }
        />
      </View>
    </BottomSheet>
  );
}
