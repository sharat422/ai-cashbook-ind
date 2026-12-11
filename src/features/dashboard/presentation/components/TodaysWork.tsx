import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import React from 'react';
import {Pressable, View} from 'react-native';

import {Text} from '@components/ui';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS} from '@features/auth/rbac';
import type {Beat} from '@features/beats/data/beats.remote';
import {useDayList} from '@features/beats/presentation/hooks';
import {useT} from '@/i18n';
import type {AppStackParamList} from '@navigation/types';

type Nav = NativeStackNavigationProp<AppStackParamList>;

/**
 * "Today's Work": four large tiles, each opening its screen in one tap. A bill or
 * a payment needs a customer, so those two open the customer list to pick one.
 * Today's Beat shows the real number of shops on today's beats.
 */
export function TodaysWork(): React.JSX.Element {
  const t = useT();
  const navigation = useNavigation<Nav>();
  const canAdd = usePermissions().can(PERMISSIONS.ENTRY_CREATE);
  const beats = useDayList();
  const shops = beats.data?.reduce((n: number, b: Beat) => n + b.retailers.length, 0);
  const beatSub = !beats.data ? (beats.isError ? '—' : '…')
    : beats.data.length === 0 ? t('beats.noBeatToday') : t('home.beatShops', {count: shops ?? 0});
  const tiles = [
    {key: 'beat', icon: '🗺️', title: t('home.f.todayBeat'), sub: beatSub, onPress: () => navigation.navigate('BeatDayList')},
    ...(canAdd ? [
      {key: 'bill', icon: '🧾', title: t('home.newBill'), sub: t('home.newBillSub'),
        onPress: () => navigation.navigate('Customers', {then: 'bill'})},
      {key: 'collect', icon: '💵', title: t('home.collect'), sub: t('home.collectSub'),
        onPress: () => navigation.navigate('Customers', {then: 'collect'})},
    ] : []),
    {key: 'close', icon: '🔒', title: t('home.dailyClose'), sub: t('home.dailyCloseSub'),
      onPress: () => navigation.navigate('DailyClose')},
  ];
  return (
    <View testID="todays-work" className="mt-6">
      <Text variant="label">{t('home.work')}</Text>
      <View className="mt-3 flex-row flex-wrap justify-between" style={{rowGap: 10}}>
        {tiles.map(tile => (
          <Pressable
            key={tile.key}
            testID={`work-${tile.key}`}
            accessibilityRole="button"
            onPress={tile.onPress}
            style={{width: '48.5%'}}
            className="min-h-[112px] rounded-2xl border border-border bg-white p-4 active:bg-slate-100">
            <Text className="text-3xl">{tile.icon}</Text>
            <Text className="mt-2 text-base font-bold text-slate-900" numberOfLines={2}>{tile.title}</Text>
            <Text className="mt-0.5 text-xs text-slate-500" numberOfLines={2}>{tile.sub}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
