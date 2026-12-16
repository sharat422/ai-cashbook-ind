import {keeps12Percent} from '@features/gst/domain/gst';
import React, {useState} from 'react';
import {Alert, View} from 'react-native';

import {FilterChip} from '@components/filters';
import {AmountInput, FormField, TextField} from '@components/form';
import {Button, Screen, SegmentedControl, Select, Text} from '@components/ui';
import {
  GST_RATES,
  ITEM_UNITS,
  type ItemDraft,
  type ItemType,
} from '@features/items/domain/entities';
import {useItemMutations} from '@features/items/presentation/hooks/useItems';
import {ItemStockCard} from '@features/stock/presentation/ItemStockCard';
import {useT} from '@/i18n';
import type {AppScreenProps} from '@navigation/types';

export function ItemFormScreen({
  navigation,
  route,
}: AppScreenProps<'ItemForm'>): React.JSX.Element {
  const t = useT();
  const editing = route.params?.item;
  const {create, update, remove} = useItemMutations();

  const TYPE_OPTIONS = [
    {label: t('items.product'), value: 'product' as ItemType},
    {label: t('items.service'), value: 'service' as ItemType},
  ];
  const STOCK_OPTIONS = [
    {label: t('common.on'), value: true},
    {label: t('common.off'), value: false},
  ];

  const [name, setName] = useState(editing?.name ?? '');
  const [code, setCode] = useState(editing?.code ?? '');
  const [type, setType] = useState<ItemType>(editing?.type ?? 'product');
  const [salePrice, setSalePrice] = useState<number>(
    editing?.salePrice ?? NaN,
  );
  const [purchasePrice, setPurchasePrice] = useState<number>(
    editing?.purchasePrice ?? NaN,
  );
  const [unit, setUnit] = useState<string | null>(editing?.unit ?? null);
  const [hsnSac, setHsnSac] = useState(editing?.hsnSac ?? '');
  const [gstRate, setGstRate] = useState<number>(editing?.gstRate ?? 0);
  const [trackStock, setTrackStock] = useState(editing?.trackStock ?? false);
  const [perishable, setPerishable] = useState(editing?.perishable ?? false);
  const [stockQty, setStockQty] = useState(''); // opening stock, create only
  const [threshold, setThreshold] = useState(
    editing?.lowStockThreshold == null ? '' : String(editing.lowStockThreshold),
  );
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<'name' | 'price' | null>(null);
  const clearError = () => {
    if (error) {
      setError(null);
      setErrorField(null);
    }
  };

  const onSave = () => {
    if (!name.trim()) {
      setError(t('items.errName'));
      setErrorField('name');
      return;
    }
    if (Number.isNaN(salePrice) || salePrice < 0) {
      setError(t('items.errPrice'));
      setErrorField('price');
      return;
    }
    const draft: ItemDraft = {
      name: name.trim(),
      code: code.trim() || null,
      type,
      salePrice,
      purchasePrice: Number.isNaN(purchasePrice) ? 0 : purchasePrice,
      unit,
      hsnSac: hsnSac.trim() || null,
      gstRate,
      trackStock,
      stockQty: trackStock && !editing ? Number(stockQty) || 0 : 0,
      lowStockThreshold: trackStock && threshold.trim() ? Number(threshold) : null,
      perishable: trackStock && perishable,
    };

    const onSuccess = () => navigation.goBack();
    const onError = (e: unknown) =>
      Alert.alert(
        t('form.couldNotSave'),
        e instanceof Error ? e.message : t('ai.tryAgain'),
      );

    if (editing) {
      update.mutate({id: editing.id, draft}, {onSuccess, onError});
    } else {
      create.mutate(draft, {onSuccess, onError});
    }
  };

  const onDelete = () => {
    if (!editing) return;
    Alert.alert(
      t('items.deleteTitle'),
      t('items.deleteMsg', {name: editing.name}),
      [
      {text: t('common.cancel'), style: 'cancel'},
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () =>
          remove.mutate(editing.id, {onSuccess: () => navigation.goBack()}),
      },
    ]);
  };

  const saving = create.isPending || update.isPending;

  return (
    <Screen>
      <View className="py-6">
        <Text variant="title">
          {editing ? t('items.editTitle') : t('items.newTitle')}
        </Text>

        <View className="mt-6" style={{gap: 18}}>
          <FormField
            label={t('items.name')}
            required
            error={errorField === 'name' ? error : null}>
            <TextField
              placeholder={t('items.namePlaceholder')}
              value={name}
              onChangeText={v => {
                setName(v);
                clearError();
              }}
              maxLength={120}
            />
          </FormField>

          <FormField label={t('items.code')} hint={t('items.codeHint')}>
            <TextField value={code} onChangeText={setCode} autoCapitalize="characters" maxLength={40}
              testID="item-code" />
          </FormField>

          <FormField label={t('items.type')}>
            <SegmentedControl value={type} options={TYPE_OPTIONS} onChange={setType} />
          </FormField>

          <FormField
            label={t('items.salePrice')}
            required
            error={errorField === 'price' ? error : null}>
            <AmountInput
              value={salePrice}
              onChange={v => {
                setSalePrice(v);
                clearError();
              }}
            />
          </FormField>

          <FormField label={t('items.purchasePrice')} hint={t('items.purchaseHint')}>
            <AmountInput value={purchasePrice} onChange={setPurchasePrice} />
          </FormField>

          <FormField label={t('items.unit')} hint={t('common.optional')}>
            <Select
              placeholder={t('items.selectUnit')}
              options={ITEM_UNITS as unknown as string[]}
              value={unit}
              onSelect={setUnit}
            />
          </FormField>

          <FormField label={t('items.hsnSac')} hint={t('items.hsnHint')}>
            <TextField
              placeholder={t('items.hsnPlaceholder')}
              value={hsnSac}
              onChangeText={setHsnSac}
              autoCapitalize="characters"
              maxLength={12}
            />
          </FormField>

          <FormField label={t('items.gstRate')}>
            <View className="flex-row flex-wrap" style={{gap: 8}}>
              {(keeps12Percent(hsnSac) ? [0, 5, 12, 18, 40] : GST_RATES).map(r => (
                <FilterChip
                  key={r}
                  label={`${r}%`}
                  selected={gstRate === r}
                  onPress={() => setGstRate(r)}
                />
              ))}
            </View>
          </FormField>

          <FormField label={t('items.trackStock')}>
            <SegmentedControl
              value={trackStock}
              options={STOCK_OPTIONS}
              onChange={setTrackStock}
            />
          </FormField>

          {trackStock && !editing ? (
            <FormField label={t('items.openingStock')} hint={t('items.openingStockHint')}>
              <TextField
                value={stockQty}
                onChangeText={v => setStockQty(v.replace(/[^\d.]/g, ''))}
                keyboardType="decimal-pad"
                placeholder="0"
              />
            </FormField>
          ) : null}
          {/* Stock in / out and the item's movements, right here (and on 📦 Stock). */}
          {editing?.trackStock && type === 'product' ? (
            <ItemStockCard itemId={editing.id}
              onHistory={() => navigation.navigate('StockHistory', {itemId: editing.id, name: editing.name})} />
          ) : null}
          {trackStock ? (
            <FormField label={t('items.perishable')} hint={t('items.perishableHint')}>
              <SegmentedControl value={perishable} options={STOCK_OPTIONS} onChange={setPerishable} />
            </FormField>
          ) : null}
          {trackStock ? (
            <FormField label={t('items.lowStockThreshold')} hint={t('items.lowStockHint')}>
              <TextField
                value={threshold}
                onChangeText={v => setThreshold(v.replace(/[^\d.]/g, ''))}
                keyboardType="decimal-pad"
                placeholder="10"
              />
            </FormField>
          ) : null}
        </View>

        <Button
          title={editing ? t('items.saveChanges') : t('items.addItem')}
          className="mt-8"
          loading={saving}
          onPress={onSave}
        />
        {editing ? (
          <Button
            title={t('items.deleteItem')}
            variant="ghost"
            className="mt-2"
            onPress={onDelete}
          />
        ) : (
          <Button
            title={t('common.cancel')}
            variant="ghost"
            className="mt-2"
            onPress={() => navigation.goBack()}
          />
        )}
      </View>
    </Screen>
  );
}
