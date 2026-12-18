import {NetworkError} from '@api/client';
import type {
  KhataFilters,
  KhataSummary,
} from '@features/khata/domain/entities';
import type {KhataRepository} from '@features/khata/domain/repository';
import {khataRemote} from './khata.remote';

/** Only the server has the full ledger. Never substitute income and expenses. */
export const khataRepository: KhataRepository = {
  async getSummary(filters: KhataFilters): Promise<KhataSummary> {
    try {
      return await khataRemote.getSummary(filters);
    } catch (err) {
      if (err instanceof NetworkError) {
        return {source: 'local'};
      }
      throw err;
    }
  },
};
