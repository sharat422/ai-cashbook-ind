import {NavigationContainer, NavigationIndependentTree} from '@react-navigation/native';
import React, {useEffect, useState} from 'react';
import {AppState, StyleSheet, View} from 'react-native';

import {APP_CONFIG} from '@config/constants';
import {useSyncBusiness} from '@features/auth/hooks';
import {useInviteDeepLink} from '@features/team/presentation/useInviteDeepLink';
import {useSharedFile} from '@features/items/presentation/useSharedFile';
import {BusinessPickerScreen} from '@features/auth/screens/BusinessPickerScreen';
import {SplashScreen} from '@features/auth/screens/SplashScreen';
import {WelcomeScreen} from '@features/onboarding/presentation/screens/WelcomeScreen';
import {useOnboardingStore} from '@features/onboarding/store/onboarding.store';
import {RestoreScreen} from '@features/restore/presentation/screens/RestoreScreen';
import {useRestoreStore} from '@features/restore/store/restore.store';
import {useAuthStatus, useAuthStore, useIsHydrated} from '@store/auth.store';
import {useSessionDataReset} from '@store/sessionReset';
import {AppNavigator} from './AppNavigator';
import {AuthNavigator} from './AuthNavigator';
import {navigationRef} from './navigationRef';
import {OnboardingNavigator} from './OnboardingNavigator';

/**
 * Top-level router. Chooses which stack to render from the persisted auth
 * status, and holds the Splash until the store has rehydrated AND a minimum
 * branding delay has elapsed.
 *
 *   Splash → (no token) Auth        : Login → OTP
 *          → (token, no biz) Onboard: Create Business
 *          → (token + biz) App      : Dashboard
 */
export function RootNavigator(): React.JSX.Element {
  useInviteDeepLink(); // AC2: bolcash://invite/<token> from an email invite
  const [navReady, setNavReady] = useState(false);
  useSharedFile(navReady); // I1: a spreadsheet opened with Bolcash goes to the item import
  const hydrated = useIsHydrated();
  const status = useAuthStatus();
  const onboardingHydrated = useOnboardingStore(s => s.hydrated);
  const seenOnboarding = useOnboardingStore(s => s.seen);
  const markOnboardingSeen = useOnboardingStore(s => s.markSeen);
  const businessId = useAuthStore(s => s.business?.id ?? null);
  const restoreHydrated = useRestoreStore(s => s.hydrated);
  // Subscribe to this business's decision so completing restore re-renders us.
  const restoreDecision = useRestoreStore(s =>
    businessId ? s.decided[businessId] : 'skipped',
  );
  const [minTimeElapsed, setMinTimeElapsed] = useState(false);

  // Prompt 2: back in the app on another India day (open across midnight) → OTP login.
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') useAuthStore.getState().checkDay();
    });
    return () => sub.remove();
  }, []);

  // Reconcile the business for a returning user (token but no cached business).
  useSyncBusiness();
  // Wipe the previous business's local data on logout / account switch.
  useSessionDataReset();

  useEffect(() => {
    const timer = setTimeout(
      () => setMinTimeElapsed(true),
      APP_CONFIG.splashDurationMs,
    );
    return () => clearTimeout(timer);
  }, []);

  // Wait for all persisted stores so returning users don't flash the welcome
  // or miss the restore offer.
  if (!hydrated || !onboardingHydrated || !restoreHydrated || !minTimeElapsed) {
    return <SplashScreen />;
  }

  // Signed out but the business is still on the phone (a new day, or the server
  // ended the session): the app stays where it was, under the OTP login, so an
  // open form is still there after it. Log out and removed access clear the business.
  const reauth = status === 'unauthenticated' && businessId !== null;

  // First-time, signed-out users see the welcome carousel once, before Login.
  if (status === 'unauthenticated' && !reauth && !seenOnboarding) {
    return <WelcomeScreen onDone={markOnboardingSeen} />;
  }

  // AC3: more than one business (a CA serving several owners): pick one first.
  if (status === 'choosing-business') {
    return <BusinessPickerScreen />;
  }

  // Returning user on a fresh device: offer an explicit restore once per account
  // before landing on the app. RestoreScreen records the decision (which flips
  // restoreDecision here), so this renders exactly once per business per device.
  if (
    status === 'authenticated' &&
    businessId &&
    restoreDecision === undefined
  ) {
    return <RestoreScreen onDone={() => undefined} />;
  }

  return (
    <>
      <NavigationContainer ref={navigationRef} onReady={() => setNavReady(true)}>
        {status === 'unauthenticated' && !reauth ? (
          <AuthNavigator />
        ) : status === 'pending-business' ? (
          <OnboardingNavigator />
        ) : (
          <AppNavigator />
        )}
      </NavigationContainer>
      {reauth ? (
        <View testID="reauth" style={StyleSheet.absoluteFill}>
          <NavigationIndependentTree>
            <NavigationContainer>
              <AuthNavigator />
            </NavigationContainer>
          </NavigationIndependentTree>
        </View>
      ) : null}
    </>
  );
}
