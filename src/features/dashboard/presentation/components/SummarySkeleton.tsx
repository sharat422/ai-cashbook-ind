import React from 'react';
import {View} from 'react-native';

import {Skeleton, SkeletonGroup} from '@components/ui';
import {SUMMARY_CARD_WIDTH} from './SummaryCard';

/** Card-shaped placeholder matching SummaryCard's footprint. */
function CardSkeleton(): React.JSX.Element {
  return (
    <View className="rounded-2xl border border-border bg-white px-4 py-3.5" style={{width: SUMMARY_CARD_WIDTH}}>
      <Skeleton className="h-3 w-20" />
      <Skeleton className="mt-2.5 h-5 w-28" />
    </View>
  );
}

/**
 * Loading placeholder for the figures row: the same row of cards, running off
 * the right edge, so there's no jump when the data arrives.
 */
export function SummarySkeleton(): React.JSX.Element {
  return (
    <SkeletonGroup>
      <View className="-mx-5 flex-row overflow-hidden px-5" style={{gap: 10}}>
        <CardSkeleton />
        <CardSkeleton />
        <CardSkeleton />
      </View>
    </SkeletonGroup>
  );
}
