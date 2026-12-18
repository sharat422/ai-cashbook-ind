import {apiRequest} from '@api/client';

/** Exact quantity string from the server, 3 decimals ("12.500"). */
export type Qty = string;

export interface StockItem {
  id: string;
  name: string;
  unit: string | null;
  /** W4: a purchase needs an expiry date. */
  perishable?: boolean;
  purchasePrice: number;
  salePrice: number;
  lowStockThreshold: Qty | null;
  godown: Qty;
  saleableGodown?: Qty;
  saleableVans?: Record<string, Qty>;
  /** Van stock by salesperson user id (non-zero only). */
  vans: Record<string, Qty>;
  total: Qty;
  low: boolean;
  /** Other units, as base units each (box = 24 when the base `unit` is pcs). */
  units?: {unit: string; factor: Qty}[];
  /** The total read in those units: "8 box 18 pcs". */
  display?: string;
}

/** Where van stock can be: a named van (Settings → Vans) on its driver's stock, or
 *  someone holding van stock with no van named (vanId and name null). Label it
 *  with vanLabel(): never a phone number. */
export interface Van {
  vanId: string | null;
  /** The driver: van stock is keyed by their user id. */
  userId: string;
  name: string | null;
  registration: string | null;
  /** The owner's name for the driver. */
  staffName: string | null;
}

/** A van as set up in Settings → Vans. */
export type VanRecord = Van & {vanId: string; name: string};
export interface VanInput {
  name: string;
  /** "" clears it. */
  registration: string;
  userId: string;
}

export interface VanItem {
  id: string;
  name: string;
  unit: string | null;
  salePrice: number;
  quantity: Qty;
  saleable?: Qty;
}

export type Location = 'godown' | 'van';

export interface StockMove {
  id: string;
  itemId: string;
  location: Location;
  vanUserId: string | null;
  /** expired / damaged (W4): stock taken out of what can be sold. */
  kind: 'opening' | 'purchase' | 'sale' | 'transfer' | 'count' | 'expired' | 'damaged';
  quantity: Qty;
  date: string;
  groupId: string | null;
  /** W4: the batches it moved (soonest expiry first when stock left). */
  batches?: {batch: string; expiry: string | null; qty: Qty}[];
  counted: Qty | null;
  note: string | null;
  /** As entered, when not in the base unit ("10 box" for 240 pcs). */
  enteredUnit?: string | null;
  enteredQty?: Qty | null;
  /** A reversal row points at the entry it undoes; an undone entry is marked reversed. */
  reversesId?: string | null;
  reversed?: boolean;
  /** Purchases: who from, price per unit, and their bill number. */
  supplier: string | null;
  unitPrice: string | null;
  billRef: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface CountLineResult {
  itemId: string;
  system: Qty;
  counted: Qty;
  difference: Qty;
  differencePct: string | null;
  withinTolerance: boolean;
  /** W4: batches past their expiry here — the count proposes taking them out. */
  expired?: {batch: string; expiry: string; qty: Qty}[];
}

/** W4: a batch expiring within 30 days (or already expired), at one place. */
export interface ExpiryRow {
  itemId: string;
  name: string;
  unit: string | null;
  batch: string;
  expiry: string;
  location: Location;
  vanUserId: string | null;
  qty: Qty;
  /** At the latest purchase price. */
  value: string;
  expired: boolean;
  daysLeft: number;
}

export interface SegregateInput {
  clientId: string;
  itemId: string;
  quantity: string;
  location: Location;
  vanUserId?: string;
  /** Which batch (with its expiry); neither: stock with no batch. */
  batch?: string;
  expiry?: string;
  reason: 'expired' | 'damaged';
  date: string;
}

export interface CountResult {
  date: string;
  location: Location;
  vanUserId: string | null;
  lines: CountLineResult[];
  allWithinTolerance: boolean;
}

export interface MoveInput {
  clientId: string;
  kind: 'purchase' | 'sale';
  itemId: string;
  quantity: string;
  /** One of the item's units (default: its base unit); stock is held in base units. */
  unit?: string;
  location: Location;
  vanUserId?: string;
  date: string;
  note?: string;
  /** Required for a purchase: picked from the list (supplierId), or a name (a new one is added). */
  supplierId?: string;
  supplier?: string;
  unitPrice?: string;
  billRef?: string;
  /** Optional GST from the supplier's bill (rate and amount together), for the CA's ITC review. */
  supplierGstin?: string;
  gstRate?: string;
  gstAmount?: string;
  /** W4, purchases: the batch and its expiry (required for a perishable item). */
  batch?: string;
  expiry?: string;
  /** W5, purchases: received against this purchase order (its supplier; counted off what's to come). */
  purchaseOrderId?: string;
}

/** godown → van (the default), van → godown or van → van. */
export interface TransferInput {
  clientId: string;
  itemId: string;
  quantity: string;
  unit?: string;
  fromLocation?: 'godown' | 'van';
  fromVanUserId?: string;
  toLocation?: 'godown' | 'van';
  /** The destination van. */
  vanUserId?: string;
  date: string;
  note?: string;
}

export interface CountInput {
  clientId: string;
  location: Location;
  vanUserId?: string;
  date: string;
  lines: {itemId: string; counted: string}[];
}

/** Who the business buys from. */
export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  gstin: string | null;
}

