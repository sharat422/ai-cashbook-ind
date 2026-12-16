import React from 'react';
import {Pressable, ScrollView, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import {BottomSheet, Text} from '@components/ui';
import {useT} from '@/i18n';

export interface SheetRow {
  key: string;
  icon: string;
  title: string;
  sub: string;
  onPress: () => void;
}

/**
 * The feature popup (dashboard Prompt 2), also the + Quick Add sheet (Prompt 3):
 * the app's bottom sheet with the title, "Tap a feature to open its screen" and
 * one row per feature. A row closes the sheet, then opens its screen. Rows wrap
 * rather than cut off at large font sizes; the list scrolls instead.
 */
export function FeatureSheet({visible, title, rows, onClose}: {
  visible: boolean;
  title: string;
  rows: SheetRow[];
  onClose: () => void;
}): React.JSX.Element {
  const t = useT();
  const insets = useSafeAreaInsets();
  return (
    <BottomSheet visible={visible} onClose={onClose} title={title}>
      <Text variant="caption" className="px-5 pb-3">{t('home.sheetHint')}</Text>
      <ScrollView contentContainerStyle={{gap: 8, paddingHorizontal: 20, paddingTop: 4,
        paddingBottom: Math.max(insets.bottom, 16)}}>
        {rows.map(r => (
          <Pressable
            key={r.key}
            testID={`feature-${r.key}`}
            accessibilityRole="button"
            accessibilityLabel={r.title}
            accessibilityHint={r.sub}
            onPress={() => {
              onClose();
              r.onPress();
            }}
            className="flex-row items-center rounded-xl border border-border bg-white px-4 py-3 active:bg-slate-100">
            <View className="mr-3 h-10 w-10 items-center justify-center rounded-xl bg-orange-50">
              <Text className="text-lg">{r.icon}</Text>
            </View>
            <View className="flex-1 pr-3">
              <Text className="text-base font-semibold text-slate-900">{r.title}</Text>
              <Text variant="caption">{r.sub}</Text>
            </View>
            <Text className="text-lg text-muted">›</Text>
          </Pressable>
        ))}
      </ScrollView>
    </BottomSheet>
  );
}
