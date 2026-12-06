import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {BEATS_KEY} from '@features/beats/presentation/hooks';
import {LEDGER_KEY} from '@features/customers/presentation/hooks/useCustomerLedger';
import {CUSTOMERS_KEY} from '@features/customers/presentation/hooks/useCustomers';
import {ordersRemote, type OrderInput} from '@features/orders/data/orders.remote';
import {SCHEMES_KEY} from '@features/schemes/presentation/hooks';
import {STOCK_KEY} from '@features/stock/presentation/hooks';

export const ORDERS_KEY = 'orders';

export const useOrderQueue = () => useQuery({queryKey: [ORDERS_KEY, 'queue'], queryFn: ordersRemote.queue});

export const useFillRates = (from: string, to: string, enabled: boolean) =>
  useQuery({queryKey: [ORDERS_KEY, 'fill-rate', from, to], queryFn: () => ordersRemote.fillRate(from, to), enabled});

export function useOrderMutations() {
  const qc = useQueryClient();
  const refresh = (...keys: string[]) => () => {
    for (const key of [ORDERS_KEY, ...keys]) qc.invalidateQueries({queryKey: [key]});
  };
  return {
    // Booking on the beat also records the visit ("Visited — ordered").
    book: useMutation({mutationFn: (input: OrderInput) => ordersRemote.book(input), onSuccess: refresh(BEATS_KEY)}),
    load: useMutation({
      mutationFn: ({id, vanUserId}: {id: string; vanUserId: string | null}) => ordersRemote.load(id, vanUserId),
      onSuccess: refresh(),
    }),
    // Billing at dispatch: stock, the retailer's balance, the beat and the scheme log change.
    bill: useMutation({
      mutationFn: ({id, clientId, lines, acknowledgeOverLimit}: {id: string; clientId: string;
        lines: {itemId: string; quantity: string}[]; acknowledgeOverLimit?: boolean}) =>
        ordersRemote.bill(id, clientId, lines, acknowledgeOverLimit),
      onSuccess: refresh(STOCK_KEY, CUSTOMERS_KEY, LEDGER_KEY, BEATS_KEY, SCHEMES_KEY, 'items'),
    }),
    cancel: useMutation({mutationFn: (id: string) => ordersRemote.cancel(id), onSuccess: refresh()}),
    setRates: useMutation({
      mutationFn: ({id, lines}: {id: string; lines: {itemId: string; rate: string | null}[]}) =>
        ordersRemote.setRates(id, lines),
      onSuccess: refresh(),
    }),
  };
}
