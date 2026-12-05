import {apiRequest} from '@api/client';
import {toLedgerEntry, type LedgerEntryDto} from '@features/customers/data/ledger.dto';
import type {LedgerEntry} from '@features/customers/domain/ledger';
import type {RestoreSummary} from '@features/restore/domain/entities';

interface RestoreSummaryDto {
  incomes: number;
  expenses: number;
  customers: number;
  ledger_entries: number;
  stock_items?: number;
  beats?: number;
  transactions: number;
  total: number;
}

/**
 * Remote data source for the restore flow.
 *   GET /api/v1/restore/summary -> counts of the account's cloud data
 *   GET /api/v1/restore/ledger  -> every customer's ledger, for the offline copy
 */
export const restoreRemote = {
  async getSummary(): Promise<RestoreSummary> {
    const dto = await apiRequest<RestoreSummaryDto>('/restore/summary', {
      method: 'GET',
    });
    return {
      incomes: dto.incomes,
      expenses: dto.expenses,
      customers: dto.customers,
      ledgerEntries: dto.ledger_entries,
      stockItems: dto.stock_items ?? 0,
      beats: dto.beats ?? 0,
      transactions: dto.transactions,
      total: dto.total,
    };
  },

  /** Every customer's ledger, as each customer's own ledger call returns it. */
  async ledgers(): Promise<Record<string, LedgerEntry[]>> {
    const dto = await apiRequest<{ledgers: Record<string, LedgerEntryDto[]>}>('/restore/ledger', {method: 'GET'});
    return Object.fromEntries(Object.entries(dto.ledgers ?? {}).map(([id, rows]) => [id, rows.map(toLedgerEntry)]));
  },
};
