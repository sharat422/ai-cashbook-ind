import {ApiError, apiRequest} from '@api/client';

/** M1: the bill takes the retailer over their credit limit (params: the numbers). The owner may save anyway. */
export const isOverLimit = (e: unknown): e is ApiError => e instanceof ApiError && e.code === 'over_credit_limit';

/** M2: a line the bill takes more of than the godown or van holds (paid + free goods). */
export interface ShortLine {
  itemId: string;
  name: string;
  unit: string | null;
  ordered: string;
  available: string;
  short: string;
}
/** The short lines of a bill the server refused for stock, else null. */
export const shortLines = (e: unknown): ShortLine[] | null =>
  e instanceof ApiError && e.code === 'stock_short_lines'
    ? ((e.params as unknown as {lines?: ShortLine[]}).lines ?? null) : null;

/** Exact strings from the server: money "12.50", quantity "2.000". */
export type Money = string;
export type Qty = string;

export type SchemeType = 'buy_get' | 'slab' | 'percent' | 'free_goods' | 'amount_off';

export interface Scheme {
  id: string;
  name: string;
  type: SchemeType;
  itemIds: string[];
  /** The items' names, in itemIds order (from the server: no catalogue load). */
  itemNames?: string[];
  validFrom: string;
  validTo: string;
  /** 1 wins over 2 when two schemes could apply to the same line. */
  priority: number;
  active: boolean;
  buyQty: Qty | null;
  freeQty: Qty | null;
  freeItemId: string | null;
  freeItemName?: string | null;
  minQty: Qty | null;
  percent: string | null;
  slabs: [string, string][] | null;
  /** single_sku: each SKU on its own. sku_group: the SKUs count together ("any 10"). */
  scope?: 'single_sku' | 'sku_group';
  /** line: per bill line. bill: once per bill, on the total after line schemes. */
  level?: 'line' | 'bill';
  minBillValue?: Money | null;
  /** A bill scheme for one retailer only (null = all). */
  retailerId?: string | null;
  /** ₹ off the bill (bill level, type amount_off). */
  amountOff?: Money | null;
}

export type SchemeInput = Omit<Scheme, 'id'>;

export interface BillLineInput {
  itemId: string;
  quantity: string;
  rate?: string;
}

export interface BillInput {
  clientId?: string;
  customerId: string;
  date: string;
  location: 'godown' | 'van';
  vanUserId?: string;
  /** Billed from a beat day-list: counts in that beat's daily close. */
  beatId?: string;
  /** Sent from the offline queue: the server re-checks schemes against today. */
  queued?: boolean;
  lines: BillLineInput[];
  /** M1: the owner saw "over the credit limit" and saves anyway (refused for staff). */
  acknowledgeOverLimit?: boolean;
  /** M2: bill what's in stock; the server books the shortfall as an order. */
  billAvailable?: boolean;
}

/** M1: the retailer's credit limit against what they owe plus this bill. */
export interface CreditPosition {
  limit: Money;
  outstanding: Money;
  bill: Money;
  /** Negative when over. */
  remaining: Money;
  overBy: Money;
}

export interface SchemeLine {
  schemeId: string;
  name: string;
  type: SchemeType;
  freeItemId: string | null;
  freeItemName: string | null;
  freeQty: Qty;
  discount: Money;
  value: Money;
  /** A group scheme: "6 Soap A + 4 Soap B = 10 · free: Soap B". */
  group?: string | null;
}

export interface PreviewLine {
  itemId: string;
  name: string;
  unit: string | null;
  quantity: Qty;
  rate: Money;
  /** Typed on the bill, not the item's sale price. */
  rateChanged?: boolean;
  amount: Money;
  scheme: SchemeLine | null;
  notApplied: {schemeId: string; name: string; reason: string}[];
}

export interface BillPreview {
  /** The bill-level scheme applied (its own line), and the ones it beat. */
  billScheme?: {schemeId: string; name: string; type: SchemeType; discount: Money} | null;
  billNotApplied?: {schemeId: string; name: string; reason: string}[];
  lines: PreviewLine[];
  subtotal: Money;
  discount: Money;
  total: Money;
  /** M1: null when the retailer has no credit limit (older servers omit it). */
  credit?: CreditPosition | null;
}

/** One row of the scheme log: applied, or not applied with the reason. */
export interface SchemeApplication {
  id: string;
  billId: string;
  billNumber?: string;
  customerId: string;
  date: string;
  schemeId: string;
  schemeName: string;
  schemeType: SchemeType;
  itemId: string;
  itemName: string;
  status: 'applied' | 'not_applied';
  reason: string | null;
  quantity: Qty;
  freeItemId: string | null;
  freeItemName: string | null;
  freeQty: Qty;
  discount: Money;
  value: Money;
  groupNote?: string | null;
}

/** Bill numbers: {prefix}-{financialYear}-{n}, e.g. "SB-26-27-1". */
export interface BillSeries {
  prefix: string;
  financialYear: string;
  nextNumber: string;
}

