import {apiRequest} from '@api/client';
import {toItemPage, type ItemPageDto} from '@features/items/data/item.dto';
import type {ItemPage} from '@features/items/domain/entities';
import type {Bill, Money, Qty} from '@features/schemes/data/schemes.remote';

/** Billed at dispatch (the invoice goes with the goods); the driver confirms at the door (W2). */
export type OrderStatus = 'booked' | 'loaded' | 'part_billed' | 'billed' | 'refused' | 'cancelled';

export interface OrderLine {
  id: string;
  itemId: string;
  name: string;
  unit: string | null;
  ordered: Qty;
  delivered: Qty;
  remaining: Qty;
  /** What stock on hand can't cover, after the orders booked before this one. */
  short: Qty;
  /** The scheme it got when booked; the bill applies schemes again on what's delivered. */
  schemeName: string | null;
  /** The owner's agreed rate, or null: the item's price. */
  rate: Money | null;
  /** What the bill would charge per unit now (the agreed rate, else the item's price). */
  price: Money;
}

export interface Order {
  id: string;
  status: OrderStatus;
  customerId: string;
  customerName: string;
  beatId: string | null;
  beatName: string | null;
  createdBy: string;
  createdByName: string;
  vanUserId: string | null;
  vanUserName: string | null;
  orderedOn: string;
  orderedAt: string;
  /** Delivered ÷ ordered, "60" (%); null when it doesn't count (cancelled before any delivery). */
  fillRate: string | null;
  /** W6: booked from a WhatsApp message in the Evening orders inbox (the text as it came). */
  whatsapp?: {draftId: string; receivedAt: string; message: string} | null;
  lines: OrderLine[];
  bills: {id: string; billNumber: string; date: string; total: Money}[];
}

export interface QueueBeat {
  beatId: string | null;
  beatName: string | null;
  fillRateToday: string | null;
  orders: Order[];
  totals: {itemId: string; name: string; unit: string | null; remaining: Qty; short: Qty}[];
}

export interface FillRates {
  from: string;
  to: string;
  byBeatDay: {beatId: string | null; beatName: string | null; date: string; ordered: Qty; delivered: Qty; fillRate: string | null}[];
  bySalesmanWeek: {userId: string; name: string; weekOf: string; ordered: Qty; delivered: Qty; fillRate: string | null}[];
}

export interface OrderInput {
  clientId: string;
  customerId: string;
  beatId?: string;
  /** Booked with no signal: when, so it counts on that day once it syncs. */
  orderedAt?: string;
  /** rate: the owner's agreed rate (staff can't send one). */
  lines: {itemId: string; quantity: string; rate?: string}[];
}

/** W1: orders booked on the beat (no stock taken), billed at dispatch — each dispatch a bill. */
export const ordersRemote = {
  book: (input: OrderInput) => apiRequest<Order>('/orders', {method: 'POST', body: input}),
  queue: () => apiRequest<{date: string; beats: QueueBeat[]}>('/orders/queue', {method: 'GET'}),
  fillRate: (from: string, to: string) =>
    apiRequest<FillRates>(`/orders/fill-rate?from=${from}&to=${to}`, {method: 'GET'}),
  load: (id: string, vanUserId: string | null) =>
    apiRequest<Order>(`/orders/${id}/load`, {method: 'POST', body: {vanUserId}}),
  bill: (id: string, clientId: string, lines: {itemId: string; quantity: string}[], acknowledgeOverLimit = false) =>
    apiRequest<{order: Order; bill: Bill}>(`/orders/${id}/bill`, {method: 'POST',
      body: {clientId, lines, ...(acknowledgeOverLimit ? {acknowledgeOverLimit} : {})}}),
  cancel: (id: string) => apiRequest<Order>(`/orders/${id}/cancel`, {method: 'POST'}),
  /** The owner's agreed rates (null: back to the item's price); each delivery's bill uses them. */
  setRates: (id: string, lines: {itemId: string; rate: string | null}[]) =>
    apiRequest<Order>(`/orders/${id}/rates`, {method: 'POST', body: {lines}}),
  /** The products a salesman can book: name, unit and price, never the purchase price. */
  items: async (q: string, {limit = 50, offset = 0}: {limit?: number; offset?: number} = {}): Promise<ItemPage> =>
    toItemPage(await apiRequest<ItemPageDto>(
      `/order-items?limit=${limit}&offset=${offset}&q=${encodeURIComponent(q.trim())}`, {method: 'GET'})),
};
