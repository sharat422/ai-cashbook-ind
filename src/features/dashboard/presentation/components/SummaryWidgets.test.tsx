import React from 'react';
import {ScrollView} from 'react-native';
import {act, create} from 'react-test-renderer';

import type {DashboardSummary} from '@features/dashboard/domain/entities';
import {formatINR} from '@utils/currency';
import {SummaryWidgets} from './SummaryWidgets';

/** The dashboard's five figures: one row of cards that scrolls left and right. */
test('the five figures in order, in a row that scrolls sideways', () => {
  const summary = {cashBalance: -500, todayIncome: 1200, todayExpense: 300, monthRevenue: 45000,
    monthExpense: 9000} as DashboardSummary;
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<SummaryWidgets summary={summary} />);
  });
  const strip = tree.root.findByType(ScrollView);
  expect(strip.props.horizontal).toBe(true);
  const text = JSON.stringify(tree.toJSON());
  const order = ['Cash Balance', "Today's Income", "Today's Expense", 'Monthly Revenue', 'Monthly Expense']
    .map(label => text.indexOf(label));
  expect(order.every(i => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(text).toContain(`"−","${formatINR(500)}"`); // a negative balance, with a minus sign
});
