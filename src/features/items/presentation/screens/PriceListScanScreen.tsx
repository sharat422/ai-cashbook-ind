import {errorCodes, isErrorWithCode, pick, types} from '@react-native-documents/picker';
import React, {useState} from 'react';
import {ActivityIndicator, Alert, Image, Pressable, View} from 'react-native';
import {launchCamera, launchImageLibrary, type ImagePickerResponse} from 'react-native-image-picker';
import RNFS from 'react-native-fs';

import {TextField} from '@components/form';
import {Button, Screen, Text} from '@components/ui';
import type {PickedFile} from '@features/import/import.remote';
import {priceListRemote} from '@features/items/data/itemImport.remote';
import {DRAFT_FIELDS, draftCsv, flagged, toDraft, type DraftField, type DraftRow} from '@features/items/domain/priceListDraft';
import {ConfidenceBadge} from '@features/receipt-scanner/presentation/components/ConfidenceBadge';
import {normalizeImageType, PHOTO_OPTIONS} from '@features/receipt-scanner/presentation/screens/ReceiptCaptureScreen';
import {useT, type TKey} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {colors} from '@theme/colors';
import {formatINR} from '@utils/currency';

const MAX_PAGES = 10;
const NUMERIC: DraftField[] = ['salePrice', 'purchasePrice', 'gst'];

/**
 * I2: a printed price list (photos of each page, or a PDF) → the server reads
 * every page in one go into ONE draft → the owner checks it here (flagged rows
 * must be looked at; edit anything, drop bad rows) → it goes in through the I1
 * import (the same review of new / update / unchanged, the same rules).
 */
