import {useEffect, useState} from 'react';
import {Linking} from 'react-native';

import type {PickedFile} from '@features/import/import.remote';
import {navigationRef} from '@navigation/navigationRef';
import {useAuthStatus} from '@store/auth.store';

const TYPES: Record<string, string> = {
  csv: 'text/csv',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** A spreadsheet opened with Bolcash arrives as a content:// (Android) or
 *  file:// (iOS) link; anything else isn't one. The server reads the content,
 *  so a link with no file name still works. */
export function sharedFile(url: string | null): PickedFile | null {
  if (!url || !/^(content|file):\/\//i.test(url)) return null;
  let last = url.split('?')[0].split('/').pop() ?? '';
  try {
    last = decodeURIComponent(last);
  } catch {
    // a badly encoded name: keep it as it came
  }
  const ext = /\.(csv|xlsx?)$/i.exec(last)?.[1].toLowerCase();
  return {uri: url, name: ext ? last : 'items.xlsx', type: TYPES[ext ?? 'xlsx']};
}

/**
 * I1: a spreadsheet opened with Bolcash (WhatsApp → Open with, Files → Share)
 * goes to the item import — the same screen and server path as a file picked
 * there. It waits until the app is signed in and its screens are up.
 */
export function useSharedFile(navReady: boolean): void {
  const status = useAuthStatus();
  const [pending, setPending] = useState<PickedFile | null>(null);

  useEffect(() => {
    void Linking.getInitialURL().then(url => {
      const f = sharedFile(url);
      if (f) setPending(f);
    });
    const sub = Linking.addEventListener('url', ({url}) => {
      const f = sharedFile(url);
      if (f) setPending(f);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!pending || status !== 'authenticated' || !navReady || !navigationRef.isReady()) return;
    navigationRef.navigate('ItemImport', {file: pending});
    setPending(null);
  }, [pending, status, navReady]);
}
