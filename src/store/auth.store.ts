import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';
import {secureAuthStorage} from '@features/security/data/secureAuthStorage';
import type {BusinessChoice} from '@api/auth.api';
import type {Business, User} from '@features/auth/types';
import {
  DEFAULT_APP_LANGUAGE,
  type AppLanguage,
} from '@features/auth/utils/languagePreference';

/**
 * Where the user is in the authentication lifecycle. Drives which navigator
 * stack is shown by RootNavigator.
 *
 * - `unauthenticated`: needs to log in (Login → OTP).
 * - `choosing-business`: signed in with more than one business: pick one (AC3).
 * - `pending-business`: authenticated but has no business yet (Create Business).
 * - `authenticated`: fully onboarded (Dashboard).
 */
export type AuthStatus =
  | 'unauthenticated'
  | 'choosing-business'
  | 'pending-business'
  | 'authenticated';

interface AuthState {
  /** Set to false while the persisted store rehydrates from disk. */
  hydrated: boolean;
  token: string | null;
  user: User | null;
  business: Business | null;
  /** AC3: after login, every business this person may open, when there's more than one. */
  businessChoices: BusinessChoice[] | null;
  preferredLanguage: AppLanguage;
  /** Prompt 2: the India date (YYYY-MM-DD) of the last OTP login. The session
   *  lasts that day only: the next day asks for an OTP again. */
  lastOtpLoginDate: string | null;
  /** Shown on the login screen: the owner removed access, the server no longer
   *  accepts the session, or it's a new day in India. */
  notice: 'accessRevoked' | 'sessionExpired' | 'newDay' | null;

  // Derived selector kept as a method for ergonomic access in components.
  status: () => AuthStatus;

  // Actions
  setSession: (payload: {token: string; user: User}) => void;
  setBusiness: (business: Business) => void;
  setBusinessChoices: (choices: BusinessChoice[] | null) => void;
  setPreferredLanguage: (language: AppLanguage) => void;
  logout: () => void;
  /** The owner revoked this user's access: sign out now and say why. */
  accessRevoked: () => void;
  /** The server rejected the token (401): log in again. The business stays on
   *  the phone so entries waiting to sync survive and sync after the login, and
   *  the open screen stays under the login (RootNavigator). */
  sessionExpired: (notice?: 'sessionExpired' | 'newDay') => void;
  /** On start and on return to the app: last OTP login not today in India → log in again. */
  checkDay: () => void;
  _setHydrated: (value: boolean) => void;
}

/** Today's date in India (UTC+05:30 all year), whatever the phone's time zone.
 *  Not imported from @utils/date: that module imports this store. */
const todayIST = (): string => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      hydrated: false,
      token: null,
      user: null,
      business: null,
      businessChoices: null,
      preferredLanguage: DEFAULT_APP_LANGUAGE,
      lastOtpLoginDate: null,
      notice: null,

      status: () => {
        const {token, business, businessChoices} = get();
        if (!token) return 'unauthenticated';
        if (!business && (businessChoices?.length ?? 0) > 1) return 'choosing-business';
        if (!business) return 'pending-business';
        return 'authenticated';
      },

      // Only after a verified OTP (useVerifyOtp): the token and today's India date, together.
      // Someone else logging in on this phone doesn't inherit the last person's business.
      setSession: ({token, user}) => set(s => ({token, user, lastOtpLoginDate: todayIST(), notice: null,
        ...(s.user && s.user.id !== user.id ? {business: null, businessChoices: null} : {})})),
      setBusiness: business => set({business, businessChoices: null}),
      setBusinessChoices: businessChoices => set({businessChoices}),
      setPreferredLanguage: language => set({preferredLanguage: language}),
      logout: () =>
        set({
          token: null,
          user: null,
          business: null,
          businessChoices: null,
          lastOtpLoginDate: null,
          // The language stays: the next person on this phone most likely reads it too.
        }),
      accessRevoked: () => set({token: null, user: null, business: null, businessChoices: null,
        lastOtpLoginDate: null, notice: 'accessRevoked'}),
      sessionExpired: (notice = 'sessionExpired') => set({token: null, notice}),
      checkDay: () => {
        const {token, lastOtpLoginDate} = get();
        if (token && lastOtpLoginDate !== todayIST()) set({token: null, notice: 'newDay'});
      },
      _setHydrated: value => set({hydrated: value}),
    }),
    {
      name: 'auth-storage',
      // Keychain/Keystore-backed, not AsyncStorage — the JWT never touches the
      // plaintext file system. Migrates legacy AsyncStorage sessions on first read.
      storage: createJSONStorage(() => secureAuthStorage),
      // The session survives a cold start, an app kill and a phone restart the
      // same India day: reopening the app asks for the PIN or fingerprint
      // (LockGate), never a new OTP. An OTP is asked on a new phone, after Log
      // out, on the next India day (checkDay; the server's 401
      // daily_login_required too), or when the server rejects the token or the
      // owner removes access. The 30-day token is for API calls only.
      partialize: ({token, user, business, businessChoices, preferredLanguage, lastOtpLoginDate}) =>
        ({token, user, business, businessChoices, preferredLanguage, lastOtpLoginDate}),
      // Only these fields come back from storage (an older build's blob may hold
      // just the language, or extra fields): each one falls back to its default.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AuthState>;
        return {
          ...current,
          token: p.token ?? null,
          user: p.user ?? null,
          business: p.business ?? null,
          businessChoices: p.businessChoices ?? null,
          preferredLanguage: p.preferredLanguage ?? current.preferredLanguage,
          lastOtpLoginDate: p.lastOtpLoginDate ?? null,
        };
      },
      onRehydrateStorage: () => state => {
        state?.checkDay(); // before anything shows: yesterday's session asks for an OTP
        state?._setHydrated(true);
      },
    },
  ),
);

/** Convenience hooks to avoid re-rendering on unrelated store changes. */
export const useAuthStatus = (): AuthStatus =>
  useAuthStore(state => state.status());
export const useIsHydrated = (): boolean =>
  useAuthStore(state => state.hydrated);
