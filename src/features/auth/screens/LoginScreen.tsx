import React, {useState} from 'react';
import {Alert} from 'react-native';

import {Button, Input, Text} from '@components/ui';
import {AuthShell} from '@features/auth/components/AuthShell';
import {LanguageToggle} from '@features/auth/components/LanguageToggle';
import {useRequestOtp} from '@features/auth/hooks';
import {useAuthStore} from '@store/auth.store';
import {useT} from '@/i18n';
import type {AuthScreenProps} from '@navigation/types';
import {onlyDigits, validateMobile} from '@utils/validation';

/** Step 1: collect + validate the mobile number, then request an OTP. */
export function LoginScreen({
  navigation,
}: AuthScreenProps<'Login'>): React.JSX.Element {
  const t = useT();
  const notice = useAuthStore(st => st.notice);
  // Logging in again (a new day, or the session ended): the number is already known.
  const [mobile, setMobile] = useState(() => useAuthStore.getState().user?.mobile ?? '');
  const [error, setError] = useState<string | null>(null);
  const requestOtp = useRequestOtp();

  const onContinue = () => {
    const validationError = validateMobile(mobile);
    setError(validationError);
    if (validationError) return;

    requestOtp.mutate(
      {mobile},
      {
        onSuccess: ({verificationId}) => {
          navigation.navigate('Otp', {verificationId, mobile});
        },
        onError: err => {
          Alert.alert(t('auth.login.otpError'), err.message);
        },
      },
    );
  };

  return (
    <AuthShell
      title={t('auth.login.title')}
      subtitle={t('auth.login.subtitle')}
      footer={
        <Text className="text-center text-xs leading-5 text-muted">
          {t('auth.login.agreePrefix')}
          <Text
            className="text-xs font-semibold text-primary"
            onPress={() => navigation.navigate('LegalDoc', {doc: 'terms'})}>
            {t('auth.terms')}
          </Text>
          {t('auth.login.and')}
          <Text
            className="text-xs font-semibold text-primary"
            onPress={() => navigation.navigate('LegalDoc', {doc: 'privacy'})}>
            {t('auth.privacy')}
          </Text>
          .
        </Text>
      }>
      <LanguageToggle />
      {notice === 'accessRevoked' ? (
        <Text testID="access-revoked" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {t('access.revokedNotice')}
        </Text>
      ) : notice === 'sessionExpired' || notice === 'newDay' ? (
        <Text testID="session-expired" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {t(notice === 'newDay' ? 'auth.newDayNotice' : 'auth.sessionExpiredNotice')}
        </Text>
      ) : null}
      <Input
        label={t('auth.login.mobileLabel')}
        prefix="+91"
        placeholder={t('auth.login.mobilePlaceholder')}
        keyboardType="number-pad"
        maxLength={10}
        value={mobile}
        onChangeText={text => {
          setMobile(onlyDigits(text));
          if (error) setError(null);
        }}
        error={error}
        returnKeyType="done"
        onSubmitEditing={onContinue}
      />

      <Button
        title={t('auth.login.continue')}
        className="mt-5"
        loading={requestOtp.isPending}
        onPress={onContinue}
      />
    </AuthShell>
  );
}
