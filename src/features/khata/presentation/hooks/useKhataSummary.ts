import {useQuery} from '@tanstack/react-query';

import {khataUseCases} from '@features/khata/di';
import type {
  KhataFilters,
  KhataSummary,
} from '@features/khata/domain/entities';

/** React Query hook for the khata summary, re-fetched when filters change. */
export function useKhataSummary(filters: KhataFilters) {
  return useQuery<KhataSummary, Error>({
    queryKey: ['khata-summary', filters],
    queryFn: () => khataUseCases.getSummary(filters),
    // Run the repository offline so a paused query cannot masquerade as an empty ledger.
    networkMode: 'always',
    staleTime: query => query.state.data?.source === 'local' ? 0 : 60_000,
    refetchOnReconnect: true,
    retry: 1,
  });
}