/** The month's count: due (last 3 days), counted, locked, and who last locked / unlocked it. */
export interface MonthStatus {
  month: string;
  counted: boolean;
  locked: boolean;
  reminderDue: boolean;
  lockedAt: string | null;
  lockedBy: {userId: string; name: string | null} | null;
  unlockedAt: string | null;
  unlockedBy: {userId: string; name: string | null} | null;
}

export const stockRemote = {
  monthStatus: (date?: string) =>
    apiRequest<MonthStatus>(`/stock/month-status${date ? `?date=${date}` : ''}`, {method: 'GET'}),
  lockMonth: (month: string) => apiRequest<MonthStatus>(`/stock/months/${month}/lock`, {method: 'POST'}),
  unlockMonth: (month: string) => apiRequest<MonthStatus>(`/stock/months/${month}/unlock`, {method: 'POST'}),
  suppliers: () => apiRequest<Supplier[]>('/suppliers', {method: 'GET'}),
  levels: () => apiRequest<{items: StockItem[]; vans: Van[]}>('/stock', {method: 'GET'}),
  /** Settings → Vans (owner). */
  vans: () => apiRequest<VanRecord[]>('/vans', {method: 'GET'}),
  addVan: (body: VanInput) => apiRequest<VanRecord>('/vans', {method: 'POST', body}),
  editVan: (vanId: string, body: Partial<VanInput>) =>
    apiRequest<VanRecord>(`/vans/${encodeURIComponent(vanId)}`, {method: 'PATCH', body}),
  low: () => apiRequest<StockItem[]>('/stock/low', {method: 'GET'}),
  van: (userId?: string) =>
    apiRequest<VanItem[]>(`/stock/van${userId ? `?userId=${userId}` : ''}`, {method: 'GET'}),
  moves: (itemId?: string) =>
    apiRequest<StockMove[]>(`/stock/moves${itemId ? `?itemId=${itemId}` : ''}`, {method: 'GET'}),
  record: (input: MoveInput) => apiRequest<StockMove[]>('/stock/moves', {method: 'POST', body: input}),
  transfer: (input: TransferInput) =>
    apiRequest<StockMove[]>('/stock/transfers', {method: 'POST', body: input}),
  count: (input: CountInput) => apiRequest<CountResult>('/stock/counts', {method: 'POST', body: input}),
  /** Undo an entry with a reversal (never an edit). */
  reverse: (moveId: string) => apiRequest<StockMove[]>(`/stock/moves/${moveId}/reverse`, {method: 'POST'}),
  /** W4: batches expiring within 30 days, soonest first. */
  expiry: () => apiRequest<ExpiryRow[]>('/stock/expiry', {method: 'GET'}),
  /** W4: expired or damaged stock out of what can be sold (its own move, never an edit). */
  segregate: (input: SegregateInput) => apiRequest<StockMove[]>('/stock/segregate', {method: 'POST', body: input}),
};
