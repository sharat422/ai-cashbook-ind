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
  /** W7: where each visit this week was saved (empty when the business doesn't record it; older servers omit it). */
  visitLocations?: VisitLocationFlag[];
}

export type LocationFlag = 'at_outlet' | 'elsewhere' | 'no_shop_location' | 'not_captured';

/** A flag only — the coordinates never leave the server. */
export interface VisitLocationFlag {
  visitId: string;
  visitedAt: string;
  customerName: string;
  beatName: string;
  flag: LocationFlag;
  /** not_captured: denied / unavailable / timeout / imprecise / not_sent. */
  reason?: string;
  /** at_outlet / elsewhere: how far from the shop's saved location. */
  metres?: number;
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
