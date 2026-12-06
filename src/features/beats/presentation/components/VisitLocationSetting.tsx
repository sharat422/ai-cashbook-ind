import React, {useState} from 'react';
import {Alert} from 'react-native';

import {accountRemote} from '@features/account/data/account.remote';
import {ConsentRow} from '@features/consent/presentation/components/ConsentRow';
import {useT} from '@/i18n';
import {useAuthStore} from '@store/auth.store';

/** W7, owner only: "Record visit location", with who sees it in plain words. Off by default. */
export function VisitLocationSetting(): React.JSX.Element {
  const t = useT();
  const on = useAuthStore(s => !!s.business?.recordVisitLocation);
  const setBusiness = useAuthStore(s => s.setBusiness);
  const [saving, setSaving] = useState(false);
  const toggle = async (next: boolean) => {
    setSaving(true);
    try {
      setBusiness(await accountRemote.updateBusiness({recordVisitLocation: next}));
    } catch (e) {
      Alert.alert(t('form.couldNotSave'), e instanceof Error ? e.message : '');
    } finally {
      setSaving(false);
    }
  };
  return (
    <ConsentRow title={t('visitLoc.setting')} description={t('visitLoc.privacy')} value={on}
      onValueChange={saving ? undefined : next => void toggle(next)} />
  );
}
