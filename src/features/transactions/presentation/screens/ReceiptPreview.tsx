import React, {useCallback, useEffect, useState} from 'react';
import {Image, NativeModules} from 'react-native';
import RNFS from 'react-native-fs';
import Share from 'react-native-share';

import {Button, Text} from '@components/ui';
import {ENV} from '@config/env';
import type {EntryDetail} from '@features/transactions/domain/entities';
import {useAuthStore} from '@store/auth.store';
import {useT} from '@/i18n';

const folder = RNFS.CachesDirectoryPath + '/private-receipts';
const purge = async () => {try {await RNFS.unlink(folder);} catch { /* No previous downloads. */ }};
let generation = 0;
let cleanup = purge(); // also clear files left by a terminated process
useAuthStore.subscribe((next, prev) => {
  if (next.token !== prev.token || next.business?.id !== prev.business?.id) {
    generation += 1;
    cleanup = cleanup.then(purge);
  }
});

const formats: Record<string, string> = {jpg: 'jpeg', jpeg: 'jpeg', png: 'png', webp: 'webp', heic: 'heic'};
const objectPath = /^(?:https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?)?\/uploads\/([a-f0-9]{32}\.(jpg|jpeg|png|pdf|webp|heic))$/;
const origin = ENV.apiBaseUrl.replace(/\/$/, '');

export function ReceiptPreview({entry}: {entry: EntryDetail}) {
  const t = useT();
  const token = useAuthStore(s => s.token);
  const business = useAuthStore(s => s.business?.id);
  const [initial] = useState({token, business, generation});
  const local = entry.syncStatus && entry.syncStatus !== 'synced' && /^(file|content|ph):\/\//.test(entry.attachmentUri ?? '')
    ? entry.attachmentUri : undefined;
  // The old hostname is data only. Only an opaque key reaches the native reader.
  const match = objectPath.exec(entry.attachmentUrl ?? '');
  const name = match?.[1];
  const ext = match?.[2];
  const pdf = local ? /\.pdf$/i.test(local) : ext === 'pdf';
  const [photo, setPhoto] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = initial.generation === generation && token && business && token === initial.token && business === initial.business;
  const current = useCallback(() => initial.generation === generation && useAuthStore.getState().token === token &&
    useAuthStore.getState().business?.id === business, [token, business, initial]);

  const read = useCallback(async (): Promise<string> => {
    if (!active || !current() || !name || !/^https:\/\/[a-zA-Z0-9.-]+(:\d+)?$/.test(origin)) {
      throw new Error(t('errors.notFound'));
    }
    const result = await NativeModules.PrivateReceipt.read(origin, name, token, business);
    if (!current()) {throw new Error(t('errors.sessionExpired'));}
    if (result.status === 401) {useAuthStore.getState().sessionExpired();}
    if (result.status === 403 && result.revoked) {useAuthStore.getState().accessRevoked();}
    if (result.status !== 200 || !result.data) {throw new Error(t('errors.notFound'));}
    return result.data;
  }, [active, current, name, token, business, t]);

  useEffect(() => {
    let live = true;
    if (!local && !pdf && active && ext) {
      read().then(data => {
        if (live && current()) {setPhoto('data:image/' + formats[ext] + ';base64,' + data);}
      }).catch(() => {if (live) {setFailed(true);}});
    }
    return () => {live = false;};
  }, [local, pdf, active, ext, read, current]);

  const open = async () => {
    setBusy(true);
    let path: string | undefined;
    try {
      if (local) {
        await Share.open({url: local, type: 'application/pdf', failOnCancel: false});
      } else {
        const data = await read();
        await cleanup;
        await RNFS.mkdir(folder);
        if (!current()) {return;}
        path = folder + '/' + Date.now() + '.pdf';
        await RNFS.writeFile(path, data, 'base64');
        if (!current()) {return;}
        await Share.open({url: 'file://' + path, type: 'application/pdf', failOnCancel: false});
      }
    } catch {
      setFailed(true);
    } finally {
      if (path && !current()) {await RNFS.unlink(path).catch(() => undefined);}
      setBusy(false);
    }
  };
  if (!active || failed || (!local && !name)) {
    return <Text testID="receipt-unavailable">{t('errors.notFound')}</Text>;
  }
  if (pdf) {
    return <Button testID="receipt-open" title={t('txDetail.openFile')} variant="secondary" disabled={busy} onPress={open} />;
  }
  const uri = local ?? photo;
  return uri ? <Image testID="tx-photo" source={{uri}} resizeMode="contain" onError={() => setFailed(true)}
    style={{width: '100%', height: 320}} accessibilityLabel={t('form.attachment')} /> : <Text>{t('common.loading')}</Text>;
}
