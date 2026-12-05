import {apiRequest} from '@api/client';
import type {BeatProgress} from '@features/beats/data/beats.remote';

export interface AdherenceSalesman {
  userId: string;
  name: string;
  thisWeek: BeatProgress;
  lastWeek: BeatProgress;
  days: (BeatProgress & {date: string})[];
  beats: {beatId: string; beatName: string; thisWeek: BeatProgress; lastWeek: BeatProgress}[];
  /** This week's reasons, by stable code ("other": anything typed). */
  reasons: {notVisited: Record<string, number>; noOrder: Record<string, number>};
}

export interface AdherenceReport {
  thisWeek: {from: string; to: string};
  lastWeek: {from: string; to: string};
  salesmen: AdherenceSalesman[];
  total: {thisWeek: BeatProgress; lastWeek: BeatProgress};
}

/** W3: worked out on the server from the visits and the beats' shops. */
export const adherenceRemote = {
  report: (weekOf: string) => apiRequest<AdherenceReport>(`/reports/beat-adherence?weekOf=${weekOf}`, {method: 'GET'}),
  path: (weekOf: string, kind: 'xlsx' | 'pdf') => `/reports/beat-adherence.${kind}?weekOf=${weekOf}`,
};
