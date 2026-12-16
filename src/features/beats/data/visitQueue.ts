import AsyncStorage from '@react-native-async-storage/async-storage';
import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';

import {NetworkError, WeakSignalError} from '@api/client';
import {connectivity} from '@/services/network/connectivity';
import {beatsRemote, type VisitInput} from './beats.remote';

interface PendingVisit extends VisitInput {
  lastError?: string;
  /** Queued because the server didn't answer a quick check (IM2). */
  weakSignal?: boolean;
}

interface VisitQueueState {
  pending: PendingVisit[];
  enqueue: (visit: PendingVisit) => void;
  remove: (clientId: string) => void;
  markFailed: (clientId: string, error: string) => void;
}

/** Visits recorded without a connection, persisted until they reach the server. */
export const useVisitQueue = create<VisitQueueState>()(
  persist(
    set => ({
      pending: [],
      enqueue: visit => set(s => ({pending: [...s.pending, visit]})),
      remove: clientId => set(s => ({pending: s.pending.filter(v => v.clientId !== clientId)})),
      markFailed: (clientId, error) =>
        set(s => ({
          pending: s.pending.map(v => (v.clientId === clientId ? {...v, lastError: error} : v)),
        })),
    }),
    {name: 'pending-visits', storage: createJSONStorage(() => AsyncStorage)},
  ),
);

export function makeVisitClientId(): string {
  return `visit_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Save now, or queue on a network failure. Returns false when queued. Real
 *  server errors (validation, 403) are thrown so the sheet can show them. */
export async function saveVisit(visit: VisitInput): Promise<boolean> {
  try {
    await connectivity.beforeSave(); // offline or weak signal: queue now, don't wait for a timeout
    await beatsRemote.recordVisit(visit);
    return true;
  } catch (err) {
    if (!(err instanceof NetworkError)) throw err;
    useVisitQueue.getState().enqueue(err instanceof WeakSignalError ? {...visit, weakSignal: true} : visit);
    return false;
  }
}

let syncing: Promise<number> | null = null;

/** Upload queued visits. The server dedupes on clientId, so a retry after a
 *  lost response can never create a second visit. Concurrent calls share one run. */
export function syncPendingVisits(): Promise<number> {
  syncing ??= (async () => {
    let synced = 0;
    try {
      if (!(await connectivity.isOnline())) return 0;
      for (const visit of [...useVisitQueue.getState().pending]) {
        try {
          const {clientId, beatId, customerId, outcome, reason, promiseDate, promiseAmount, visitedAt, location,
            locationMissing} = visit;
          await beatsRemote.recordVisit({clientId, beatId, customerId, outcome, reason, promiseDate, promiseAmount,
            visitedAt, location, locationMissing});
          useVisitQueue.getState().remove(visit.clientId);
          synced += 1;
        } catch (err) {
          if (err instanceof NetworkError) break; // offline again
          useVisitQueue
            .getState()
            .markFailed(visit.clientId, err instanceof Error ? err.message : 'Sync failed');
        }
      }
      return synced;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}
