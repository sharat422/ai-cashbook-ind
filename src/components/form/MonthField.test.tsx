/**
 * GST reports and the scheme report: a month a year back is a few taps (open the month,
 * previous year, pick it), not twelve taps on ‹. Months after this one can't be picked.
 */
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {MonthField, shiftMonth, thisMonthIST} from './MonthField';

const press = (r: ReactTestRenderer, props: object) => act(async () => r.root.findByProps(props).props.onPress());

test('months step across years', () => {
  expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  expect(shiftMonth('2026-11', -12)).toBe('2025-11');
});

test('open the month, go back a year, pick March', async () => {
  const now = thisMonthIST();
  const year = Number(now.slice(0, 4));
  const onChange = jest.fn();
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<MonthField value={now} onChange={onChange} />);
  });

  await press(r, {accessibilityLabel: 'Previous month'});
  expect(onChange).toHaveBeenLastCalledWith(shiftMonth(now, -1));

  await press(r, {testID: 'month-open'});
  expect(r.root.findByProps({testID: 'month-year'}).props.children).toBe(String(year));
  expect(r.root.findByProps({accessibilityLabel: 'Next year'}).props.disabled).toBe(true);
  for (let m = 1; m <= 12; m++) { // nothing after this month
    const ym = `${year}-${String(m).padStart(2, '0')}`;
    expect(r.root.findByProps({testID: `month-${m}`}).props.disabled).toBe(ym > now);
  }

  await press(r, {accessibilityLabel: 'Previous year'});
  expect(r.root.findByProps({testID: 'month-year'}).props.children).toBe(String(year - 1));
  expect(r.root.findByProps({testID: 'month-12'}).props.disabled).toBe(false);
  await press(r, {testID: 'month-3'});
  expect(onChange).toHaveBeenLastCalledWith(`${year - 1}-03`);
  act(() => r.unmount());
});
