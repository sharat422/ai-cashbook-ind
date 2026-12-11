import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import React from 'react';
import {Pressable, ScrollView, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import {BottomSheet, Text} from '@components/ui';
import {usePermissions} from '@features/auth/hooks';
import {PERMISSIONS, type Permission} from '@features/auth/rbac';
import {useT, type TKey} from '@/i18n';
import type {AppStackParamList} from '@navigation/types';
import type {ActionTile} from './DashboardSection';

type Nav = NativeStackNavigationProp<AppStackParamList>;

interface ReportType {
  key: string;
  icon: string;
  label: TKey;
  open: (navigation: Nav) => void;
  /** Hidden from roles without it, as in Settings. */
  needs?: Permission;
}

/** Every report in the app, in the order an owner looks for them. */
const REPORT_TYPES: ReportType[] = [
  {key: 'profit', icon: '📊', label: 'dashboard.tile.profitLoss', open: n => n.navigate('Reports')},
  {key: 'daily', icon: '📅', label: 'dashboard.tile.daily', open: n => n.navigate('DailySummary')},
  {key: 'gst', icon: '🧾', label: 'dashboard.tile.gst', open: n => n.navigate('GstReports'), needs: PERMISSIONS.REPORTS_VIEW},
  {key: 'stock', icon: '📦', label: 'items.stock', open: n => n.navigate('Stock'), needs: PERMISSIONS.DATA_VIEW},
  {key: 'beats', icon: '🗺️', label: 'adherence.title', open: n => n.navigate('BeatAdherence'),
    needs: PERMISSIONS.REPORTS_VIEW},
  {key: 'deliveries', icon: '🚚', label: 'deliveryStatus.title', open: n => n.navigate('DeliveryStatus'),
    needs: PERMISSIONS.DATA_VIEW},
  {key: 'reorder', icon: '🛒', label: 'reorder.title', open: n => n.navigate('Reorder'), needs: PERMISSIONS.DATA_VIEW},
  {key: 'schemes', icon: '🎁', label: 'schemes.report', open: n => n.navigate('SchemeReport', {}),
    needs: PERMISSIONS.DATA_VIEW},
  {key: 'khata', icon: '📒', label: 'dashboard.tile.khata', open: n => n.navigate('KhataDashboard')},
];

/** The report types this person may open, ready for the dashboard's Reports tiles and the popup. */
export function useReportTypes(): ActionTile[] {
  const t = useT();
  const navigation = useNavigation<Nav>();
  const {can} = usePermissions();
  return REPORT_TYPES.filter(r => !r.needs || can(r.needs))
    .map(r => ({key: r.key, icon: r.icon, label: t(r.label), onPress: () => r.open(navigation)}));
}

/**
 * The dashboard's Reports "View all" opens this popup: one row per report type
 * the person may see; tapping one closes the popup and opens that report.
 */
export function ReportsSheet({visible, onClose}: {visible: boolean; onClose: () => void}): React.JSX.Element {
  const t = useT();
  const reports = useReportTypes();
  const insets = useSafeAreaInsets();
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('reports.title')}>
      <ScrollView contentContainerStyle={{gap: 8, paddingHorizontal: 20, paddingTop: 4,
        paddingBottom: Math.max(insets.bottom, 16)}}>
        {reports.map(r => (
          <Pressable
            key={r.key}
            testID={`report-${r.key}`}
            accessibilityRole="button"
            onPress={() => {
              onClose();
              r.onPress();
            }}
            className="flex-row items-center rounded-xl border border-border bg-white px-4 py-3 active:bg-slate-100">
            <View className="mr-3 h-9 w-9 items-center justify-center rounded-xl bg-orange-50">
              <Text className="text-lg">{r.icon}</Text>
            </View>
            <Text className="flex-1 pr-3 text-base font-semibold text-slate-900" numberOfLines={1}>
              {r.label}
            </Text>
            <Text className="text-lg text-muted">›</Text>
          </Pressable>
        ))}
      </ScrollView>
    </BottomSheet>
  );
}
