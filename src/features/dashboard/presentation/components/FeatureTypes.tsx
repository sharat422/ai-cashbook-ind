import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import React, {useState} from 'react';
import {Pressable, View} from 'react-native';

import {Text} from '@components/ui';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS as P, type Permission} from '@features/auth/rbac';
import {useT, type TKey} from '@/i18n';
import type {AppStackParamList} from '@navigation/types';
import {FeatureSheet} from './FeatureSheet';

type Nav = NativeStackNavigationProp<AppStackParamList>;

interface Feature {
  key: string;
  icon: string;
  title: TKey;
  sub: TKey;
  open: (navigation: Nav) => void;
  /** The permission its screen needs (in the app or on the server): hidden from roles without it. */
  needs?: Permission;
}

interface FeatureType {
  key: string;
  icon: string;
  /** On the tile. */
  name: TKey;
  /** The popup's title. */
  full: TKey;
  features: Feature[];
}

/**
 * Every dashboard feature, grouped by the owner's table (dashboard Prompt 1), in
 * its order. At most 6 per type (Prompt 2: a 7th is reported, not added). Left out because the app has no screen for them: Promises Due (a
 * card on the dashboard when something is due), All Bills.
 */
export const FEATURE_TYPES: FeatureType[] = [
  {key: 'beat', icon: '🗺️', name: 'home.type.beat', full: 'home.type.beatFull', features: [
    {key: 'todayBeat', icon: '🗺️', title: 'home.f.todayBeat', sub: 'home.f.todayBeatSub', open: n => n.navigate('BeatDayList')},
    {key: 'beatLedger', icon: '📒', title: 'home.f.beatLedger', sub: 'home.f.beatLedgerSub', open: n => n.navigate('BeatLedger')},
    {key: 'beatPerformance', icon: '📊', title: 'home.f.beatPerformance', sub: 'home.f.beatPerformanceSub',
      open: n => n.navigate('BeatAdherence'), needs: P.REPORTS_VIEW},
    {key: 'outstanding', icon: '⏳', title: 'home.f.outstanding', sub: 'home.f.outstandingSub',
      open: n => n.navigate('CustomerInsights'), needs: P.DATA_VIEW},
  ]},
  {key: 'bills', icon: '🧾', name: 'home.type.bills', full: 'home.type.bills', features: [
    {key: 'newGstBill', icon: '🧾', title: 'home.f.newGstBill', sub: 'home.f.newGstBillSub',
      open: n => n.navigate('Customers', {then: 'bill'}), needs: P.ENTRY_CREATE},
    {key: 'gstReport', icon: '📑', title: 'home.f.gstReport', sub: 'home.f.gstReportSub',
      open: n => n.navigate('GstReports'), needs: P.REPORTS_VIEW},
    {key: 'gstr', icon: '🏛️', title: 'home.f.gstr', sub: 'home.f.gstrSub', open: n => n.navigate('GstReports'), needs: P.REPORTS_VIEW},
    {key: 'tally', icon: '📤', title: 'home.f.tally', sub: 'home.f.tallySub', open: n => n.navigate('GstReports'), needs: P.REPORTS_EXPORT},
  ]},
  {key: 'customers', icon: '👥', name: 'home.type.customers', full: 'home.type.customersFull', features: [
    {key: 'customers', icon: '👥', title: 'home.f.customers', sub: 'home.f.customersSub', open: n => n.navigate('Customers'),
      needs: P.DATA_VIEW},
    {key: 'khata', icon: '📒', title: 'home.f.khata', sub: 'home.f.khataSub', open: n => n.navigate('KhataDashboard'),
      needs: P.DATA_VIEW},
    {key: 'addCustomer', icon: '👤', title: 'home.f.addCustomer', sub: 'home.f.addCustomerSub',
      open: n => n.navigate('CustomerForm'), needs: P.ENTRY_CREATE},
    {key: 'statements', icon: '📨', title: 'home.f.statements', sub: 'home.f.statementsSub',
      open: n => n.navigate('BulkStatements'), needs: P.SETTINGS_MANAGE},
  ]},
  {key: 'stock', icon: '📦', name: 'home.type.stock', full: 'home.type.stockFull', features: [
    {key: 'stock', icon: '📦', title: 'home.f.stock', sub: 'home.f.stockSub', open: n => n.navigate('Stock'), needs: P.DATA_VIEW},
    // Loading a van is the Transfer button on an item in Stock; only the owner may move godown stock.
    {key: 'godownToVan', icon: '🚛', title: 'home.f.godownToVan', sub: 'home.f.godownToVanSub',
      open: n => n.navigate('Stock'), needs: P.ENTRY_EDIT},
    {key: 'deliveries', icon: '🚚', title: 'home.f.deliveries', sub: 'home.f.deliveriesSub',
      open: n => n.navigate('DeliveryStatus'), needs: P.DATA_VIEW},
    {key: 'reorder', icon: '🛒', title: 'home.f.reorder', sub: 'home.f.reorderSub', open: n => n.navigate('Reorder'), needs: P.DATA_VIEW},
    {key: 'items', icon: '🏷️', title: 'home.f.items', sub: 'home.f.itemsSub', open: n => n.navigate('Items'), needs: P.DATA_VIEW},
    {key: 'addItem', icon: '➕', title: 'home.f.addItem', sub: 'home.f.addItemSub', open: n => n.navigate('ItemForm'),
      needs: P.SETTINGS_MANAGE},
  ]},
  {key: 'money', icon: '💰', name: 'home.type.money', full: 'home.type.money', features: [
    {key: 'income', icon: '💰', title: 'home.f.income', sub: 'home.f.incomeSub',
      open: n => n.navigate('QuickAdd', {type: 'income'}), needs: P.ENTRY_CREATE},
    {key: 'expense', icon: '💸', title: 'home.f.expense', sub: 'home.f.expenseSub',
      open: n => n.navigate('QuickAdd', {type: 'expense'}), needs: P.ENTRY_CREATE},
    {key: 'cashCounter', icon: '🧮', title: 'home.f.cashCounter', sub: 'home.f.cashCounterSub',
      open: n => n.navigate('CashCounter'), needs: P.ENTRY_CREATE},
    {key: 'entries', icon: '📜', title: 'home.f.entries', sub: 'home.f.entriesSub', open: n => n.navigate('TransactionHistory'),
      needs: P.DATA_VIEW},
    {key: 'recurring', icon: '🔁', title: 'home.f.recurring', sub: 'home.f.recurringSub', open: n => n.navigate('Recurring'),
      needs: P.DATA_VIEW},
    {key: 'categorize', icon: '✨', title: 'home.f.categorize', sub: 'home.f.categorizeSub',
      open: n => n.navigate('Categorize'), needs: P.ENTRY_EDIT},
  ]},
  {key: 'reports', icon: '📈', name: 'home.type.reports', full: 'home.type.reports', features: [
    {key: 'profitLoss', icon: '📊', title: 'home.f.profitLoss', sub: 'home.f.profitLossSub', open: n => n.navigate('Reports'),
      needs: P.REPORTS_VIEW},
    {key: 'dailySummary', icon: '📅', title: 'home.f.dailySummary', sub: 'home.f.dailySummarySub',
      open: n => n.navigate('DailySummary'), needs: P.DATA_VIEW},
    {key: 'businessSummary', icon: '📈', title: 'home.f.businessSummary', sub: 'home.f.businessSummarySub',
      open: n => n.navigate('Business'), needs: P.DATA_VIEW},
    {key: 'scanReceipt', icon: '📷', title: 'home.f.scanReceipt', sub: 'home.f.scanReceiptSub',
      open: n => n.navigate('ReceiptCapture'), needs: P.ENTRY_CREATE},
    {key: 'aiEntry', icon: '🎤', title: 'home.f.aiEntry', sub: 'home.f.aiEntrySub', open: n => n.navigate('AITransaction'),
      needs: P.ENTRY_CREATE},
    {key: 'askAi', icon: '🤖', title: 'home.f.askAi', sub: 'home.f.askAiSub', open: n => n.navigate('Assistant'),
      needs: P.DATA_VIEW},
  ]},
];

