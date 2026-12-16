import React from 'react';
import {View} from 'react-native';

import {useT} from '@/i18n';
import {SummaryCard} from './SummaryCard';

export interface HomeFigures {
  /** The cashbook balance: all income − all expense up to today. */
  cashInHand: number;
  /** Khata payments received today. null = no real figure (offline). */
  collectedToday: number | null;
  /** Khata credit given today (bills and credit entries). null = no real figure. */
  creditToday: number | null;
  /** What all customers owe now. null = no real figure. */
  outstanding: number | null;
}

/** The dashboard's four figures, a 2 × 2 grid: every card fully on screen. */
export function SummaryWidgets({figures}: {figures: HomeFigures}): React.JSX.Element {
  const t = useT();
  return (
    <View testID="summary-grid" style={{gap: 10}}>
      <View className="flex-row" style={{gap: 10}}>
        <SummaryCard label={t('home.cashInHand')} amount={figures.cashInHand} accent="balance" />
        <SummaryCard label={t('home.collectedToday')} amount={figures.collectedToday} accent="income" />
      </View>
      <View className="flex-row" style={{gap: 10}}>
        <SummaryCard label={t('home.creditToday')} amount={figures.creditToday} />
        <SummaryCard label={t('home.f.outstanding')} amount={figures.outstanding} />
      </View>
    </View>
  );
}
