import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import React, {useState} from 'react';
import {Pressable, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Svg, {Circle, Path, Rect} from 'react-native-svg';

import {TabBarContext, Text} from '@components/ui';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS} from '@features/auth/rbac';
import {FeatureSheet} from '@features/dashboard/presentation/components/FeatureSheet';
import {useT, type TKey} from '@/i18n';
import type {AppStackParamList} from './types';

/** All the tab bar needs from the screen's navigation (any route's will do). */
export type TabNav = Pick<NativeStackNavigationProp<AppStackParamList>, 'navigate' | 'popTo'>;
export type MainTab = 'home' | 'beat' | 'khata' | 'close';

/** The screens that sit inside the tab bar, and which tab each one is. */
export const MAIN_TAB_OF: Partial<Record<string, MainTab>> = {
  Dashboard: 'home',
  BeatDayList: 'beat',
  KhataDashboard: 'khata',
  DailyClose: 'close',
};

export const SAFFRON = '#D66901';
const GREY = '#64748B';
/** How far the + button rises above the bar. The bar reserves this strip, so it never covers a screen. */
const RAISE = 22;

const ICON: Record<MainTab, (color: string) => React.JSX.Element> = {
  home: c => (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth={2} strokeLinejoin="round">
      <Path d="M3 10.5 12 3l9 7.5M5.5 9v11h13V9" />
    </Svg>
  ),
  beat: c => (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth={2} strokeLinejoin="round">
      <Path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
      <Circle cx={12} cy={10} r={2.5} />
    </Svg>
  ),
  khata: c => (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth={2} strokeLinejoin="round">
      <Path d="M5 4h10.5A2.5 2.5 0 0 1 18 6.5V20H7.5A2.5 2.5 0 0 1 5 17.5zM5 17.5A2.5 2.5 0 0 1 7.5 15H18M9 8h5" />
    </Svg>
  ),
  close: c => (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth={2} strokeLinejoin="round">
      <Rect x={5} y={11} width={14} height={10} rx={2} />
      <Path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
    </Svg>
  ),
};
const LABEL: Record<MainTab, TKey> = {home: 'home.tab.home', beat: 'home.type.beat', khata: 'home.f.khata', close: 'home.tab.close'};

/**
 * Wraps the four main screens (dashboard Prompt 3): the screen, then the tab bar
 * under it — Home | Beat | + | Khata | Close. The bar takes its own space (it
 * doesn't float over the screen) and the phone's bottom safe area. Staff have
 * their own home and no bar; the + is only for roles that can add entries.
 */
export function MainTabFrame({tab, navigation, children}: {
  tab: MainTab;
  navigation: TabNav;
  children: React.ReactNode;
}): React.JSX.Element {
  const {role, can} = usePermissions();
  const show = role !== 'staff';
  return (
    <TabBarContext.Provider value={show}>
      <View className="flex-1 bg-background">
        {children}
        {show ? <MainTabBar active={tab} navigation={navigation} canAdd={can(PERMISSIONS.ENTRY_CREATE)} /> : null}
      </View>
    </TabBarContext.Provider>
  );
}

function MainTabBar({active, navigation, canAdd}: {active: MainTab; navigation: TabNav; canAdd: boolean}): React.JSX.Element {
  const t = useT();
  const insets = useSafeAreaInsets();
  const [quickOpen, setQuickOpen] = useState(false);
  const go = (tab: MainTab) => {
    if (tab === active) {
      return;
    }
    // Tabs, not a growing stack: back to the dashboard, then the tab's screen on top (Back → dashboard).
    navigation.popTo('Dashboard');
    if (tab === 'beat') {
      navigation.navigate('BeatDayList');
    } else if (tab === 'khata') {
      navigation.navigate('KhataDashboard');
    } else if (tab === 'close') {
      navigation.navigate('DailyClose');
    }
  };
  const tabButton = (tab: MainTab) => {
    const color = tab === active ? SAFFRON : GREY;
    return (
      <Pressable
        key={tab}
        testID={`tab-${tab}`}
        accessibilityRole="tab"
        accessibilityState={{selected: tab === active}}
        accessibilityLabel={t(LABEL[tab])}
        onPress={() => go(tab)}
        className="flex-1 items-center pt-2">
        {ICON[tab](color)}
        <Text className="mt-0.5 text-center text-[11px] font-semibold" style={{color}} numberOfLines={2}>
          {t(LABEL[tab])}
        </Text>
      </Pressable>
    );
  };
  return (
    <View style={{paddingTop: RAISE}} accessibilityRole="tablist">
      <View className="flex-row items-start border-t border-border bg-white px-1"
        style={{paddingBottom: Math.max(insets.bottom, 8)}}>
        {tabButton('home')}
        {tabButton('beat')}
        {canAdd ? (
          <Pressable
            testID="tab-add"
            accessibilityRole="button"
            accessibilityLabel={t('home.quickAdd')}
            onPress={() => setQuickOpen(true)}
            className="flex-1 items-center">
            <View className="h-14 w-14 items-center justify-center rounded-full"
              style={{marginTop: -RAISE, backgroundColor: SAFFRON, elevation: 6, shadowColor: SAFFRON,
                shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: {width: 0, height: 4}}}>
              <Svg width={26} height={26} viewBox="0 0 24 24" stroke="#FFFFFF" strokeWidth={2.6} strokeLinecap="round">
                <Path d="M12 5v14M5 12h14" />
              </Svg>
            </View>
            <Text className="mt-0.5 text-center text-[11px] font-semibold" style={{color: GREY}} numberOfLines={2}>
              {t('home.tab.add')}
            </Text>
          </Pressable>
        ) : null}
        {tabButton('khata')}
        {tabButton('close')}
      </View>
      <FeatureSheet
        visible={quickOpen}
        title={t('home.quickAdd')}
        onClose={() => setQuickOpen(false)}
        rows={[
          {key: 'newBill', icon: '🧾', title: t('home.newBill'), sub: t('home.newBillSub'),
            onPress: () => navigation.navigate('Customers', {then: 'bill'})},
          {key: 'collect', icon: '💵', title: t('home.collect'), sub: t('home.collectSub'),
            onPress: () => navigation.navigate('Customers', {then: 'collect'})},
          {key: 'scanReceipt', icon: '📷', title: t('home.f.scanReceipt'), sub: t('home.f.scanReceiptSub'),
            onPress: () => navigation.navigate('ReceiptCapture')},
          {key: 'addExpense', icon: '💸', title: t('home.quick.addExpense'), sub: t('home.quick.addExpenseSub'),
            onPress: () => navigation.navigate('QuickAdd', {type: 'expense'})},
        ]}
      />
    </View>
  );
}
