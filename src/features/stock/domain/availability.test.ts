import {tNow} from '@/i18n';
import {stockText} from './availability';

test('separates saleable, physical and expired quantities to three decimals', () => {
  const label = stockText(tNow, {physical: '3.100', saleable: '1.999'}, true);
  expect(label).toContain(tNow('stock.lastKnown'));
  expect(label).toContain(tNow('stock.saleable') + ' 1.999');
  expect(label).toContain(tNow('stock.physical') + ' 3.1');
  expect(label).toContain(tNow('expiry.reason.expired') + ' 1.101');
});

test('older snapshots and untracked items never invent availability', () => {
  expect(stockText(tNow, {physical: '8'})).toContain(tNow('home.unavailable'));
  expect(stockText(tNow, {tracked: false})).toBe(tNow('stock.untracked'));
});
