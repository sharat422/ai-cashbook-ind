import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {BEATS_KEY} from '@features/beats/presentation/hooks';
import {LEDGER_KEY} from '@features/customers/presentation/hooks/useCustomerLedger';
import {CUSTOMERS_KEY} from '@features/customers/presentation/hooks/useCustomers';
import {deliveriesRemote, type DeliveryInput, type DeliveryStatus, type DriverDay} from '@features/deliveries/data/deliveries.remote';
import {ORDERS_KEY} from '@features/orders/presentation/hooks';
import {SCHEMES_KEY} from '@features/schemes/presentation/hooks';
import {STOCK_KEY} from '@features/stock/presentation/hooks';

export const DELIVERIES_KEY = 'deliveries';

export const makeDeliveryClientId = (): string => `pod_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

export const useDriverDay = (date: string, userId?: string) =>
  useQuery<DriverDay>({queryKey: [DELIVERIES_KEY, 'day', date, userId ?? 'me'], queryFn: () => deliveriesRemote.day(date, userId)});

export const useDeliveryStatus = (date: string) =>
  useQuery<DeliveryStatus>({queryKey: [DELIVERIES_KEY, 'status', date], queryFn: () => deliveriesRemote.status(date)});

export function useDeliveryMutations() {
  const qc = useQueryClient();
  const refresh = (...keys: string[]) => () => {
    for (const key of [DELIVERIES_KEY, ...keys]) qc.invalidateQueries({queryKey: [key]});
  };
  return {
    // What comes back at the door is a return bill: stock, the retailer's balance and the order change.
    record: useMutation({
      mutationFn: (input: DeliveryInput) => deliveriesRemote.record(input),
      onSuccess: refresh(ORDERS_KEY, STOCK_KEY, CUSTOMERS_KEY, LEDGER_KEY, BEATS_KEY, SCHEMES_KEY),
    }),
    close: useMutation({
      mutationFn: ({date, userId}: {date: string; userId?: string}) => deliveriesRemote.close(date, userId),
      onSuccess: refresh(),
    }),
  };
}
