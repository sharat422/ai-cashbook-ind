import {apiRequest} from '@api/client';
import type {Order} from '@features/orders/data/orders.remote';

export type DraftStatus = 'new' | 'converted' | 'ignored';
export const IGNORE_REASONS = ['duplicate', 'cancelled', 'unclear'] as const;
export type IgnoreReason = (typeof IGNORE_REASONS)[number];

/** A retailer's WhatsApp order as pasted into the Evening orders inbox (W6). */
export interface OrderDraft {
  id: string;
  status: DraftStatus;
  message: string;
  phone: string | null;
  receivedAt: string;
  /** null: "unknown — match it". */
  customerId: string | null;
  customerName: string | null;
  ignoreReason: IgnoreReason | null;
  note: string | null;
  orderId: string | null;
  orderStatus: string | null;
  createdByName: string;
}

export const orderDraftsRemote = {
  list: (status: 'new' | 'all') => apiRequest<OrderDraft[]>(`/order-drafts?status=${status}`, {method: 'GET'}),
  /** Paste a message as it came; the retailer is matched by phone where possible. */
  add: (input: {clientId: string; message: string; phone?: string}) =>
    apiRequest<OrderDraft>('/order-drafts', {method: 'POST', body: input}),
  match: (id: string, customerId: string) =>
    apiRequest<OrderDraft>(`/order-drafts/${id}/match`, {method: 'POST', body: {customerId}}),
  /** The lines a person built from the message: a W1 order, booked. */
  convert: (id: string, input: {clientId: string; customerId?: string; beatId?: string;
    lines: {itemId: string; quantity: string; rate?: string}[]}) =>
    apiRequest<{draft: OrderDraft; order: Order}>(`/order-drafts/${id}/convert`, {method: 'POST', body: input}),
  ignore: (id: string, reason: IgnoreReason, note?: string) =>
    apiRequest<OrderDraft>(`/order-drafts/${id}/ignore`, {method: 'POST', body: {reason, ...(note ? {note} : {})}}),
};
