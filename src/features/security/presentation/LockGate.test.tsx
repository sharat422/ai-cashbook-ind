import React from 'react';
import {Text} from 'react-native';
import {act, create} from 'react-test-renderer';

import {useAppLockStore} from '@features/security/store/appLock.store';
import {useAuthStore} from '@store/auth.store';
import {LockGate} from './LockGate';

jest.mock('./UnlockScreen', () => ({UnlockScreen: () => 'PIN'}));

/** Prompt 2: the PIN is the unlock within a day; a new day (or Log out) is the OTP alone. */
test('the PIN shows only over a signed-in app', () => {
  useAppLockStore.setState({hydrated: true, enabled: true, locked: true});
  useAuthStore.setState({token: null}); // a new day: signed out, the OTP login is showing
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(<LockGate><Text>app</Text></LockGate>);
  });
  expect(JSON.stringify(tree.toJSON())).not.toContain('PIN');
  act(() => {
    useAuthStore.setState({token: 'jwt'}); // same day, app reopened: the PIN
  });
  expect(JSON.stringify(tree.toJSON())).toContain('PIN');
});
