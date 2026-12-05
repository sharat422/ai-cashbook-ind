import React from 'react';
import {View} from 'react-native';

import {heroAmountSize, Text} from '@components/ui';
import {useT} from '@/i18n';
import {formatINR} from '@utils/currency';

export interface HeroBalanceCardProps {
  balance: number;
  caption?: string;
  /** Card title; defaults to the translated "Cash balance". */
  label?: string;
}

/**
 * Prominent full-width cash-balance card. Negative balances render in a warm
 * tint to draw attention. Memoized to avoid re-rendering on unrelated updates.
 */
function HeroBalanceCardBase({
  balance,
  caption,
  label,
}: HeroBalanceCardProps): React.JSX.Element {
  const t = useT();
  const negative = balance < 0;
  const amount = `${negative ? '−' : ''}${formatINR(Math.abs(balance))}`;
  return (
    <View className="rounded-3xl bg-slate-900 px-5 py-6">
      <Text className="text-xs font-medium uppercase tracking-wide text-slate-400">
        {label ?? t('dashboard.cashBalance')}
      </Text>
      <Text
        className={`mt-2 ${heroAmountSize(amount)} font-bold ${
          negative ? 'text-red-300' : 'text-white'
        }`}
        numberOfLines={1}>
        {amount}
      </Text>
      {caption ? (
        <Text className="mt-2 text-xs text-slate-400">{caption}</Text>
      ) : null}
    </View>
  );
}

export const HeroBalanceCard = React.memo(HeroBalanceCardBase);
