import {errorCodes, isErrorWithCode, pick, types} from '@react-native-documents/picker';
import {useQueryClient} from '@tanstack/react-query';
import React, {useEffect, useState} from 'react';
import {ActivityIndicator, Alert, View} from 'react-native';

import {downloadAndShare} from '@api/download';
import {Button, Screen, Select, Text} from '@components/ui';
import {ConsentRow} from '@features/consent/presentation/components/ConsentRow';
import type {PickedFile} from '@features/import/import.remote';
import {column} from '@features/import/presentation/KhataImportScreen';
import {formatQty} from '@features/stock/domain/qty';
import {useT, type TKey} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';
import {colors} from '@theme/colors';
import {formatINR} from '@utils/currency';
import {
  ITEM_FIELDS,
  TEMPLATE_PATH,
  itemImportRemote,
  type ImportIssue,
  type ImportRow,
  type ItemField,
  type ItemImportPreview,
  type ItemImportResult,
  type ItemMapping,
} from '../../data/itemImport.remote';

const LIST = 100;
const NONE = 'none';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * I1: the item master from Excel/CSV. Pick a file (or open one with Bolcash
 * from WhatsApp — it arrives here as `route.params.file`), check the columns
 * on one screen, see each row as new / update / unchanged or why it can't be
 * imported (nothing saved yet), then import. The server does the work.
 */
