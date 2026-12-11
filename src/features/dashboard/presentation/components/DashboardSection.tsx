import React from 'react';
import {Pressable, View} from 'react-native';

import {Text} from '@components/ui';

export interface ActionTile {
  key: string;
  icon: string;
  /** Translated, short (it sits under the icon, two lines at most). */
  label: string;
  onPress: () => void;
  /** A small "+" on the icon: this tile makes something new. */
  plus?: boolean;
}

/**
 * One white card on the dashboard: a title (with an optional link on the right,
 * e.g. "View all") over a grid of icon tiles, four to a row.
 */
export function DashboardSection({
  title,
  tiles,
  action,
  testID,
}: {
  title: string;
  tiles: ActionTile[];
  action?: {label: string; onPress: () => void};
  testID?: string;
}): React.JSX.Element | null {
  if (tiles.length === 0) return null;
  return (
    <View testID={testID} className="mt-4 rounded-2xl border border-border bg-white px-1 pb-4 pt-3">
      <View className="mb-3 flex-row items-center justify-between px-3">
        <Text className="text-sm font-bold text-primary">{title}</Text>
        {action ? (
          <Pressable accessibilityRole="button" onPress={action.onPress} hitSlop={8}>
            <Text className="text-xs font-semibold text-primary">{action.label} ›</Text>
          </Pressable>
        ) : null}
      </View>
      <View className="flex-row flex-wrap" style={{rowGap: 16}}>
        {tiles.map(tile => (
          <Pressable
            key={tile.key}
            testID={`tile-${tile.key}`}
            accessibilityRole="button"
            accessibilityLabel={tile.label}
            onPress={tile.onPress}
            className="items-center px-1"
            style={{width: '25%'}}>
            <View className="h-12 w-12 items-center justify-center rounded-2xl bg-orange-50">
              <Text className="text-2xl">{tile.icon}</Text>
              {tile.plus ? (
                <View className="absolute -right-1 -top-1 h-[18px] w-[18px] items-center justify-center rounded-full bg-slate-900">
                  <Text className="text-[11px] font-bold leading-[13px] text-white">+</Text>
                </View>
              ) : null}
            </View>
            <Text className="mt-1.5 text-center text-xs text-slate-800" numberOfLines={2}>
              {tile.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
