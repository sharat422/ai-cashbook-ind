import React from 'react';
import {View} from 'react-native';

import {Skeleton, SkeletonGroup} from '@components/ui';

/** Card-shaped placeholder matching SummaryCard's footprint. */
function CardSkeleton(): React.JSX.Element {
  return (
    <View className="flex-1 rounded-2xl border border-border bg-white px-4 py-3.5">
      <Skeleton className="h-3 w-20" />
      <Skeleton className="mt-2.5 h-5 w-24" />
    </View>
  );
}

/** Loading placeholder for the figures: the same 2 × 2 grid, so nothing jumps when the data arrives. */
export function SummarySkeleton(): React.JSX.Element {
  return (
    <SkeletonGroup>
      <View style={{gap: 10}}>
        <View className="flex-row" style={{gap: 10}}>
          <CardSkeleton />
          <CardSkeleton />
        </View>
        <View className="flex-row" style={{gap: 10}}>
          <CardSkeleton />
          <CardSkeleton />
        </View>
      </View>
    </SkeletonGroup>
  );
}
