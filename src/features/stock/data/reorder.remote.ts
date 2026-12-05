import {apiRequest} from '@api/client';
import type {Qty} from '@features/stock/data/stock.remote';

/** One item's reorder maths (W5), from the server — never a bare number. */
export interface Suggestion {
  itemId: string;
  name: string;
  unit: string | null;
  sold14: Qty;
  sold28: Qty;
  daily14: Qty;
  daily28: Qty;
  /** The higher of the two daily averages. */
  daily: Qty;
  coverDays: number;
  coverIsDefault: boolean;
  /** daily × cover days */
  need: Qty;
  stock: Qty;
  onOrder: Qty;
  /** need − stock − on order, rounded up, never below 0. */
  suggested: Qty;
  purchasePrice: string;
}

export interface SlowMover {
  itemId: string;
  name: string;
  unit: string | null;
  stock: Qty;
  /** The capital it ties up, at the latest purchase price. */
  value: string;
  suggested: Qty;
}

export interface Suggestions {
  date: string;
  defaultCover: number;
  items: Suggestion[];
  slowMovers: SlowMover[];
}

export type PoStatus = 'ordered' | 'part_received' | 'received' | 'cancelled';

export interface PurchaseOrder {
  id: string;
  number: string;
  status: PoStatus;
  supplierId: string;
  supplierName: string;
  orderedOn: string;
  note: string | null;
  lines: {itemId: string; name: string; unit: string | null; ordered: Qty; received: Qty; outstanding: Qty;
    unitPrice: string | null}[];
  receipts: {moveId: string; date: string; itemId: string; quantity: Qty; billRef: string | null; reversed: boolean}[];
}

export interface PoInput {
  clientId: string;
  supplierId?: string;
  supplier?: string;
  lines: {itemId: string; quantity: string; unitPrice?: string}[];
}

/** W5: reorder suggestions and purchase orders. Receiving is a stock purchase with purchaseOrderId. */
export const reorderRemote = {
  suggestions: () => apiRequest<Suggestions>('/purchase-orders/suggestions', {method: 'GET'}),
  setCover: (itemId: string, coverDays: number | null) =>
    apiRequest<{itemId: string; coverDays: number; coverIsDefault: boolean}>(`/items/${itemId}/cover-days`,
      {method: 'PUT', body: {coverDays}}),
  create: (input: PoInput) => apiRequest<PurchaseOrder>('/purchase-orders', {method: 'POST', body: input}),
  list: (status: 'open' | 'all') => apiRequest<PurchaseOrder[]>(`/purchase-orders?status=${status}`, {method: 'GET'}),
  cancel: (id: string) => apiRequest<PurchaseOrder>(`/purchase-orders/${id}/cancel`, {method: 'POST'}),
};
