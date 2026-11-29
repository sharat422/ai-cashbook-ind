import type {Expense} from '@features/expense/domain/entities';
import type {Income} from '@features/income/domain/entities';

jest.mock('@features/income/data/income.remote', () => ({
  incomeRemote: {list: jest.fn()},
}));
jest.mock('@features/expense/data/expense.remote', () => ({
  expenseRemote: {list: jest.fn()},
}));
const mockSummary = jest.fn();
const mockLedgers = jest.fn();
const mockCustomers = jest.fn();
const mockStock = jest.fn();
const mockBeats = jest.fn();
const mockToday = jest.fn();
const mockClose = jest.fn();
jest.mock('@features/restore/data/restore.remote', () => ({
  restoreRemote: {getSummary: () => mockSummary(), ledgers: () => mockLedgers()},
}));
jest.mock('@features/customers/data/customer.remote', () => ({
  customerRemote: {list: (q: unknown) => mockCustomers(q)},
}));
jest.mock('@features/stock/data/stock.remote', () => ({stockRemote: {levels: () => mockStock()}}));
jest.mock('@features/beats/data/beats.remote', () => ({beatsRemote: {list: () => mockBeats(), today: () => mockToday()}}));
jest.mock('@features/reconciliation/data/reconciliation.remote', () => ({
  reconciliationRemote: {dailyClose: (d: string, b?: string) => mockClose(d, b)},
}));

import {expenseRemote} from '@features/expense/data/expense.remote';
import {useExpenseStore} from '@features/expense/presentation/store/expense.store';
import {incomeRemote} from '@features/income/data/income.remote';
import {useIncomeStore} from '@features/income/presentation/store/income.store';
import {runRestore} from './runRestore';

const listIncome = incomeRemote.list as jest.Mock;
const listExpense = expenseRemote.list as jest.Mock;

const income = (id: string, createdAt: string): Income => ({
  id,
  amount: 100,
  category: 'Sales',
  date: '2026-01-01',
  attachment: null,
  createdAt,
  syncStatus: 'synced',
});

const expense = (id: string, createdAt: string): Expense => ({
  id,
  amount: 50,
  category: 'Fuel',
  date: '2026-01-01',
  vendor: 'HP',
  attachment: null,
  createdAt,
  syncStatus: 'synced',
});

describe('runRestore — fresh install + login', () => {
  beforeEach(() => {
    // Simulate a brand-new device: local stores start empty.
    useIncomeStore.setState({entries: [], queue: [], lastSyncedAt: null});
    useExpenseStore.setState({entries: [], queue: [], lastSyncedAt: null});
    listIncome.mockReset();
    listExpense.mockReset();
    for (const m of [mockSummary, mockLedgers, mockCustomers, mockStock, mockBeats, mockToday, mockClose]) {
      m.mockReset().mockRejectedValue(new Error('not in this test'));
    }
  });

  it('pulls the account’s cloud data into the empty local stores', async () => {
    listIncome.mockResolvedValue([
      income('i1', '2026-01-02T00:00:00Z'),
      income('i2', '2026-01-03T00:00:00Z'),
    ]);
    listExpense.mockResolvedValue([expense('e1', '2026-01-04T00:00:00Z')]);

    const progress: number[] = [];
    await runRestore({onProgress: p => progress.push(p.completed)});

    const incomes = useIncomeStore.getState().entries;
    const expenses = useExpenseStore.getState().entries;
    expect(incomes.map(e => e.id).sort()).toEqual(['i1', 'i2']);
    expect(expenses.map(e => e.id)).toEqual(['e1']);
    // lastSyncedAt is stamped so the app knows a restore happened.
    expect(useIncomeStore.getState().lastSyncedAt).not.toBeNull();
    // Progress advances from 0 to the final total.
    expect(progress[0]).toBe(0);
    expect(progress[progress.length - 1]).toBe(7); // income, expense, then the offline copy's five
  });

  it('keeps a local pending draft that the server doesn’t know about', async () => {
    const pending: Income = {...income('local-1', '2026-01-05T00:00:00Z'), syncStatus: 'pending'};
    useIncomeStore.setState({entries: [pending]});
    listIncome.mockResolvedValue([income('i1', '2026-01-02T00:00:00Z')]);
    listExpense.mockResolvedValue([]);

    await runRestore();

    const ids = useIncomeStore.getState().entries.map(e => e.id).sort();
    expect(ids).toEqual(['i1', 'local-1']); // server entry + preserved local draft
  });

  it('rejects when a critical pull fails, so the UI can show an error + retry', async () => {
    listIncome.mockRejectedValue(new Error('network'));
    listExpense.mockResolvedValue([]);

    await expect(runRestore()).rejects.toThrow('network');
    // The store is left untouched rather than half-populated.
    expect(useIncomeStore.getState().entries).toEqual([]);
  });
});

