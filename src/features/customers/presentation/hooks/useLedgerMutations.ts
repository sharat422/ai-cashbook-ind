import {useMutation, useQueryClient} from '@tanstack/react-query';
import {Alert} from 'react-native';

import {ledgerRemote} from '@features/customers/data/ledger.remote';
import {ledgerUseCases} from '@features/customers/di';
import type {LedgerEntry} from '@features/customers/domain/ledger';
import type {LedgerEntryInput} from '@features/customers/domain/usecases/ledger';
import {tNow} from '@/i18n';
import {formatINR} from '@utils/currency';
import {formatDisplayDate} from '@utils/date';
import {BILLS_KEY} from './useCustomerBills';
import {CUSTOMERS_KEY} from './useCustomers';
import {LEDGER_KEY} from './useCustomerLedger';

type EntryInput = LedgerEntryInput;

/** Saved, but its bank/cheque reference repeats an earlier payment: say so. */
export function warnIfDuplicateReference(entry: LedgerEntry): void {
  const w = entry.warning;
  if (!w) return;
  Alert.alert(tNow('payments.duplicateRefTitle'), tNow(w.numberOnly ? 'payments.duplicateRefNumberOnlyMsg' : 'payments.duplicateRefMsg', {
    amount: formatINR(Number(w.amount)), customer: w.customerName, date: formatDisplayDate(w.date),
  }));
}

/**
 * Add-credit / receive-payment mutations for a customer. On success both the
 * ledger and the customer list (outstanding amount) are invalidated.
 */
export function useLedgerMutations(customerId: string) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    queryClient.invalidateQueries({queryKey: [LEDGER_KEY, customerId]});
    queryClient.invalidateQueries({queryKey: [CUSTOMERS_KEY]});
    queryClient.invalidateQueries({queryKey: [BILLS_KEY, customerId]});
  };

  const refreshInvoice = () => {
    invalidate();
    queryClient.invalidateQueries({queryKey: ['stock']});
  };

  const addCredit = useMutation<LedgerEntry, Error, EntryInput>({
    mutationFn: input => ledgerUseCases.addCredit(customerId, input),
    onSuccess: (entry, input) => {
      if (input.gst && entry.syncStatus !== 'pending') {
        refreshInvoice();
      } else {
        invalidate();
      }
    },
  });

  const receivePayment = useMutation<LedgerEntry, Error, EntryInput>({
    mutationFn: input => ledgerUseCases.receivePayment(customerId, input),
    onSuccess: entry => {
      invalidate();
      warnIfDuplicateReference(entry);
    },
  });

  const issueInvoice = useMutation<LedgerEntry, Error, string>({
    mutationFn: entryId => ledgerRemote.issue(customerId, entryId), onSuccess: refreshInvoice,
  });
  const cancelInvoice = useMutation<LedgerEntry, Error, string>({
    mutationFn: entryId => ledgerRemote.cancel(customerId, entryId), onSuccess: refreshInvoice,
  });
  const deleteDraft = useMutation<void, Error, string>({
    mutationFn: entryId => ledgerRemote.deleteDraft(customerId, entryId), onSuccess: invalidate,
  });

  return {addCredit, receivePayment, issueInvoice, cancelInvoice, deleteDraft};
}