export interface Bill {
  id: string;
  billNumber: string;
  customerId: string;
  date: string;
  subtotal: Money;
  discount: Money;
  total: Money;
  ledgerEntryId: string | null;
  /** M1: saved over the credit limit (by the owner) — by how much. */
  overLimitBy?: Money | null;
  lines: {itemId: string; name: string; unit: string | null; quantity: Qty; rate: Money; amount: Money;
    /** The rate was typed on the bill, not the catalogue price. */
    rateChanged?: boolean;
    /** On the original, once that line was returned. */
    returned?: boolean;
    /** How much of it has gone back so far (part returns, e.g. short at the door). */
    returnedQty?: Qty}[];
  schemes: SchemeApplication[];
  /** cancelled | partly_returned (the original); a return points at what it reverses. */
  status?: 'cancelled' | 'partly_returned' | null;
  reversesId?: string | null;
  reversals?: {id: string; billNumber: string; date: string; total: Money}[];
}

export interface SchemeReportRow {
  schemeId: string;
  schemeName: string;
  schemeType: SchemeType;
  itemId: string;
  itemName: string;
  bills: number;
  quantity: Qty;
  freeQty: Qty;
  discount: Money;
  value: Money;
}

export interface SchemeReport {
  from: string;
  to: string;
  rows: SchemeReportRow[];
  totalDiscount: Money;
  totalValue: Money;
  totalFreeQty: Qty;
}

export const CLAIM_STATUSES = ['draft', 'filed', 'approved', 'rejected', 'paid'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** A claim to the supplier: one scheme, one period, the Scheme Report's figures copied when it was made. */
export interface SchemeClaim {
  id: string;
  schemeId: string;
  schemeName: string;
  schemeType: SchemeType;
  from: string;
  to: string;
  status: ClaimStatus;
  bills: number;
  quantity: Qty;
  freeQty: Qty;
  discount: Money;
  value: Money;
  lines: {itemId: string; itemName: string; bills: number; quantity: Qty; freeQty: Qty; discount: Money; value: Money}[];
  /** The supplier's answer. */
  note: string | null;
  createdAt: string;
  filedAt: string | null;
}

const qs = (params: Record<string, string | undefined>) =>
  Object.entries(params)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join('&');

export const schemesRemote = {
  list: () => apiRequest<Scheme[]>('/schemes', {method: 'GET'}),
  create: (input: SchemeInput) => apiRequest<Scheme>('/schemes', {method: 'POST', body: input}),
  update: (id: string, input: SchemeInput) =>
    apiRequest<Scheme>(`/schemes/${id}`, {method: 'PATCH', body: input}),
  remove: (id: string) => apiRequest<void>(`/schemes/${id}`, {method: 'DELETE'}),
  preview: (input: BillInput) => apiRequest<BillPreview>('/bills/preview', {method: 'POST', body: input}),
  createBill: (input: BillInput) => apiRequest<Bill>('/bills', {method: 'POST', body: input}),
  getBill: (id: string) => apiRequest<Bill>(`/bills/${id}`, {method: 'GET'}),
  /** The bill number prefix and the next number this financial year. */
  billSeries: () => apiRequest<BillSeries>('/bill-series', {method: 'GET'}),
  /** Owner: the prefix for new bills (old bills keep their numbers). */
  setBillPrefix: (prefix: string) => apiRequest<BillSeries>('/bill-series', {method: 'PUT', body: {prefix}}),
  /** The check before the bill PDF is shared (sharePdf only): 409 without consent for
   *  WhatsApp or the open share sheet; always logged; a short-lived `pdfUrl` on success. */
  shareBill: (id: string, channel: string) =>
    apiRequest<{status: 'ready'; mobile: string; pdfUrl: string; message: string}>(`/bills/${id}/share`,
      {method: 'POST', body: {channel}}),
  /** Cancel the bill, or return the lines with these item ids — by a reversal bill. */
  cancelBill: (id: string, itemIds: string[]) =>
    apiRequest<Bill>(`/bills/${id}/cancel`, {method: 'POST', body: {itemIds}}),
  log: (from: string, to: string, customerId?: string) =>
    apiRequest<SchemeApplication[]>(`/schemes/log?${qs({from, to, customerId})}`, {method: 'GET'}),
  report: (from: string, to: string, schemeId?: string, itemId?: string) =>
    apiRequest<SchemeReport>(`/schemes/report?${qs({from, to, schemeId, itemId})}`, {method: 'GET'}),
  claims: () => apiRequest<SchemeClaim[]>('/schemes/claims', {method: 'GET'}),
  /** Owner: a claim for one scheme and period, from the scheme log (a draft until filed). */
  fileClaim: (schemeId: string, from: string, to: string) =>
    apiRequest<SchemeClaim>('/schemes/claims', {method: 'POST', body: {schemeId, from, to}}),
  updateClaim: (id: string, body: {status?: ClaimStatus; note?: string}) =>
    apiRequest<SchemeClaim>(`/schemes/claims/${encodeURIComponent(id)}`, {method: 'PATCH', body}),
};
