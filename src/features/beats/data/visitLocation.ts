import Geolocation from '@react-native-community/geolocation';

/** W7: where the phone is, read once as a visit is saved (never watched, never in the background). */
export interface VisitLocation {
  lat: number;
  lng: number;
  /** Metres. */
  accuracy: number;
  capturedAt: string;
}
export type LocationMissing = 'denied' | 'unavailable' | 'timeout';
export type LocationReading = {location: VisitLocation} | {locationMissing: LocationMissing};

/** One reading, now. Never fails: no permission, no fix or too slow comes back as
 *  the reason, and the visit still saves. */
export function readLocation(): Promise<LocationReading> {
  return new Promise(resolve => {
    try {
      Geolocation.getCurrentPosition(
        p => resolve({location: {lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy,
          capturedAt: new Date(p.timestamp).toISOString()}}),
        e => resolve({locationMissing: e.code === 1 ? 'denied' : e.code === 3 ? 'timeout' : 'unavailable'}),
        {enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000},
      );
    } catch {
      resolve({locationMissing: 'unavailable'});
    }
  });
}
