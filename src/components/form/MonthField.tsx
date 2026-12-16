import React, {useState} from 'react';
import {Pressable, View} from 'react-native';

import {BottomSheet, Text} from '@components/ui';
import {useT, type TKey} from '@/i18n';
import {nowIST} from '@utils/date';

const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-11" moved by `by` months. */
export function shiftMonth(ym: string, by: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** This month in India ("2026-11"), whatever the phone's time zone. */
export function thisMonthIST(): string {
  const now = nowIST();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
}

export interface MonthFieldProps {
  /** "YYYY-MM". */
  value: string;
  onChange: (month: string) => void;
  className?: string;
}

/**
 * ‹ Nov 2026 › — the arrows step a month; tapping the month opens a year switch and the twelve
 * months, so a month a year back is a few taps, not twelve. Months after this one can't be picked.
 */
export function MonthField({value, onChange, className = ''}: MonthFieldProps): React.JSX.Element {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(0);
  const [y, m] = value.split('-').map(Number);
  const current = thisMonthIST();
  const lastYear = Number(current.slice(0, 4));
  const name = (month: number) => t(`date.mon.${month}` as TKey);
  const arrow = (label: string, glyph: string, onPress: () => void, disabled = false) => (
    <Pressable accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled}
      onPress={onPress} hitSlop={8} className="px-3 py-1">
      <Text className={`text-lg font-bold ${disabled ? 'text-slate-300' : 'text-primary'}`}>{glyph}</Text>
    </Pressable>
  );

  return (
    <View className={`flex-row items-center justify-between rounded-2xl bg-white p-3 ${className}`}>
      {arrow(t('gst.prevMonth'), '‹', () => onChange(shiftMonth(value, -1)))}
      <Pressable testID="month-open" accessibilityRole="button" accessibilityLabel={t('common.pickMonth')}
        onPress={() => {
          setYear(y);
          setOpen(true);
        }}
        className="flex-row items-center px-3 py-1">
        <Text className="text-base font-semibold text-slate-900">{`${name(m)} ${y}`}</Text>
        <Text className="ml-1 text-xs text-primary">▾</Text>
      </Pressable>
      {arrow(t('gst.nextMonth'), '›', () => onChange(shiftMonth(value, 1)))}

      <BottomSheet visible={open} onClose={() => setOpen(false)} title={t('common.pickMonth')}>
        <View className="px-5 pb-8">
          <View className="flex-row items-center justify-between py-2">
            {arrow(t('common.prevYear'), '‹', () => setYear(year - 1))}
            <Text testID="month-year" className="text-lg font-semibold text-slate-900">{String(year)}</Text>
            {arrow(t('common.nextYear'), '›', () => setYear(year + 1), year >= lastYear)}
          </View>
          <View className="mt-2 flex-row flex-wrap" style={{gap: 8}}>
            {Array.from({length: 12}, (_, i) => i + 1).map(month => {
              const ym = `${year}-${pad(month)}`;
              const future = ym > current;
              const selected = ym === value;
              return (
                <Pressable key={month} testID={`month-${month}`} disabled={future}
                  accessibilityRole="button" accessibilityState={{selected, disabled: future}}
                  onPress={() => {
                    onChange(ym);
                    setOpen(false);
                  }}
                  className={`h-12 grow basis-[30%] items-center justify-center rounded-xl border ${
                    selected ? 'border-primary bg-primary' : 'border-border bg-white'
                  }`}>
                  <Text className={`text-base font-semibold ${
                    selected ? 'text-white' : future ? 'text-slate-300' : 'text-slate-800'
                  }`}>
                    {name(month)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </BottomSheet>
    </View>
  );
}
