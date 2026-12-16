/**
 * Prompts 1 and 2: the session lives in the Keychain/Keystore, so a cold start,
 * an app kill or a phone restart the same India day never asks for an OTP — the
 * PIN/fingerprint lock is the unlock within the day. An OTP is asked again after
 * Log out, on the next India day (whatever the phone's time zone), when the owner
 * removes access, or when the server rejects the token (401).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Keychain from 'react-native-keychain';

import {apiRequest} from '@api/client';
import {useAppLockStore} from '@features/security/store/appLock.store';
import {useAuthStore} from '@store/auth.store';

const AUTH_SERVICE = 'smartcashbook.auth';
const ravi = {id: 'u1', mobile: '9876543210'} as never;
const shop = {id: 'b1', businessName: 'Gupta Traders', role: 'owner'} as never;

/** The process dies (it writes nothing more) and the app is opened again. */
async function coldStart(): Promise<void> {
  const write = Keychain.setGenericPassword as unknown as jest.Mock;
  const keep = write.getMockImplementation();
  write.mockImplementation(async () => false);
  useAuthStore.setState({token: null, user: null, business: null, businessChoices: null, hydrated: false, notice: null});
  useAppLockStore.setState({locked: false});
  write.mockImplementation(keep);
  await useAuthStore.persist.rehydrate();
  await useAppLockStore.persist.rehydrate();
}

const stored = async () => {
  const creds = await Keychain.getGenericPassword({service: AUTH_SERVICE});
  return creds ? JSON.parse(creds.password).state : null;
};

/** Set the phone's clock (only Date is faked; promises and timers run as usual). */
const at = (iso: string) => jest.setSystemTime(new Date(iso));

beforeEach(async () => {
  jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'setTimeout', 'setInterval',
    'clearTimeout', 'clearInterval', 'clearImmediate']});
  at('2026-12-10T03:00:00Z'); // 08:30 in India
  await Keychain.resetGenericPassword({service: AUTH_SERVICE});
  await AsyncStorage.clear();
  useAuthStore.setState({token: null, user: null, business: null, businessChoices: null, notice: null,
    lastOtpLoginDate: null});
});

afterEach(() => jest.useRealTimers());

test('five cold starts in a day: no SMS code asked, the PIN lock each time', async () => {
  useAuthStore.getState().setSession({token: 'jwt-30-days', user: ravi});
  useAuthStore.getState().setBusiness(shop);
  await useAppLockStore.getState().setPin('2468');
  // In the Keychain (not AsyncStorage): the token, the person, the business and the India date.
  expect(await stored()).toMatchObject({token: 'jwt-30-days', user: ravi, business: shop,
    lastOtpLoginDate: '2026-12-10'});
  expect(await AsyncStorage.getItem('auth-storage')).toBeNull();

  for (let i = 0; i < 5; i++) {
    at(`2026-12-10T${10 + i}:00:00Z`); // through the day, up to 20:30 in India
    await coldStart();
    expect(useAuthStore.getState().status()).toBe('authenticated'); // straight in: no Login / OTP screen
    expect(useAuthStore.getState().token).toBe('jwt-30-days');
    expect(useAppLockStore.getState().locked).toBe(true); // …behind the PIN / fingerprint
  }
});

test('Log out: the next start asks for a code', async () => {
  useAuthStore.getState().setSession({token: 'jwt', user: ravi});
  useAuthStore.getState().setBusiness(shop);
  useAuthStore.getState().logout();
  await coldStart();
  expect(useAuthStore.getState().status()).toBe('unauthenticated'); // the same day, still an OTP
  expect(await stored()).toMatchObject({token: null, user: null, business: null, lastOtpLoginDate: null});
});

test('a new phone (nothing saved on it): the first open is the OTP login, not the PIN', async () => {
  await coldStart();
  expect(useAuthStore.getState().status()).toBe('unauthenticated');
  expect(useAuthStore.getState().token).toBeNull();
});

