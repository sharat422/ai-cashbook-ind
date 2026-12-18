import {apiRequest} from '@api/client';
import {ledgerRemote} from './ledger.remote';

jest.mock('@api/client', () => ({apiRequest: jest.fn()}));

test('replaying a GST sale sends one ledger request with the same source and key each time', async () => {
  const append = jest.spyOn(FormData.prototype, 'append');
  const request = apiRequest as jest.Mock;
  request.mockResolvedValue({id: 'invoice', type: 'credit', amount: 118, date: '2026-12-18'});
  try {
    for (let i = 0; i < 2; i++) {
      append.mockClear();
      const result = await ledgerRemote.add('shop', {
        type: 'credit', amount: 100, date: '2026-12-18',
        gst: {itemId: 'soap', location: 'van', vanUserId: 'rep', rate: '18',
          hsn: '3401', quantity: '10', uqc: 'PCS', priceIncludesGst: false},
      }, 'offline-key');
      expect(result.id).toBe('invoice');
      expect(request).toHaveBeenCalledTimes(i + 1);
      expect(request).toHaveBeenLastCalledWith('/customers/shop/ledger', expect.objectContaining({method: 'POST'}));
      expect(append.mock.calls).toEqual(expect.arrayContaining([
        ['client_id', 'offline-key'], ['item_id', 'soap'], ['quantity', '10'],
        ['location', 'van'], ['van_user_id', 'rep'], ['uqc', 'PCS'],
      ]));
    }
  } finally {
    append.mockRestore();
  }
});