describe('runRestore — the full offline copy', () => {
  const {usePendingLedgerStore} = require('@features/customers/presentation/store/pendingLedger.store');
  const {useOfflineSnapshot, snapshotted} = require('@features/restore/store/offlineSnapshot.store');
  const {NetworkError} = require('@api/client');
  const customer = (id: string) => ({id, fullName: id, mobile: '9800000000', outstandingAmount: 0, isOverdue: false, createdAt: ''});
  const beat = (id: string) => ({id, name: id, weekdays: [0], assignedUserId: null, version: 1, assignments: [], retailers: []});

  beforeEach(() => {
    useIncomeStore.setState({entries: [], queue: [], lastSyncedAt: null});
    useExpenseStore.setState({entries: [], queue: [], lastSyncedAt: null});
    usePendingLedgerStore.setState({entries: [], cached: {}, customers: {}});
    useOfflineSnapshot.getState().clear();
    listIncome.mockReset().mockResolvedValue([income('i1', '2026-01-02T00:00:00Z')]);
    listExpense.mockReset().mockResolvedValue([]);
    // Two pages of customers, a ledger each, stock, two beats, their closes.
    mockCustomers.mockReset().mockImplementation(async (q: {cursor: string | null}) =>
      q.cursor ? {items: [customer('c3')], total: 3, nextCursor: null}
        : {items: [customer('c1'), customer('c2')], total: 3, nextCursor: '2'});
    mockLedgers.mockReset().mockResolvedValue({c1: [{id: 'l1'}, {id: 'l2'}], c2: [{id: 'l3'}]});
    mockStock.mockReset().mockResolvedValue({items: [{id: 'soap'}, {id: 'oil'}], vans: []});
    mockBeats.mockReset().mockResolvedValue([beat('north'), beat('south')]);
    mockToday.mockReset().mockResolvedValue([beat('north')]);
    mockClose.mockReset().mockImplementation(async (d: string, b?: string) => ({date: d, beatId: b ?? null}));
    mockSummary.mockReset().mockResolvedValue({incomes: 1, expenses: 0, customers: 3, ledgerEntries: 3, stockItems: 2,
      beats: 2, transactions: 1, total: 7});
  });

  it('puts customers, every ledger, stock, beats and closes on the phone, and the counts match', async () => {
    const check = await runRestore();
    expect(Object.keys(usePendingLedgerStore.getState().customers).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(usePendingLedgerStore.getState().cached.c1.map((e: {id: string}) => e.id)).toEqual(['l1', 'l2']);
    const kept = Object.keys(useOfflineSnapshot.getState().data).sort();
    expect(kept).toEqual(expect.arrayContaining(['beats:all', 'beats:today', 'stock:levels']));
    expect(kept.filter((k: string) => k.startsWith('close:'))).toHaveLength(3); // all + each beat
    expect(check.map(r => [r.labelKey, r.server, r.phone])).toEqual([
      ['restore.countIncomes', 1, 1], ['restore.countExpenses', 0, 0], ['restore.countCustomers', 3, 3],
      ['restore.countLedger', 3, 3], ['restore.countStock', 2, 2], ['restore.countBeats', 2, 2]]);
  });

  it('offline, a screen gets the copy; online, always the server', async () => {
    await runRestore();
    const fresh = await snapshotted('stock:levels', async () => ({items: [{id: 'new'}], vans: []}));
    expect(fresh.items[0].id).toBe('new'); // online: the server's answer (and it's kept)
    const offline = await snapshotted('stock:levels', async () => { throw new NetworkError('no signal'); });
    expect(offline.items[0].id).toBe('new');
    await expect(snapshotted('never:loaded', async () => { throw new NetworkError('no signal'); })).rejects.toThrow();
  });

  it("a part that didn't come down shows in the check", async () => {
    mockLedgers.mockRejectedValue(new Error('timeout'));
    const check = await runRestore();
    expect(check.find(r => r.labelKey === 'restore.countLedger')).toEqual(
      {labelKey: 'restore.countLedger', server: 3, phone: 0});
  });
});
