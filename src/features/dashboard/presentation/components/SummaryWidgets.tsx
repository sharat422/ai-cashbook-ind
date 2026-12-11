import React from 'react';
import {ScrollView} from 'react-native';

import type {DashboardSummary} from '@features/dashboard/domain/entities';
import {useT} from '@/i18n';
import {SUMMARY_CARD_WIDTH, SummaryCard} from './SummaryCard';

const GAP = 10;

/**
 * The five dashboard figures as a row of cards at the top that scrolls left and
 * right: Cash Balance, Today's Income, Today's Expense, Monthly Revenue, Monthly
 * Expense. The row runs to the screen's edges (past the page's 20px padding)
 * and stops on a card, with the next one peeking in.
 */
export function SummaryWidgets({
  summary,
}: {
  summary: DashboardSummary;
}): React.JSX.Element {
  const t = useT();
  return (
    <ScrollView
      testID="summary-strip"
      horizontal
      showsHorizontalScrollIndicator={false}
      className="-mx-5"
      contentContainerStyle={{paddingHorizontal: 20, gap: GAP}}
      snapToInterval={SUMMARY_CARD_WIDTH + GAP}
      decelerationRate="fast">
      <SummaryCard label={t('dashboard.cashBalance')} amount={summary.cashBalance} accent="balance" />
      <SummaryCard label={t('dashboard.todayIncome')} amount={summary.todayIncome} accent="income" />
      <SummaryCard label={t('dashboard.todayExpense')} amount={summary.todayExpense} accent="expense" />
      <SummaryCard label={t('dashboard.monthlyRevenue')} amount={summary.monthRevenue} accent="income" />
      <SummaryCard label={t('dashboard.monthlyExpense')} amount={summary.monthExpense} accent="expense" />
    </ScrollView>
  );
}
