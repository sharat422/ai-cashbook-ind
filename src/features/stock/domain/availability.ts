import type {useT} from '@/i18n';
import {formatQty, toMilli} from './qty';

export interface Availability {
  physical?: string;
  saleable?: string;
  unit?: string | null;
  tracked?: boolean;
}

/** A missing or older snapshot must never imply all physical stock can be sold. */
export function stockText(t: ReturnType<typeof useT>, stock: Availability, cached = false): string {
  const {physical, saleable, unit, tracked} = stock;
  if (tracked === false) {return t('stock.untracked');}
  const prefix = cached ? t('stock.lastKnown') + ' · ' : '';
  const count = physical == null ? '' : ' · ' + t('stock.physical') + ' ' + formatQty(physical, unit);
  if (physical == null || saleable == null || toMilli(saleable) > toMilli(physical)) {
    return prefix + t('stock.saleable') + ' ' + t('home.unavailable') + count;
  }
  const expired = (toMilli(physical) - toMilli(saleable)) / 1000;
  return prefix + t('stock.saleable') + ' ' + formatQty(saleable, unit) + count +
    ' · ' + t('expiry.reason.expired') + ' ' + formatQty(expired.toFixed(3), unit);
}
