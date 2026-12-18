import type {BankLine, CashDeposit, Collection} from '@features/reconciliation/data/reconciliation.remote';
import type {Scheme} from '@features/schemes/data/schemes.remote';
import type {NativeStackScreenProps} from '@react-navigation/native-stack';

import type {Customer} from '@features/customers/domain/entities';
import type {LedgerEntry} from '@features/customers/domain/ledger';
import type {ExpenseCategory} from '@features/expense/domain/entities';
import type {PickedFile} from '@features/import/import.remote';
import type {Item} from '@features/items/domain/entities';
import type {EntryDetail} from '@features/transactions/domain/entities';
import type {RecurringExpense} from '@features/recurring/domain/entities';
import type {Attachment} from '@/shared/types/attachment';

/** Prefill payload used to seed the Add Expense form (e.g. from a receipt scan). */
export interface ExpensePrefill {
  amount?: number;
  category?: ExpenseCategory | null;
  vendor?: string;
  date?: string;
  notes?: string;
}

/** Screens shown before the user has a verified session. */
export type AuthStackParamList = {
  Login: undefined;
  Otp: {verificationId: string; mobile: string};
  LegalDoc: {doc: 'privacy' | 'terms'};
};

/** Screens shown after login but before onboarding is complete. */
export type OnboardingStackParamList = {
  Consent: undefined;
  CreateBusiness: undefined;
};

/** Screens for a fully onboarded user. */
export type AppStackParamList = {
  Dashboard: undefined;
  Settings: undefined;
  ConsentSettings: undefined;
  BusinessEdit: undefined;
  Vans: undefined;
  ReminderRules: undefined;
  NotificationPrefs: undefined;
  DeleteAccount: undefined;
  YourData: undefined;
  SyncStatus: undefined;
  SyncConflict: {customerId: string};
  StockConflict: {clientId: string};
  KhataImport: undefined;
  BankImport: undefined;
  VisitHistory: {customerId?: string; userId?: string; beatId?: string; title?: string} | undefined;
  /** By hand: collections for a bank line, or bank lines for one collection (a split). */
  BankMatch: {line: BankLine} | {collection: Collection} | {deposit: CashDeposit};
  AccountantActivity: {userId?: string; mobile?: string} | undefined;
  LegalDoc: {doc: 'privacy' | 'terms'};
  Business: undefined;
  Assistant: undefined;
  Reports: undefined;
  CustomerInsights: undefined;
  CashCounter: undefined;
  Items: undefined;
  ItemForm: {item?: Item} | undefined;
  /** I1: `file` when a spreadsheet was opened with Bolcash (WhatsApp, Files). */
  ItemImport: {file?: PickedFile} | undefined;
  /** I2: photos of a printed price list → a draft → the I1 import. */
  PriceListScan: undefined;
  Recurring: undefined;
  RecurringForm: {recurring?: RecurringExpense} | undefined;
  Team: undefined;
  BeatPlan: undefined;
  /** No beatId = today's beat(s) for the signed-in user. */
  BeatDayList: {beatId?: string; collectCustomerId?: string} | undefined;
  /** No beatId = the first beat the caller may see (staff: their own). */
  BeatLedger: {beatId?: string} | undefined;
  Reconciliation: undefined;
  DailyClose: {beatId?: string} | undefined;
  GstReports: undefined;
  Stock: undefined;
  StockCount: undefined;
  StockHistory: {itemId?: string; name?: string};
  VanStock: undefined;
  /** book: book an order for the godown's queue instead of billing now (W1). */
  Bill: {customer: {id: string; fullName: string}; beatId?: string; book?: boolean;
    /** W6: booking the lines a person built from this WhatsApp draft. */
    draftId?: string};
  OrderQueue: undefined;
  /** W2: a driver's day (theirs, or the owner opening one); DeliveryStatus: the owner's day by beat. */
  DriverDay: {userId?: string; date?: string} | undefined;
  DeliveryStatus: undefined;
  /** W3: beat adherence, productive calls and strike rate by salesman, this week vs last. */
  BeatAdherence: undefined;
  /** W5: reorder suggestions and purchase orders. */
  Reorder: undefined;
  /** W6: WhatsApp orders pasted in, triaged into W1 orders. */
  EveningOrders: undefined;
  BillDetail: {billId: string};
  Schemes: undefined;
  BulkStatements: undefined;
  SchemeForm: {scheme?: Scheme};
  SchemeReport: {customerId?: string; customerName?: string};
  SchemeClaims: undefined;
  Diagnostics: undefined;
  Help: undefined;
  Feedback: {kind?: 'bug' | 'feedback'} | undefined;
  AITransaction: undefined;
  QuickAdd: {type?: 'income' | 'expense'} | undefined;
  /** edit: fix a synced income (owner); otherwise a new one. */
  AddIncome: {edit: EntryDetail & {id: string}} | undefined;
  /** edit: fix a synced expense (owner); otherwise a new one, maybe prefilled. */
  AddExpense:
    | {initialValues?: ExpensePrefill; initialAttachment?: Attachment | null; edit?: EntryDetail & {id: string}}
    | undefined;
  TransactionHistory: undefined;
  TransactionDetail: {entry: EntryDetail};
  ReceiptCapture: undefined;
  ReceiptReview: {image: Attachment};
  Categorize: undefined;
  DailySummary: undefined;
  Notifications: undefined;
  KhataDashboard: undefined;
  KhataInsights: undefined;
  /** then: pick a customer for a new bill, or to collect a payment (dashboard's Today's Work). */
  Customers: {search?: string; then?: 'bill' | 'collect' | 'order'} | undefined;
  /** collect: open with Receive payment showing. */
  CustomerProfile: {customer: Customer; collect?: boolean};
  CustomerForm: {customer?: Customer} | undefined;
  /** beatId: recorded from a beat day-list, for that beat's daily close. */
  AddCredit: {customer: Customer; beatId?: string};
  /** A saved GST invoice: view it and share its PDF. */
  GstInvoice: {customer: Customer; entry: LedgerEntry};
  CustomerStatement: {customer: Customer};
  RequestPayment: {customer: Customer};
  CollectionAssistant: {
    name: string;
    mobile: string;
    amount: number;
    daysOverdue: number;
    relationshipScore: number;
  };
};

export type AuthScreenProps<T extends keyof AuthStackParamList> =
  NativeStackScreenProps<AuthStackParamList, T>;

export type OnboardingScreenProps<T extends keyof OnboardingStackParamList> =
  NativeStackScreenProps<OnboardingStackParamList, T>;

export type AppScreenProps<T extends keyof AppStackParamList> =
  NativeStackScreenProps<AppStackParamList, T>;
