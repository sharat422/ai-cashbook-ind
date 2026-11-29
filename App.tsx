/**
 * Smart CashBook
 * Root application component.
 *
 * @format
 */

import './global.css';

import React from 'react';
import {StatusBar} from 'react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';

import {ErrorBoundary} from '@components/ui';
import {QueryProvider} from '@/providers/QueryProvider';
import {VisitSyncManager} from '@features/beats/presentation/VisitSyncManager';
import {StockSyncManager} from '@features/stock/presentation/StockSyncManager';
import {CreditSyncManager} from '@features/customers/presentation/CreditSyncManager';
import {ServerNotificationsPuller} from '@features/notifications/presentation/ServerFeed';
import {ExpenseSyncManager} from '@features/expense/presentation/ExpenseSyncManager';
import {OfflineSyncManager} from '@features/income/presentation/OfflineSyncManager';
import {LockGate} from '@features/security/presentation/LockGate';
import {RootNavigator} from '@navigation/RootNavigator';

function App(): React.JSX.Element {
  return (
    <SafeAreaProvider>
      <QueryProvider>
        <StatusBar barStyle="dark-content" backgroundColor="#F5F6FF" />
        {/* Keep the offline queues syncing in the background. */}
        <OfflineSyncManager />
        <ExpenseSyncManager />
        <CreditSyncManager />
        <VisitSyncManager />
        <StockSyncManager />
        {/* The server's notifications (daily summary, failed reminders, recurring recorded) into the inbox. */}
        <ServerNotificationsPuller />
        <ErrorBoundary>
          <LockGate>
            <RootNavigator />
          </LockGate>
        </ErrorBoundary>
      </QueryProvider>
    </SafeAreaProvider>
  );
}

export default App;