test('the next India day: the first open asks for an OTP; the business and open work stay', async () => {
  useAuthStore.getState().setSession({token: 'jwt-30-days', user: ravi});
  useAuthStore.getState().setBusiness(shop);
  at('2026-12-10T18:29:00Z'); // 23:59 in India: still today
  await coldStart();
  expect(useAuthStore.getState().status()).toBe('authenticated');

  at('2026-12-10T18:31:00Z'); // 00:01 in India: the 30-day token is fine, the day isn't
  await coldStart();
  expect(useAuthStore.getState()).toMatchObject({token: null, notice: 'newDay', business: shop, user: ravi});
  expect((await stored()).token).toBeNull(); // a second restart doesn't bring it back

  useAuthStore.getState().setSession({token: 'jwt-day-2', user: ravi}); // the OTP
  expect(useAuthStore.getState().lastOtpLoginDate).toBe('2026-12-11');
  for (const t of ['2026-12-11T04:00:00Z', '2026-12-11T12:00:00Z']) {
    at(t);
    await coldStart();
    expect(useAuthStore.getState().status()).toBe('authenticated');
  }
});

test('the India date decides, not the phone or the server clock (a phone in the USA)', () => {
  at('2026-12-10T18:00:00Z'); // 23:30 in India; 10 Dec in UTC and all over the USA
  useAuthStore.getState().setSession({token: 'jwt', user: ravi});
  expect(useAuthStore.getState().lastOtpLoginDate).toBe('2026-12-10');
  at('2026-12-10T18:45:00Z'); // 00:15 on 11 Dec in India; still 10 Dec in the USA
  useAuthStore.getState().checkDay(); // what a return to the app runs
  expect(useAuthStore.getState()).toMatchObject({token: null, notice: 'newDay'});
});

test('open across midnight: the server says daily_login_required → the OTP login, once, no retry loop', async () => {
  useAuthStore.getState().setSession({token: 'jwt', user: ravi});
  useAuthStore.getState().setBusiness(shop);
  const fetchMock = jest.fn(async () => ({ok: false, status: 401, headers: {get: () => null},
    text: async () => JSON.stringify({code: 'daily_login_required', detail: 'A new day: log in again with an OTP.'})}));
  global.fetch = fetchMock as never;
  await expect(apiRequest('/incomes')).rejects.toMatchObject({status: 401, code: 'daily_login_required'});
  expect(useAuthStore.getState()).toMatchObject({token: null, notice: 'newDay', business: shop});
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('a session saved before the daily rule (no date) asks for an OTP once', async () => {
  await Keychain.setGenericPassword('session', JSON.stringify({state: {token: 'old', user: ravi, business: shop,
    preferredLanguage: 'en'}, version: 0}), {service: AUTH_SERVICE});
  await coldStart();
  expect(useAuthStore.getState()).toMatchObject({token: null, notice: 'newDay', business: shop});
});

test('the server rejects the token (401): log in again, the business and its waiting entries stay', async () => {
  useAuthStore.getState().setSession({token: 'old-jwt', user: ravi});
  useAuthStore.getState().setBusiness(shop);
  global.fetch = jest.fn(async () => ({ok: false, status: 401, headers: {get: () => null},
    text: async () => JSON.stringify({code: 'not_signed_in', detail: 'Session expired'})})) as never;
  await expect(apiRequest('/incomes')).rejects.toMatchObject({status: 401});
  expect(useAuthStore.getState()).toMatchObject({token: null, notice: 'sessionExpired', business: shop});
  expect(useAuthStore.getState().status()).toBe('unauthenticated');
  await coldStart();
  expect(useAuthStore.getState().status()).toBe('unauthenticated'); // stays signed out after a restart

  // The same person logs in again: their business (and its waiting entries) carry on.
  useAuthStore.getState().setSession({token: 'new-jwt', user: ravi});
  expect(useAuthStore.getState()).toMatchObject({business: shop, notice: null});
  expect(useAuthStore.getState().status()).toBe('authenticated');
});

test('someone else logging in on this phone does not inherit the last business', () => {
  useAuthStore.getState().setSession({token: 'a', user: ravi});
  useAuthStore.getState().setBusiness(shop);
  useAuthStore.getState().sessionExpired();
  useAuthStore.getState().setSession({token: 'b', user: {id: 'u2', mobile: '9000000000'} as never});
  expect(useAuthStore.getState().business).toBeNull();
  expect(useAuthStore.getState().status()).toBe('pending-business');
});

test('a session saved by an older build (language only) starts logged out, keeping the language', async () => {
  await Keychain.setGenericPassword('session', JSON.stringify({state: {preferredLanguage: 'te'}, version: 0}),
    {service: AUTH_SERVICE});
  await coldStart();
  expect(useAuthStore.getState()).toMatchObject({token: null, preferredLanguage: 'te'});
});