/** Three tiles to a row; the last row padded so every tile is the same width. */
const rowsOf3 = <T,>(list: T[]): (T | null)[][] =>
  Array.from({length: Math.ceil(list.length / 3)}, (_, i) =>
    [0, 1, 2].map(j => list[i * 3 + j] ?? null));

/**
 * "Feature Types": one tile per type with "<n> features" (n = the rows this person
 * will see in its popup). A tap opens the popup; a row there opens its screen.
 */
export function FeatureTypes(): React.JSX.Element {
  const t = useT();
  const navigation = useNavigation<Nav>();
  const {can} = usePermissions();
  const types = FEATURE_TYPES
    .map(type => ({...type, features: type.features.filter(f => !f.needs || can(f.needs))}))
    .filter(type => type.features.length > 0);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = types.find(type => type.key === openKey);
  return (
    <View testID="types-section" className="mt-6">
      <Text variant="label">{t('home.types')}</Text>
      <View className="mt-3" style={{gap: 10}}>
        {rowsOf3(types).map(row => (
          <View key={row.map(type => type?.key).join()} className="flex-row" style={{gap: 10}}>
            {row.map((type, i) => type ? (
              <Pressable
                key={type.key}
                testID={`type-${type.key}`}
                accessibilityRole="button"
                onPress={() => setOpenKey(type.key)}
                className="flex-1 items-center rounded-2xl border border-border bg-white px-2 py-3 active:bg-slate-100">
                <Text className="text-2xl">{type.icon}</Text>
                <Text className="mt-1 text-center text-sm font-semibold text-slate-900" numberOfLines={2}>
                  {t(type.name)}
                </Text>
                <Text className="mt-0.5 text-center text-[11px] text-slate-500" numberOfLines={2}>
                  {t('home.typeCount', {count: type.features.length})}
                </Text>
              </Pressable>
            ) : <View key={i} className="flex-1" />)}
          </View>
        ))}
      </View>
      <FeatureSheet
        visible={open !== undefined}
        title={open ? t(open.full) : ''}
        onClose={() => setOpenKey(null)}
        rows={(open?.features ?? []).map(f => ({key: f.key, icon: f.icon, title: t(f.title), sub: t(f.sub),
          onPress: () => f.open(navigation)}))}
      />
    </View>
  );
}
