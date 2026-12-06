import {needsReview} from '@features/receipt-scanner/domain/entities';

/** A row as the server read it from the printed list (I2). */
export interface PriceListRow {
  name: string;
  code: string | null;
  mrp: number | null;
  sale_price: number | null;
  purchase_price: number | null;
  unit: string | null;
  hsn: string | null;
  gst: number | null;
  /** How sure the reader is the whole row is right, 0–1. */
  confidence: number;
  /** Fields it couldn't read clearly (server names: sale_price, mrp…). */
  unsure: string[];
}

export const DRAFT_FIELDS = ['name', 'salePrice', 'purchasePrice', 'unit', 'hsn', 'gst'] as const;
export type DraftField = (typeof DRAFT_FIELDS)[number];
const SERVER_NAME: Record<DraftField, string> = {
  name: 'name', salePrice: 'sale_price', purchasePrice: 'purchase_price', unit: 'unit', hsn: 'hsn', gst: 'gst',
};

/** A row on the review screen: editable text, and whether the owner has looked at it. */
export interface DraftRow extends Record<DraftField, string> {
  key: string;
  code: string;
  mrp: number | null;
  /** No rate printed: the sale price starts as the MRP. */
  fromMrp: boolean;
  confidence: number;
  unsure: DraftField[];
  /** A flagged row is never imported until the owner checks it (edits it or says it looks right). */
  checked: boolean;
}

const text = (v: string | number | null) => (v === null || v === undefined ? '' : String(v));

export function toDraft(rows: PriceListRow[]): DraftRow[] {
  return rows.map((r, i) => {
    const unsure = DRAFT_FIELDS.filter(f => r.unsure.includes(SERVER_NAME[f]));
    return {
      key: String(i), name: r.name, code: text(r.code), mrp: r.mrp,
      salePrice: text(r.sale_price ?? r.mrp), fromMrp: r.sale_price === null && r.mrp !== null,
      purchasePrice: text(r.purchase_price), unit: text(r.unit), hsn: text(r.hsn), gst: text(r.gst),
      confidence: r.confidence, unsure,
      checked: !flagged(r.confidence, unsure),
    };
  });
}

/** Low confidence, or a field the reader couldn't make out. */
export const flagged = (confidence: number, unsure: unknown[]) => needsReview(confidence) || unsure.length > 0;

/** I1's template columns (backend item_import.TEMPLATE_HEADERS): the draft goes in through the I1 import. */
const HEADERS = ['Name', 'Code', 'Type', 'Sale price', 'Purchase price', 'Unit', 'HSN', 'GST %', 'Opening stock',
  'Track stock'];
const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function draftCsv(rows: DraftRow[]): string {
  return [HEADERS, ...rows.map(r => [r.name, r.code, '', r.salePrice, r.purchasePrice, r.unit, r.hsn, r.gst, '', ''])]
    .map(line => line.map(v => cell(v.trim())).join(','))
    .join('\r\n');
}
