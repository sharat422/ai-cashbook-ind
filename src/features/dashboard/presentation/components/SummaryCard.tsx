import React from 'react';
import {View} from 'react-native';

import {Text} from '@components/ui';
import {formatINR} from '@utils/currency';

export type CardAccent = 'income' | 'expense' | 'neutral' | 'balance';

export interface SummaryCardProps {
  label: string;
  amount: number;
  accent?: CardAccent;
}

/** Every card in the dashboard's figures row is this wide, so the next one peeks in. */
export const SUMMARY_CARD_WIDTH = 168;

const AMOUNT_COLOR: Record<CardAccent, string> = {
  income: 'text-success',
  expense: 'text-danger',
  neutral: 'text-slate-900',
  balance: 'text-slate-900',
};

/**
 * One dashboard figure: a white card with the label in small capitals and the
 * INR amount under it. A negative Cash Balance shows in red with a minus sign.
 * Memoized — only the cards whose props change re-render (low-end devices).
 */
function SummaryCardBase({label, amount, accent = 'neutral'}: SummaryCardProps): React.JSX.Element {
  const balance = accent === 'balance';
  const sign = (accent === 'expense' && amount > 0) || (balance && amount < 0) ? '−' : '';
  return (
    <View className="rounded-2xl border border-border bg-white px-4 py-3.5" style={{width: SUMMARY_CARD_WIDTH}}>
      <Text className="text-[11px] font-semibold uppercase tracking-wide text-slate-500" numberOfLines={1}>
        {label} (₹)
      </Text>
      <Text
        className={`mt-1.5 text-lg font-bold ${balance && amount < 0 ? 'text-danger' : AMOUNT_COLOR[accent]}`}
        numberOfLines={1}
        adjustsFontSizeToFit>
        {sign}
        {formatINR(balance ? Math.abs(amount) : amount)}
      </Text>
    </View>
  );
}

export const SummaryCard = React.memo(SummaryCardBase);
