import {apiRequest, NetworkError} from '@api/client';
import {khataRepository} from './khata.repository';

jest.mock('@api/client', () => ({
  apiRequest: jest.fn(),
  NetworkError: class NetworkError extends Error {},
}));

const filters = {from: '2026-12-01', to: '2026-12-18', branch: 'all', business: 'all'};

it('does not invent zeros, debt or receipts when the ledger is unavailable', async () => {
  (apiRequest as jest.Mock).mockRejectedValueOnce(new NetworkError());
  expect(await khataRepository.getSummary(filters)).toEqual({source: 'local'});
});

it('preserves real server zeros and distinguishes them from network failures', async () => {
  (apiRequest as jest.Mock).mockResolvedValueOnce({
    total_receivable: 0, total_payable: 0, overdue_amount: 0, today_collections: 500.5,
    top_defaulters: [], trend: [],
  });
  expect(await khataRepository.getSummary(filters)).toMatchObject({
    source: 'remote', totalReceivable: 0, todayCollections: 500.5,
  });
});

it('does not hide permission failures behind offline copy', async () => {
  (apiRequest as jest.Mock).mockRejectedValueOnce(new Error('Permission denied'));
  await expect(khataRepository.getSummary(filters)).rejects.toThrow('Permission denied');
});
