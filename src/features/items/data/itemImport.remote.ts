import {apiRequest} from '@api/client';
import type {PickedFile} from '@features/import/import.remote';
import type {PriceListRow} from '@features/items/domain/priceListDraft';

/** I1: the columns of an item file, in the order the screen shows them. */
export const ITEM_FIELDS = ['name', 'code', 'type', 'salePrice', 'purchasePrice', 'unit', 'hsn', 'gst', 'opening',
  'trackStock'] as const;
export type ItemField = (typeof ITEM_FIELDS)[number];
export type ItemMapping = Record<ItemField, number | null>;

export interface ImportRow {
  row: number;
  name: string;
  code: string | null;
  status: 'new' | 'update' | 'skip';
  changes: {field: ItemField; from: string | number | boolean | null; to: string | number | boolean | null}[];
  /** opening: new item's opening stock; reset: existing item's godown set to it; ignored: existing, kept. */
  stock: 'opening' | 'reset' | 'ignored' | null;
  opening: string | null;
  unit: string | null;
}

/** A row that can't be imported; shown via t('itemImport.reason.<reason>'). */
export interface ImportIssue {
  row: number;
  name: string;
  reason: string;
  rate?: string;
  rows?: string;
  code?: string;
  field?: string;
  value?: string;
}

export interface ItemImportPreview {
  fileName: string;
  headers: string[];
  headerRow: number;
  mapping: ItemMapping;
  missing: ItemField[];
  /** The first item row's cells, to check the columns against. */
  sample: string[];
  rowCount: number;
  counts: {new: number; update: number; skip: number; failed: number};
  openingForExisting: number;
  rows: ImportRow[];
  issues: ImportIssue[];
}

export interface ItemImportResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  issues: ImportIssue[];
}

function form(file: PickedFile, mapping: ItemMapping | undefined, resetStock: boolean): FormData {
  const f = new FormData();
  f.append('file', file as unknown as Blob);
  if (mapping) f.append('mapping', JSON.stringify(mapping));
  f.append('resetStock', resetStock ? 'true' : 'false');
  return f;
}

export const TEMPLATE_PATH = '/items/import/template.xlsx';

export const itemImportRemote = {
  /** Dry run: the server reads the file and saves nothing. */
  preview: (file: PickedFile, mapping?: ItemMapping, resetStock = false) =>
    apiRequest<ItemImportPreview>('/items/import/preview',
      {method: 'POST', body: form(file, mapping, resetStock), timeoutMs: 60_000}),
  run: (file: PickedFile, mapping: ItemMapping, resetStock: boolean) =>
    apiRequest<ItemImportResult>('/items/import',
      {method: 'POST', body: form(file, mapping, resetStock), timeoutMs: 180_000}),
};

/** I2: photos of a printed price list (or a PDF), read into ONE draft by the server. Saves nothing. */
export const priceListRemote = {
  scan: (pages: PickedFile[]) => {
    const f = new FormData();
    pages.forEach(p => f.append('pages', p as unknown as Blob));
    return apiRequest<{rows: PriceListRow[]}>('/items/price-list/scan', {method: 'POST', body: f, timeoutMs: 180_000});
  },
};
