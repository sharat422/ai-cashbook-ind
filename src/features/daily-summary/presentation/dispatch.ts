import {dailySummaryUseCases} from '@features/daily-summary/di';
import {
  formatSummaryMessage,
  formatSummaryTitle,
} from '@features/daily-summary/domain/format';
import {useSummarySettingsStore} from '@features/daily-summary/presentation/store/summarySettings.store';
import {notificationService} from '@/services/notifications';
import {todayIST} from '@utils/date';

/**
 * Generate today's summary and deliver it through every available channel
 * (in-app today; WhatsApp once enabled), then record that today is done.
 */
export async function sendDailySummaryNow(): Promise<string[]> {
  const date = todayIST();
  const summary = await dailySummaryUseCases.getForDate(date);
  const delivered = await notificationService.notify({
    title: formatSummaryTitle(summary),
    body: formatSummaryMessage(summary),
    data: {type: 'daily-summary', date},
  });
  useSummarySettingsStore.getState().setLastSentDate(date);
  return delivered;
}