export function ItemImportScreen({navigation, route}: AppScreenProps<'ItemImport'>): React.JSX.Element {
  const t = useT();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<PickedFile | null>(null);
  const [preview, setPreview] = useState<ItemImportPreview | null>(null);
  const [resetStock, setResetStock] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [result, setResult] = useState<ItemImportResult | null>(null);

  const fail = (err: unknown) =>
    Alert.alert(t('itemImport.failedTitle'), err instanceof Error ? err.message : t('common.tryAgainMsg'));

  const runPreview = async (f: PickedFile, mapping?: ItemMapping, reset = resetStock) => {
    setBusy('preview');
    try {
      setPreview(await itemImportRemote.preview(f, mapping, reset));
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };
  const start = (f: PickedFile) => {
    setFile(f);
    setPreview(null);
    setResult(null);
    setResetStock(false);
    void runPreview(f, undefined, false);
  };

  const shared = route.params?.file;
  useEffect(() => {
    if (shared) start(shared); // opened with Bolcash: the same steps as a picked file
  }, [shared]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPick = async () => {
    try {
      const [picked] = await pick({type: [types.allFiles]}); // the server checks the content
      start({uri: picked.uri, name: picked.name ?? 'items.xlsx', type: picked.type ?? XLSX});
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
      fail(err);
    }
  };

  const remap = (field: ItemField, value: string) => {
    if (file && preview) void runPreview(file, {...preview.mapping, [field]: value === NONE ? null : Number(value)});
  };
  const toggleReset = (next: boolean) => {
    setResetStock(next);
    if (file && preview) void runPreview(file, preview.mapping, next);
  };

  const toImport = preview ? preview.counts.new + preview.counts.update : 0;
  const doImport = async () => {
    if (!file || !preview) return;
    setBusy('import');
    try {
      setResult(await itemImportRemote.run(file, preview.mapping, resetStock));
      setPreview(null);
      await queryClient.invalidateQueries(); // the catalogue, stock and anything showing items
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };
  const onImport = () =>
    preview && Alert.alert(
      t('itemImport.confirmTitle', {count: toImport}),
      t('itemImport.confirmMsg', {new: preview.counts.new, update: preview.counts.update, failed: preview.counts.failed}),
      [{text: t('common.cancel'), style: 'cancel'}, {text: t('itemImport.confirmYes'), onPress: () => void doImport()}],
    );

  const fieldLabel = (f: string) => t(`itemImport.field.${f}` as TKey);
  const value = (f: ItemField, v: ImportRow['changes'][number]['to']) =>
    v === null || v === '' ? '—'
      : f === 'salePrice' || f === 'purchasePrice' ? formatINR(Number(v))
        : f === 'gst' ? `${v}%`
          : f === 'trackStock' ? t(v ? 'common.on' : 'common.off')
            : String(v);
  const issueText = (i: ImportIssue) => t('itemImport.problemRow', {row: i.row, name: i.name || '—',
    reason: t(`itemImport.reason.${i.reason}` as TKey, {rate: i.rate ?? '', rows: i.rows ?? '', code: i.code ?? '',
      value: i.value ?? '', field: i.field ? fieldLabel(i.field) : ''})});
  const rowText = (r: ImportRow) => {
    const stock = r.stock === 'opening' ? t('itemImport.openingNew', {qty: formatQty(r.opening ?? '0', r.unit)})
      : r.stock === 'reset' ? t('itemImport.openingReset', {qty: formatQty(r.opening ?? '0', r.unit)})
        : r.stock === 'ignored' ? t('itemImport.openingIgnored') : '';
    const changes = r.changes.map(c => `${fieldLabel(c.field)} ${value(c.field, c.from)} → ${value(c.field, c.to)}`);
    return [t('itemImport.rowLine', {row: r.row, name: r.name, status: t(`itemImport.status.${r.status}` as TKey)}),
      ...changes, stock].filter(Boolean).join(' · ');
  };

  const options = preview ? [NONE, ...preview.headers.map((_h, i) => String(i))] : [NONE];
  const optionLabel = (v: string) => {
    if (v === NONE) return t('itemImport.notInFile');
    const i = Number(v);
    const sample = preview?.sample[i];
    return `${column(i)}: ${preview?.headers[i] || '—'}${sample ? ` (${sample})` : ''}`;
  };

  if (result) {
    return (
      <Screen>
        <View className="py-6">
          <Text variant="title">{t('itemImport.doneTitle')}</Text>
          <View testID="import-result" className="mt-5 rounded-2xl bg-green-50 p-4" style={{gap: 4}}>
            <Text className="text-sm font-semibold">{t('itemImport.created', {count: result.created})}</Text>
            <Text className="text-sm">{t('itemImport.updated', {count: result.updated})}</Text>
            <Text className="text-sm">{t('itemImport.skipped', {count: result.skipped})}</Text>
            <Text className={`text-sm ${result.failed ? 'font-semibold text-danger' : ''}`}>
              {t('itemImport.failed', {count: result.failed})}
            </Text>
          </View>
          {result.issues.length ? (
            <Detail testID="result-issues" title={t('itemImport.problemsHeading')} lines={result.issues.map(issueText)} />
          ) : null}
          <Button title={t('itemImport.done')} className="mt-6" onPress={() => navigation.goBack()} />
          <Button title={t('itemImport.another')} variant="ghost" className="mt-2"
            onPress={() => { setResult(null); setFile(null); }} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <View className="py-6">
        <Text variant="title">{t('itemImport.title')}</Text>
        <Text variant="subtitle" className="mt-1">{t('itemImport.subtitle')}</Text>

        <Button testID="item-import-template" title={t('itemImport.template')} variant="secondary" className="mt-5"
          onPress={() => downloadAndShare(TEMPLATE_PATH, 'bolcash_items.xlsx', XLSX).catch(fail)} />
        <Button testID="item-import-pick" title={file ? t('itemImport.pickAnother') : t('itemImport.pick')}
          variant={file ? 'secondary' : 'primary'} className="mt-3"
          loading={busy === 'preview' && !preview} disabled={busy !== null} onPress={onPick} />
        <Button testID="item-import-scan" title={t('itemImport.scan')} variant="ghost" className="mt-1"
          disabled={busy !== null} onPress={() => navigation.navigate('PriceListScan')} />
        <Text variant="caption" className="mt-2">{t('itemImport.limits')}</Text>
        {file ? <Text variant="caption" className="mt-1">{file.name}</Text> : null}

        {preview ? (
          <>
            <Text variant="label" className="mb-1 mt-7">{t('itemImport.mapHeading')}</Text>
            <Text variant="caption" className="mb-3">{t('itemImport.mapHint', {row: preview.headerRow})}</Text>
            {ITEM_FIELDS.map(field => (
              <View key={field} className="mb-3" testID={`item-map-${field}`}>
                <Select
                  label={fieldLabel(field)}
                  value={preview.mapping[field] === null ? NONE : String(preview.mapping[field])}
                  options={options}
                  labelOf={optionLabel}
                  onSelect={v => remap(field, v)}
                  error={preview.missing.includes(field) ? t('itemImport.required') : null}
                />
              </View>
            ))}

            <View testID="item-dry-run" className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-4" style={{gap: 4}}>
              <Text className="text-sm font-bold text-amber-900">{t('itemImport.dryRun')}</Text>
              <Text className="text-sm">{t('itemImport.countNew', {count: preview.counts.new})}</Text>
              <Text className="text-sm">{t('itemImport.countUpdate', {count: preview.counts.update})}</Text>
              <Text className="text-sm">{t('itemImport.countSkip', {count: preview.counts.skip})}</Text>
              <Text className="text-sm">{t('itemImport.countFailed', {count: preview.counts.failed})}</Text>
            </View>

            {preview.openingForExisting > 0 ? (
              <View className="mt-4" testID="item-reset-stock">
                <ConsentRow title={t('itemImport.resetTitle')}
                  description={t('itemImport.resetHint', {count: preview.openingForExisting})}
                  value={resetStock} onValueChange={busy ? undefined : toggleReset} />
              </View>
            ) : null}

            {preview.issues.length ? (
              <Detail testID="item-issues" title={t('itemImport.problemsHeading')}
                lines={preview.issues.slice(0, LIST).map(issueText)} more={preview.issues.length - LIST} />
            ) : null}
            {preview.rows.length ? (
              <Detail testID="item-rows" title={t('itemImport.rowsHeading')}
                lines={preview.rows.slice(0, LIST).map(rowText)} more={preview.rows.length - LIST} />
            ) : null}

            {busy === 'import' ? (
              <View testID="item-importing" className="mt-6 flex-row items-center" style={{gap: 10}}>
                <ActivityIndicator color={colors.primary} />
                <Text className="flex-1 text-sm">{t('itemImport.importing', {count: toImport})}</Text>
              </View>
            ) : null}
            <Button testID="item-import-run" title={t('itemImport.run', {count: toImport})} className="mt-6"
              loading={busy === 'import'} disabled={busy !== null || toImport === 0 || preview.missing.length > 0}
              onPress={onImport} />
          </>
        ) : null}
      </View>
    </Screen>
  );
}

function Detail({title, lines, more = 0, testID}: {title: string; lines: string[]; more?: number; testID?: string}) {
  const t = useT();
  return (
    <View testID={testID} className="mt-4 rounded-xl border border-border bg-white p-3" style={{gap: 2}}>
      <Text className="text-sm font-semibold">{title}</Text>
      {lines.map((l, i) => (
        <Text key={i} variant="caption">{l}</Text>
      ))}
      {more > 0 ? <Text variant="caption">{t('sync.andMore', {count: more})}</Text> : null}
    </View>
  );
}
