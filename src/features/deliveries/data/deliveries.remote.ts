import {apiRequest} from '@api/client';
import type {Money, Qty} from '@features/schemes/data/schemes.remote';

export type DeliveryOutcome = 'delivered' | 'short' | 'refused' | 'not_attempted';
export const DELIVERY_REASONS = ['refused', 'damaged', 'shop_closed', 'address', 'no_payment', 'other'] as const;
export type DeliveryReason = (typeof DELIVERY_REASONS)[number];

export interface Delivery {
  id: string;
  day: string;
  outcome: DeliveryOutcome;
  reason: DeliveryReason | null;
  note: string | null;
  receiverName: string | null;
  orderId: string | null;
  billId: string | null;
  billNumber: string | null;
  customerName: string;
  beatName: string | null;
  driverName: string;
  lines: {itemId: string; name: string; unit: string | null; billed: Qty; delivered: Qty; short: Qty}[];
  proofKind: 'signature' | 'photo' | null;
  /** What wasn't taken went back by this return bill. */
  reversal: {id: string; billNumber: string; total: Money} | null;
}

/** signature: the strokes ("M10 20 L30 40") on a width × height pad; photo: base64 JPEG. */
export type Proof =
  | {kind: 'signature'; strokes: string[]; width: number; height: number}
  | {kind: 'photo'; contentType: string; data: string};

export interface DeliveryInput {
  clientId: string;
  billId?: string;
  orderId?: string;
  outcome: 'delivered' | 'refused' | 'not_attempted';
  reason?: DeliveryReason;
  note?: string;
  receiverName?: string;
  /** What the retailer took per bill line (default: all that was billed). */
  lines?: {itemId: string; quantity: string}[];
  proof?: Proof;
}

export interface RunOrder {
  orderId: string;
  customerName: string;
  beatName: string | null;
  status: string;
  outcome: DeliveryOutcome | null;
  reason: DeliveryReason | null;
  bills: {id: string; billNumber: string; total: Money; confirmed: boolean}[];
}

export interface DriverDay {
  date: string;
  userId: string;
  name: string;
  closedAt: string | null;
  run: RunOrder[];
  missing: string[];
  delivered: number;
  short: number;
  refused: number;
  notAttempted: number;
  pods: number;
  proofs: number;
  cashCollected: Money;
  returns: {billNumber: string; customerName: string; total: Money}[];
  exceptions: Delivery[];
  deliveries: Delivery[];
}

export interface DeliveryStatus {
  date: string;
  beats: {beatId: string | null; beatName: string | null;
    counts: Record<DeliveryOutcome | 'pending', number>;
    orders: {orderId: string; customerName: string; driverName: string; status: DeliveryOutcome | 'pending';
      reason: DeliveryReason | null; deliveryId: string | null}[]}[];
  drivers: {userId: string; name: string; closedAt: string | null; missing: number}[];
}

/** W2: proof of delivery at the door, and the driver's day. */
export const deliveriesRemote = {
  record: (input: DeliveryInput) => apiRequest<Delivery>('/deliveries', {method: 'POST', body: input}),
  proof: (id: string) =>
    apiRequest<{kind: 'signature' | 'photo'; contentType: string; data: string}>(`/deliveries/${id}/proof`, {method: 'GET'}),
  day: (date: string, userId?: string) =>
    apiRequest<DriverDay>(`/deliveries/day?date=${date}${userId ? `&userId=${userId}` : ''}`, {method: 'GET'}),
  close: (date: string, userId?: string) =>
    apiRequest<DriverDay>('/deliveries/day/close', {method: 'POST', body: {date, ...(userId ? {userId} : {})}}),
  status: (date: string) => apiRequest<DeliveryStatus>(`/deliveries/status?date=${date}`, {method: 'GET'}),
};
