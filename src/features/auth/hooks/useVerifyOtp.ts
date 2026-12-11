import {useMutation, useQueryClient} from '@tanstack/react-query';

import {verifyOtp} from '@api/auth.api';
import type {VerifyOtpInput, VerifyOtpResponse} from '@features/auth/types';
import {useAppLockStore} from '@features/security/store/appLock.store';
import {useAuthStore} from '@store/auth.store';

/**
 * Verifies the OTP and, on success, writes the session into the auth store.
 * The store transition (token set, no business yet) moves the user to the
 * "pending-business" stack automatically.
 */
export function useVerifyOtp() {
  const setSession = useAuthStore(state => state.setSession);
  const queryClient = useQueryClient();

  return useMutation<VerifyOtpResponse, Error, VerifyOtpInput>({
    mutationFn: verifyOtp,
    onSuccess: ({token, user}) => {
      setSession({token, user}); // the token and today's India date, in one step
      useAppLockStore.getState().unlock(); // the OTP just proved who this is: no PIN on top
      // A screen kept open under the login (a new day, a 401) reloads what failed meanwhile.
      void queryClient.invalidateQueries();
    },
  });
}
