import {useQuery} from '@tanstack/react-query';
import React, {useState} from 'react';
import {Alert, Pressable, RefreshControl, ScrollView, View} from 'react-native';

import {downloadAndShare} from '@api/download';
import {Button, EmptyState, ErrorState, Screen, Skeleton, Text} from '@components/ui';
import type {BeatProgress} from '@features/beats/data/beats.remote';
import {reasonLabel} from '@features/beats/presentation/components/VisitOutcomeSheet';
import {adherenceRemote, type AdherenceReport, type LocationFlag, type VisitLocationFlag} from '@features/reports/data/adherence.remote';
import {useT, type TKey} from '@/i18n';
import {formatDisplayDate, formatTimestamp, todayIST} from '@utils/date';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Monday of the week `days` away from `day` (YYYY-MM-DD). */
function monday(day: string, days = 0): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Beat performance (W3): per salesman, this week against last — adherence
 * (visited ÷ planned shops), productive calls (ordered ÷ visited) and strike
 * rate (ordered ÷ planned), per beat, with the reasons given. All counted by
 * the server; Excel / PDF carry the same numbers.
 */
export function BeatAdherenceScreen(): React.JSX.Element {
  const t = useT();
  const thisMonday = monday(todayIST());
  const [week, setWeek] = useState(thisMonday);
  const report = useQuery<AdherenceReport>({queryKey: ['beat-adherence', week], queryFn: () => adherenceRemote.report(week)});
  const [busy, setBusy] = useState<'xlsx' | 'pdf' | null>(null);
  const r: AdherenceReport | undefined = report.data;

  const download = async (kind: 'xlsx' | 'pdf') => {
    setBusy(kind);
    try {
      await downloadAndShare(adherenceRemote.path(week, kind), `Beat_adherence_${week}.${kind}`,
        kind === 'xlsx' ? XLSX_MIME : 'application/pdf');
    } catch (e) {
      Alert.alert(t('account.exportErrorTitle'), e instanceof Error ? e.message : t('common.tryAgainMsg'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen scroll={false}>
      <ScrollView contentContainerStyle={{paddingVertical: 24, paddingBottom: 40}}
        refreshControl={<RefreshControl refreshing={report.isRefetching} onRefresh={() => report.refetch()} />}>
        <Text variant="title">{t('adherence.title')}</Text>
        <Text variant="caption" className="mt-1">{t('adherence.hint')}</Text>

        <View className="mt-4 flex-row items-center justify-between rounded-2xl bg-white p-3">
          <Pressable accessibilityLabel={t('adherence.prevWeek')} onPress={() => setWeek(monday(week, -7))} hitSlop={8} className="px-3 py-1">
            <Text className="text-lg font-bold text-primary">‹</Text>
          </Pressable>
          <Text testID="adherence-week" className="text-base font-semibold text-slate-900">
            {t('adherence.weekOf', {date: formatDisplayDate(week)})}
          </Text>
          <Pressable accessibilityLabel={t('adherence.nextWeek')} disabled={week >= thisMonday}
            onPress={() => setWeek(monday(week, 7))} hitSlop={8} className="px-3 py-1">
            <Text className={`text-lg font-bold ${week >= thisMonday ? 'text-slate-300' : 'text-primary'}`}>›</Text>
          </Pressable>
        </View>

        {report.isLoading ? <Skeleton className="mt-4 h-32 w-full" />
          : report.isError ? <ErrorState onRetry={() => report.refetch()} retrying={report.isFetching} />
          : r && r.salesmen.length === 0 ? <EmptyState icon="🗺️" title={t('adherence.empty')} />
          : null}

        {r && r.salesmen.length > 0 ? (
          <>
            <Card testID="adherence-total" title={t('adherence.allSalesmen')} now={r.total.thisWeek} before={r.total.lastWeek} />
            {r.salesmen.map(s => (
              <View key={s.userId} testID={`salesman-${s.userId}`}>
                <Card title={s.name} now={s.thisWeek} before={s.lastWeek} />
                {s.beats.map(b => (
                  <Text key={b.beatId} className="mt-1 px-1 text-sm text-slate-700">
                    {b.beatName}: {t('adherence.rates', {adherence: b.thisWeek.adherence, productive: b.thisWeek.productive,
                      strike: b.thisWeek.strike})}
                  </Text>
                ))}
                {Object.keys(s.reasons.notVisited).length + Object.keys(s.reasons.noOrder).length > 0 ? (
                  <Text testID={`reasons-${s.userId}`} variant="caption" className="mt-1 px-1">
                    {t('adherence.reasonsNotVisited')}: {Object.entries(s.reasons.notVisited)
                      .map(([code, n]) => `${reasonLabel(t, code)} ${n}`).join(' · ') || '—'}
                    {'\n'}{t('adherence.reasonsNoOrder')}: {Object.entries(s.reasons.noOrder)
                      .map(([code, n]) => `${reasonLabel(t, code)} ${n}`).join(' · ') || '—'}
                  </Text>
                ) : null}
                {s.visitLocations?.length ? <VisitLocations userId={s.userId} rows={s.visitLocations} /> : null}
              </View>
            ))}
            <View className="mt-6 flex-row" style={{gap: 8}}>
              <Button testID="adherence-xlsx" title={t('adherence.excel')} variant="secondary" className="flex-1" fullWidth={false}
                loading={busy === 'xlsx'} disabled={busy !== null} onPress={() => download('xlsx')} />
              <Button testID="adherence-pdf" title={t('adherence.pdf')} variant="secondary" className="flex-1" fullWidth={false}
                loading={busy === 'pdf'} disabled={busy !== null} onPress={() => download('pdf')} />
            </View>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

function Card({title, now, before, testID}: {title: string; now: BeatProgress; before: BeatProgress; testID?: string}) {
  const t = useT();
  return (
    <View testID={testID} className="mt-4 rounded-2xl bg-slate-900 p-4">
      <Text className="text-base font-bold text-white">{title}</Text>
      <Text className="mt-1 text-sm text-slate-300">
        {t('adherence.visitedOf', {visited: now.visited, planned: now.planned, ordered: now.ordered})}
      </Text>
      <View className="mt-3 flex-row" style={{gap: 8}}>
        <Rate label={t('adherence.adherence')} value={now.adherence} last={before.adherence} />
        <Rate label={t('adherence.productive')} value={now.productive} last={before.productive} />
        <Rate label={t('adherence.strike')} value={now.strike} last={before.strike} />
      </View>
    </View>
  );
}

function Rate({label, value, last}: {label: string; value: string; last: string}) {
  const t = useT();
  return (
    <View className="flex-1 rounded-xl bg-white/5 p-2">
      <Text className="text-xs text-slate-400">{label}</Text>
      <Text className="text-xl font-bold text-white">{value}%</Text>
      <Text className="text-xs text-slate-400">{t('adherence.lastWeek', {value: last})}</Text>
    </View>
  );
}

const FLAG_ICON: Record<LocationFlag, string> = {at_outlet: '🟢', elsewhere: '🔴', no_shop_location: '⚪', not_captured: '⚪'};
const FLAGS: LocationFlag[] = ['at_outlet', 'elsewhere', 'not_captured', 'no_shop_location'];
const distance = (m: number) => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);

/** W7: a flag per visit — at the outlet, elsewhere, or not captured. No map, no trail. */
function VisitLocations({userId, rows}: {userId: string; rows: VisitLocationFlag[]}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const counts = FLAGS.map(f => [f, rows.filter(r => r.flag === f).length] as const).filter(([, n]) => n > 0);
  const label = (r: VisitLocationFlag) =>
    r.flag === 'not_captured' ? `${t('visitLoc.flag.not_captured')}: ${t(`visitLoc.missing.${r.reason ?? 'not_sent'}` as TKey)}`
      : r.flag === 'elsewhere' ? `${t('visitLoc.flag.elsewhere')} (${distance(r.metres ?? 0)})`
      : t(`visitLoc.flag.${r.flag}` as TKey);
  return (
    <View className="mt-2 rounded-xl bg-white p-3">
      <Pressable testID={`locations-${userId}`} accessibilityRole="button" onPress={() => setOpen(!open)}>
        <Text className="text-sm font-semibold text-slate-900">📍 {t('visitLoc.reportTitle')} {open ? '▴' : '▾'}</Text>
        <Text variant="caption">{counts.map(([f, n]) => `${FLAG_ICON[f]} ${t(`visitLoc.flag.${f}` as TKey)} ${n}`).join(' · ')}</Text>
      </Pressable>
      {open ? rows.map(r => (
        <Text key={r.visitId} testID={`loc-${r.visitId}`} className="mt-1 text-xs text-slate-700">
          {formatTimestamp(r.visitedAt)} · {r.customerName} — {FLAG_ICON[r.flag]} {label(r)}
        </Text>
      )) : null}
    </View>
  );
}
