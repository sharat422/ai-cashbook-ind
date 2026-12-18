import React from 'react';
import {ScrollView} from 'react-native';
import {act, create} from 'react-test-renderer';

import {formatExactINR} from '@utils/currency';
import {SummaryWidgets} from './SummaryWidgets';

const render = (figures: React.ComponentProps<typeof SummaryWidgets>['figures']) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<SummaryWidgets figures={figures} />);
  });
  return tree;
};

/** The dashboard's four figures: a 2 × 2 grid, nothing scrolling off the edge. */
test('four figures in order, two rows of two', () => {
  const tree = render({cashInHand: -500, collectedToday: 1200.50, creditToday: 300, outstanding: 45000});
  expect(tree.root.findAllByType(ScrollView)).toHaveLength(0);
  const text = JSON.stringify(tree.toJSON());
  const order = ['Cashbook balance', 'Collected today', 'Credit given today', 'Outstanding'].map(l => text.indexOf(l));
  expect(order.every(i => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(text).toContain(`−${formatExactINR(500)}`); // negative cash: red, with a minus sign
  expect(text).toContain('₹1,200.50');
  expect(text).not.toContain('(₹)');
  expect(text).toContain(formatExactINR(45000));
});

test('a figure with no real source shows "—", never a made-up 0', () => {
  const text = JSON.stringify(render({cashInHand: 0, collectedToday: null, creditToday: null, outstanding: null}).toJSON());
  expect(text.match(/—/g)).toHaveLength(3);
  expect(text).toContain(formatExactINR(0)); // the cash figure is real, even at 0
});
