import type {QueryClient} from '@tanstack/react-query';

import {expenseRemote} from '@features/expense/data/expense.remote';
import {useExpenseStore} from '@features/expense/presentation/store/expense.store';
import {incomeRemote} from '@features/income/data/income.remote';
import {useIncomeStore} from '@features/income/presentation/store/income.store';
import {beatsRemote} from '@features/beats/data/beats.remote';
import {customerRemote} from '@features/customers/data/customer.remote';
import {usePendingLedgerStore} from '@features/customers/presentation/store/pendingLedger.store';
import {dashboardUseCases} from '@features/dashboard/di';
import {DASHBOARD_SUMMARY_KEY} from '@features/dashboard/presentation/hooks/useDashboardSummary';
import {reconciliationRemote} from '@features/reconciliation/data/reconciliation.remote';
import {restoreRemote} from '@features/restore/data/restore.remote';
import {snapshotOf, snapshotted} from '@features/restore/store/offlineSnapshot.store';
import {stockRemote, type StockItem} from '@features/stock/data/stock.remote';
import type {Beat} from '@features/beats/data/beats.remote';
import type {TKey} from '@/i18n';
import {todayIST} from '@utils/date';
import type {RestoreCheckRow, RestoreProgress} from './entities';

interface RunRestoreArgs {
  /** Optional — when provided, server-backed screens (customers, dashboard) are
   * pre-warmed so they render instantly and are available offline afterwards. */
  queryClient?: QueryClient;
  onProgress?: (progress: RestoreProgress) => void;
}

/**
 * Pull the account's cloud data down onto this device: a full offline copy.
 *
 * The two "critical" steps backfill the device-local income/expense stores —
 * they drive the dashboard's figures and recent activity, so without this a
 * restored device would look empty. If either fails the whole restore rejects
 * so the UI can show an error and offer a retry.
 *
 * Then the offline copy of what screens otherwise load one at a time: every
 * customer, every customer's ledger, stock levels, beats (and today's day list)
 * and today's daily close for each beat. Screens still load from the server when
 * online; this is what they show with no signal. A failure in one of these is
 * not fatal (the count check at the end shows what's missing).
 *
 * Resolves with the count check: the server's counts against the phone's.
 */
export async function runRestore({
  queryClient,
  onProgress,
}: RunRestoreArgs = {}): Promise<RestoreCheckRow[]> {
  const steps: Array<{labelKey: TKey; critical: boolean; run: () => Promise<void>}> = [
    {
      labelKey: 'restore.stepIncome',
      critical: true,
      run: async () => {
        const entries = await incomeRemote.list();
        useIncomeStore.getState().restoreEntries(entries);
      },
    },
    {
      labelKey: 'restore.stepExpense',
      critical: true,
      run: async () => {
        const entries = await expenseRemote.list();
        useExpenseStore.getState().restoreEntries(entries);
      },
    },
  ];

  const restored = {customers: [] as string[], ledger: 0};
  steps.push(
    {
      labelKey: 'restore.stepCustomers',
      critical: false,
      run: async () => {
        let cursor: string | null = null;
        do {
          const page = await customerRemote.list({search: '', cursor, limit: 100});
          usePendingLedgerStore.getState().cacheCustomers(page.items);
          restored.customers.push(...page.items.map(c => c.id));
          cursor = page.nextCursor;
        } while (cursor);
      },
    },
    {
      labelKey: 'restore.stepLedger',
      critical: false,
      run: async () => {
        const ledgers = await restoreRemote.ledgers();
        for (const [customerId, entries] of Object.entries(ledgers)) {
          usePendingLedgerStore.getState().cache(customerId, entries);
          restored.ledger += entries.length;
        }
      },
    },
    {
      labelKey: 'restore.stepStock',
      critical: false,
      run: async () => { await snapshotted('stock:levels', stockRemote.levels); },
    },
    {
      labelKey: 'restore.stepBeats',
      critical: false,
      run: async () => {
        await snapshotted('beats:all', beatsRemote.list);
        await snapshotted('beats:today', beatsRemote.today);
      },
    },
    {
      labelKey: 'restore.stepCloses',
      critical: false,
      run: async () => {
        const day = todayIST();
        await snapshotted(`close:${day}:all`, () => reconciliationRemote.dailyClose(day));
        for (const b of snapshotOf<Beat[]>('beats:all') ?? []) {
          await snapshotted(`close:${day}:${b.id}`, () => reconciliationRemote.dailyClose(day, b.id));
        }
      },
    },
  );
  if (queryClient) {
    steps.push({
      labelKey: 'restore.stepSummary',
      critical: false,
      run: () =>
        queryClient.prefetchQuery({
          queryKey: DASHBOARD_SUMMARY_KEY,
          queryFn: ({signal}) => dashboardUseCases.getSummary(signal),
        }),
    });
  }

  const total = steps.length;
  for (let i = 0; i < total; i++) {
    const step = steps[i];
    onProgress?.({completed: i, total, labelKey: step.labelKey});
    try {
      await step.run();
    } catch (err) {
      // Critical steps abort the restore; best-effort steps are swallowed so a
      // flaky prefetch never strands the user (the screen will refetch later).
      if (step.critical) throw err;
    }
  }
  onProgress?.({completed: total, total, labelKey: 'restore.stepDone'});
  return checkCounts(restored);
}

/** The server's counts against what this phone now holds. */
async function checkCounts(restored: {customers: string[]; ledger: number}): Promise<RestoreCheckRow[]> {
  const server = await restoreRemote.getSummary().catch(() => null);
  const cached = usePendingLedgerStore.getState();
  const synced = (entries: {syncStatus: string}[]) => entries.filter(e => e.syncStatus === 'synced').length;
  const phone = {
    incomes: synced(useIncomeStore.getState().entries),
    expenses: synced(useExpenseStore.getState().entries),
    customers: restored.customers.filter(id => cached.customers[id]).length,
    ledger: restored.ledger,
    stock: snapshotOf<{items: StockItem[]}>('stock:levels')?.items.length ?? 0,
    beats: snapshotOf<Beat[]>('beats:all')?.length ?? 0,
  };
  const row = (labelKey: TKey, s: number | undefined, p: number) => ({labelKey, server: s ?? -1, phone: p});
  return [
    row('restore.countIncomes', server?.incomes, phone.incomes),
    row('restore.countExpenses', server?.expenses, phone.expenses),
    row('restore.countCustomers', server?.customers, phone.customers),
    row('restore.countLedger', server?.ledgerEntries, phone.ledger),
    row('restore.countStock', server?.stockItems, phone.stock),
    row('restore.countBeats', server?.beats, phone.beats),
  ];
}
