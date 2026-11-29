import AsyncStorage from '@react-native-async-storage/async-storage';
import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';

import {NetworkError} from '@api/client';

/** How many daily closes are kept (the newest; one per beat and day looked at). */
const MAX_CLOSES = 40;

interface SnapshotState {
  /** The last answer from the server for each list, when it came. */
  data: Record<string, {at: string; value: unknown}>;
  put: (key: string, value: unknown) => void;
  clear: () => void;
}

/**
 * The phone's offline copy of lists that are otherwise loaded per screen:
 * stock levels, beats, today's day list and daily closes (customers and each
 * ledger have their own copy in the pending-ledger store). Restore fills it, and
 * every successful load refreshes it; it's read only when the server can't be
 * reached, so online the screens still load fresh from the server.
 */
export const useOfflineSnapshot = create<SnapshotState>()(
  persist(
    set => ({
      data: {},
      put: (key, value) =>
        set(s => {
          const data = {...s.data, [key]: {at: new Date().toISOString(), value}};
          const closes = Object.keys(data).filter(k => k.startsWith('close:'))
            .sort((a, b) => data[b].at.localeCompare(data[a].at));
          for (const old of closes.slice(MAX_CLOSES)) delete data[old];
          return {data};
        }),
      clear: () => set({data: {}}),
    }),
    {name: 'offline-snapshot', storage: createJSONStorage(() => AsyncStorage)},
  ),
);

/** The value kept for `key`, if any. */
export function snapshotOf<T>(key: string): T | undefined {
  return useOfflineSnapshot.getState().data[key]?.value as T | undefined;
}

/** Load from the server and keep a copy; with no connection, the copy (if there is one). */
export async function snapshotted<T>(key: string, load: () => Promise<T>): Promise<T> {
  try {
    const value = await load();
    useOfflineSnapshot.getState().put(key, value);
    return value;
  } catch (err) {
    const kept = useOfflineSnapshot.getState().data[key];
    if (err instanceof NetworkError && kept) return kept.value as T;
    throw err;
  }
}
