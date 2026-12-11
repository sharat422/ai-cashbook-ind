import React from 'react';
import {View} from 'react-native';

import {Text} from '@components/ui';
import {formatINR} from '@utils/currency';

export type CardAccent = 'income' | 'neutral' | 'balance';

export interface SummaryCardProps {
  label: string;
  /** null: no real figure to show (offline, or not loaded) — shown as "—", never a made-up 0. */
  amount: number | null;
  accent?: CardAccent;
}

const AMOUNT_COLOR: Record<CardAccent, string> = {
  income: 'text-success',
  neutral: 'text-slate-900',
  balance: 'text-slate-900',
};

/**
 * One dashboard figure: a white card with the label in small capitals and the
 * INR amount under it. A negative cash figure shows in red with a minus sign.
 * Takes half the row (the figures are a 2 × 2 grid). Memoized for low-end devices.
 */
function SummaryCardBase({label, amount, accent = 'neutral'}: SummaryCardProps): React.JSX.Element {
  const negative = accent === 'balance' && amount !== null && amount < 0;
  return (
    <View className="flex-1 rounded-2xl border border-border bg-white px-4 py-3.5">
      <Text className="text-[11px] font-semibold uppercase tracking-wide text-slate-500" numberOfLines={2}>
        {label} (₹)
      </Text>
      <Text
        className={`mt-1.5 text-lg font-bold ${negative ? 'text-danger' : AMOUNT_COLOR[accent]}`}
        numberOfLines={1}
        adjustsFontSizeToFit>
        {amount === null ? '—' : `${negative ? '−' : ''}${formatINR(Math.abs(amount))}`}
      </Text>
    </View>
  );
}

export const SummaryCard = React.memo(SummaryCardBase);