export function PriceListScanScreen({navigation}: AppScreenProps<'PriceListScan'>): React.JSX.Element {
  const t = useT();
  const [pages, setPages] = useState<PickedFile[]>([]);
  const [rows, setRows] = useState<DraftRow[] | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'read' | 'continue' | null>(null);

  const add = (more: PickedFile[]) => setPages(ps => [...ps, ...more].slice(0, MAX_PAGES));
  const onPhotos = (res: ImagePickerResponse) => {
    if (res.didCancel) return;
    if (res.errorCode) {
      Alert.alert(t('receipt.couldNotGetImage'), res.errorMessage ?? res.errorCode);
      return;
    }
    add((res.assets ?? []).filter(a => a.uri).map((a, i) => ({uri: a.uri!,
      name: a.fileName ?? `page_${Date.now()}_${i}.jpg`, type: normalizeImageType(a.type)})));
  };
  const addPdf = async () => {
    try {
      const picked = await pick({type: [types.pdf, types.images], allowMultiSelection: true});
      add(picked.map(p => ({uri: p.uri, name: p.name ?? 'price-list.pdf', type: p.type ?? 'application/pdf'})));
    } catch (err) {
      if (!(isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED)) Alert.alert(t('priceList.failed'),
        err instanceof Error ? err.message : '');
    }
  };

  const read = async () => {
    setBusy('read');
    try {
      const res = await priceListRemote.scan(pages);
      if (!res.rows.length) {
        Alert.alert(t('priceList.failed'), t('priceList.nothingRead'));
        return;
      }
      const draft = toDraft(res.rows);
      setRows(draft);
      setOpen(new Set(draft.filter(r => !r.checked).map(r => r.key))); // flagged rows open, to be checked
    } catch (err) {
      Alert.alert(t('priceList.failed'), err instanceof Error ? err.message : t('common.tryAgainMsg'));
    } finally {
      setBusy(null);
    }
  };

  const change = (key: string, field: DraftField, value: string) =>
    setRows(rs => rs?.map(r => (r.key === key
      ? {...r, [field]: NUMERIC.includes(field) ? value.replace(/[^\d.]/g, '') : value, checked: true} : r)) ?? rs);
  const looksRight = (key: string) => setRows(rs => rs?.map(r => (r.key === key ? {...r, checked: true} : r)) ?? rs);
  const drop = (key: string) => setRows(rs => rs?.filter(r => r.key !== key) ?? rs);
  const toggle = (key: string) => setOpen(s => {
    const next = new Set(s);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  const unchecked = rows?.filter(r => !r.checked).length ?? 0;
  const goImport = async () => {
    if (!rows) return;
    setBusy('continue');
    try {
      const path = `${RNFS.CachesDirectoryPath}/price-list-${Date.now()}.csv`;
      await RNFS.writeFile(path, `﻿${draftCsv(rows)}`, 'utf8');
      // The I1 import: its own review (new / update / unchanged / problems), then import.
      navigation.popTo('ItemImport', {file: {uri: `file://${path}`, name: 'price-list.csv', type: 'text/csv'}});
    } catch (err) {
      Alert.alert(t('priceList.failed'), err instanceof Error ? err.message : '');
    } finally {
      setBusy(null);
    }
  };

  if (busy === 'read') {
    return (
      <Screen>
        <View testID="price-reading" className="items-center py-16" style={{gap: 12}}>
          <ActivityIndicator color={colors.primary} />
          <Text className="text-center text-sm">{t('priceList.reading', {count: pages.length})}</Text>
        </View>
      </Screen>
    );
  }

  if (!rows) {
    return (
      <Screen>
        <View className="py-6">
          <Text variant="title">{t('priceList.title')}</Text>
          <Text variant="subtitle" className="mt-1">{t('priceList.subtitle', {max: MAX_PAGES})}</Text>
          <View className="mt-5" style={{gap: 10}}>
            <Button testID="price-camera" title={t('priceList.takePhoto')} disabled={pages.length >= MAX_PAGES}
              onPress={() => launchCamera({...PHOTO_OPTIONS, saveToPhotos: false}, onPhotos)} />
            <Button testID="price-gallery" title={t('priceList.fromGallery')} variant="secondary"
              disabled={pages.length >= MAX_PAGES}
              onPress={() => launchImageLibrary({...PHOTO_OPTIONS, selectionLimit: MAX_PAGES - pages.length}, onPhotos)} />
            <Button testID="price-pdf" title={t('priceList.pickPdf')} variant="secondary"
              disabled={pages.length >= MAX_PAGES} onPress={addPdf} />
          </View>
          {pages.length ? (
            <View className="mt-5" style={{gap: 8}}>
              <Text variant="label">{t('priceList.pages', {count: pages.length})}</Text>
              {pages.map((p, i) => (
                <View key={`${p.uri}-${i}`} testID={`price-page-${i}`}
                  className="flex-row items-center rounded-xl border border-border bg-white p-2" style={{gap: 10}}>
                  {p.type.startsWith('image/') ? (
                    <Image source={{uri: p.uri}} className="h-14 w-11 rounded-md" resizeMode="cover" />
                  ) : <Text className="text-2xl">📄</Text>}
                  <Text className="flex-1 text-sm">{t('priceList.page', {n: i + 1, name: p.name})}</Text>
                  <Pressable accessibilityLabel={t('priceList.removePage')}
                    onPress={() => setPages(ps => ps.filter((_, j) => j !== i))}>
                    <Text className="text-lg text-slate-400">✕</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}
          <Button testID="price-read" title={t('priceList.read')} className="mt-6" disabled={!pages.length}
            onPress={() => void read()} />
          <Text variant="caption" className="mt-2">{t('priceList.readHint')}</Text>
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <View className="py-6">
        <Text variant="title">{t('priceList.reviewTitle')}</Text>
        <Text testID="price-summary" variant="subtitle" className="mt-1">
          {t('priceList.summary', {count: rows.length, check: unchecked})}
        </Text>
        {rows.some(r => r.fromMrp) ? <Text variant="caption" className="mt-2">{t('priceList.mrpNote')}</Text> : null}

        <View className="mt-4" style={{gap: 10}}>
          {rows.map(r => {
            const isFlagged = flagged(r.confidence, r.unsure);
            return (
              <View key={r.key} testID={`price-row-${r.key}`}
                className={`rounded-2xl border p-3 ${!r.checked ? 'border-amber-400 bg-amber-50' : 'border-border bg-white'}`}
                style={{gap: 6}}>
                <View className="flex-row items-center" style={{gap: 8}}>
                  <Text className="flex-1 text-sm font-semibold text-slate-900">{r.name || '—'}</Text>
                  <ConfidenceBadge confidence={r.confidence} />
                  <Pressable testID={`price-drop-${r.key}`} accessibilityLabel={t('priceList.drop')} onPress={() => drop(r.key)}>
                    <Text className="text-lg text-slate-400">✕</Text>
                  </Pressable>
                </View>
                <Text variant="caption">
                  {[r.salePrice ? t('priceList.sale', {amount: formatINR(Number(r.salePrice))}) : t('priceList.noPrice'),
                    r.mrp !== null ? t('priceList.mrp', {amount: formatINR(r.mrp)}) : '',
                    r.unit, r.gst ? `GST ${r.gst}%` : ''].filter(Boolean).join(' · ')}
                </Text>
                {!r.checked ? (
                  <Text className="text-xs font-semibold text-amber-800">
                    {r.unsure.length
                      ? t('priceList.checkFields', {fields: r.unsure.map(f => t(`priceList.field.${f}` as TKey)).join(', ')})
                      : t('priceList.checkRow')}
                  </Text>
                ) : null}
                {open.has(r.key) ? (
                  <View style={{gap: 6}}>
                    {DRAFT_FIELDS.map(f => (
                      <View key={f}>
                        <Text variant="caption" className={r.unsure.includes(f) ? 'font-semibold text-amber-800' : ''}>
                          {t(`priceList.field.${f}` as TKey)}
                        </Text>
                        <TextField testID={`price-${f}-${r.key}`} value={r[f]} onChangeText={v => change(r.key, f, v)}
                          keyboardType={NUMERIC.includes(f) ? 'decimal-pad' : 'default'} />
                      </View>
                    ))}
                  </View>
                ) : null}
                <View className="flex-row" style={{gap: 8}}>
                  {!r.checked ? (
                    <Button testID={`price-ok-${r.key}`} title={t('priceList.looksRight')} variant="secondary"
                      className="flex-1" onPress={() => looksRight(r.key)} />
                  ) : null}
                  <Button testID={`price-edit-${r.key}`} title={t(open.has(r.key) ? 'priceList.close' : 'priceList.edit')}
                    variant="ghost" className="flex-1" onPress={() => toggle(r.key)} />
                </View>
                {isFlagged && r.checked ? <Text variant="caption">{t('priceList.checked')}</Text> : null}
              </View>
            );
          })}
        </View>

        <Button testID="price-continue" title={t('priceList.continue', {count: rows.length})} className="mt-6"
          disabled={!rows.length || unchecked > 0 || busy !== null} loading={busy === 'continue'}
          onPress={() => void goImport()} />
        <Text variant="caption" className="mt-2">
          {unchecked > 0 ? t('priceList.checkFirst', {count: unchecked}) : t('priceList.continueHint')}
        </Text>
      </View>
    </Screen>
  );
}
