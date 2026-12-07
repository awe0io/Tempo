import { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { NativeSymbol, type NativeSymbolName } from '../components/NativeControls';
import { ProgressRing } from '../components/ProgressRing';
import { buildFocusStats, dayKey, type FocusWeek, type HeatCell } from '../focusStats';
import { formatDate, isChineseLanguage, t, weekdayLabels } from '../i18n';
import { grouped, radius, type TempoTheme } from '../theme';
import type { FocusSession, PomodoroState } from '../types';

const WEEK_CHART_HEIGHT = 124;
const HOUR_CHART_HEIGHT = 56;
const HEATMAP_WEEKS = 16;

/**
 * Focus statistics, read top to bottom from now to all time: today against
 * the goal, this week against last week, the long view as a heatmap, when in
 * the day focus happens, and the latest sessions.
 */
export function FocusStatistics({ theme, state, mondayFirst }: { theme: TempoTheme; state: PomodoroState; mondayFirst: boolean }) {
  const today = dayKey(new Date());
  const stats = useMemo(() => buildFocusStats(state.focusHistory, new Date(), mondayFirst, HEATMAP_WEEKS), [state.focusHistory, mondayFirst, today]);
  const goal = Math.max(1, state.dailyFocusGoal);
  const goalSeconds = goal * Math.max(1, state.focusMinutes) * 60;
  const empty = state.focusHistory.length === 0;
  const remaining = Math.max(0, goal - stats.today.sessions);

  return <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.page}>
    <Text style={[styles.title, { color: theme.text }]}>{t('focus.statistics')}</Text>

    <View style={[styles.card, styles.todayCard, { backgroundColor: theme.surface }]}>
      <ProgressRing theme={theme} progress={stats.today.sessions / goal} size={88} stroke={9} beat={false} label={t('focus.goalOf', { completed: stats.today.sessions, goal })}>
        <Text style={[styles.ringValue, { color: theme.text }]}>{stats.today.sessions}<Text style={[styles.ringGoal, { color: theme.tertiary }]}>/{goal}</Text></Text>
      </ProgressRing>
      <View style={styles.todayCopy}>
        <Text style={[styles.caption, { color: theme.secondary }]}>{t('focus.today')}</Text>
        <Text style={[styles.todayValue, { color: theme.text }]}>{formatDuration(stats.today.seconds)}</Text>
        <View style={styles.goalLine}>
          {remaining === 0 ? <NativeSymbol name="checkmark.circle.fill" color={theme.success} size={13} containerSize={16} /> : null}
          <Text style={[styles.goalText, { color: remaining === 0 ? theme.success : theme.secondary }]}>{remaining === 0 ? t('focus.goalDone') : t('focus.goalRemaining', { count: remaining })}</Text>
        </View>
      </View>
    </View>

    {empty ? <View style={[styles.card, styles.emptyCard, { backgroundColor: theme.surface }]}>
      <NativeSymbol name="chart.bar.fill" color={theme.tertiary} size={28} containerSize={40} />
      <Text style={[styles.emptyTitle, { color: theme.text }]}>{t('focus.emptyTitle')}</Text>
      <Text style={[styles.emptyMessage, { color: theme.secondary }]}>{t('focus.emptyMessage')}</Text>
    </View> : <>
      <SectionTitle theme={theme} title={t('focus.thisWeek')} />
      <View style={[styles.card, { backgroundColor: theme.surface }]}>
        <WeekHeader theme={theme} week={stats.week} />
        <WeekChart theme={theme} week={stats.week} goalSeconds={goalSeconds} mondayFirst={mondayFirst} />
      </View>

      <View style={styles.tiles}>
        <StatTile theme={theme} symbol="flame.fill" color={theme.warning} label={t('focus.streak')} value={String(stats.streak)} unit={t('focus.dayUnit')} />
        <StatTile theme={theme} symbol="clock.fill" color={theme.accent} label={t('focus.allTime')} value={formatCompact(stats.totalSeconds)} detail={t('focus.pomodoroCount', { count: stats.totalSessions })} />
        <StatTile theme={theme} symbol="stopwatch.fill" color={theme.accent} label={t('focus.longest')} value={stats.longestSeconds ? formatCompact(stats.longestSeconds) : t('focus.noneYet')} />
        <StatTile theme={theme} symbol="checkmark.seal.fill" color={theme.success} label={t('focus.completionRate')} value={stats.completionRate === null ? t('focus.noneYet') : `${Math.round(stats.completionRate * 100)}%`} detail={stats.interrupted ? t('focus.interruptedCount', { count: stats.interrupted }) : undefined} />
      </View>

      <SectionTitle theme={theme} title={t('focus.heatmap')} />
      <View style={[styles.card, { backgroundColor: theme.surface }]}>
        <Heatmap theme={theme} columns={stats.heatmap} />
        <View style={styles.legend}>
          <Text style={[styles.legendText, styles.legendCount, { color: theme.secondary }]}>{t('focus.activeDays', { count: stats.activeDays })}</Text>
          <Text style={[styles.legendText, { color: theme.tertiary }]}>{t('focus.less')}</Text>
          {[0, 1, 2, 3, 4].map((level) => <View key={level} style={[styles.legendCell, { backgroundColor: heatColor(theme, level as HeatCell['level']) }]} />)}
          <Text style={[styles.legendText, { color: theme.tertiary }]}>{t('focus.more')}</Text>
        </View>
      </View>

      {stats.peakHour !== null ? <>
        <SectionTitle theme={theme} title={t('focus.timeOfDay')} />
        <View style={[styles.card, { backgroundColor: theme.surface }]}>
          <Text style={[styles.peak, { color: theme.text }]}>{t('focus.peakHour', { hour: hourLabel(stats.peakHour) })}</Text>
          <HourChart theme={theme} hours={stats.hours} peakHour={stats.peakHour} />
        </View>
      </> : null}

      <SectionTitle theme={theme} title={t('focus.recent')} />
      <View style={[styles.card, styles.listCard, { backgroundColor: theme.surface }]}>
        {stats.recent.map((session, index) => <SessionRow key={session.id} theme={theme} session={session} last={index === stats.recent.length - 1} />)}
      </View>
    </>}
  </ScrollView>;
}

function SectionTitle({ theme, title }: { theme: TempoTheme; title: string }) {
  return <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.secondary }]}>{title}</Text>;
}

function WeekHeader({ theme, week }: { theme: TempoTheme; week: FocusWeek }) {
  // Only a real comparison: nothing last week gives no meaningful percentage.
  const change = week.previousTotal > 0 ? Math.round((week.total - week.previousTotal) / week.previousTotal * 100) : null;
  const up = (change ?? 0) >= 0;
  return <View style={styles.weekHeader}>
    <View style={styles.weekTotals}>
      <Text style={[styles.weekValue, { color: theme.text }]}>{formatDuration(week.total)}</Text>
      <Text style={[styles.caption, { color: theme.secondary }]}>{t('focus.dailyAverage', { value: formatDuration(week.average) })}</Text>
    </View>
    {change !== null ? <View style={styles.change}>
      <View style={[styles.changePill, { backgroundColor: up ? `${theme.success}24` : theme.surfaceMuted }]}>
        <NativeSymbol name={up ? 'arrow.up.right' : 'arrow.down.right'} color={up ? theme.success : theme.secondary} size={11} containerSize={14} />
        <Text style={[styles.changeText, { color: up ? theme.success : theme.secondary }]}>{Math.abs(change)}%</Text>
      </View>
      <Text style={[styles.changeCaption, { color: theme.tertiary }]}>{t('focus.vsLastWeek')}</Text>
    </View> : null}
  </View>;
}

function WeekChart({ theme, week, goalSeconds, mondayFirst }: { theme: TempoTheme; week: FocusWeek; goalSeconds: number; mondayFirst: boolean }) {
  const labels = weekdayLabels(mondayFirst);
  const peak = Math.max(goalSeconds, ...week.days.map((day) => day.seconds), 1);
  const goalTop = WEEK_CHART_HEIGHT * (1 - goalSeconds / peak);
  return <View style={styles.weekChart}>
    <View style={[styles.weekPlot, { height: WEEK_CHART_HEIGHT }]}>
      <View style={[styles.goalRule, { top: goalTop, backgroundColor: theme.separator }]} />
      <Text style={[styles.goalLabel, { top: goalTop - 16, color: theme.tertiary }]}>{t('focus.goalLine')}</Text>
      <View style={styles.bars}>
        {week.days.map((day) => {
          const height = day.seconds > 0 ? Math.max(6, WEEK_CHART_HEIGHT * day.seconds / peak) : 4;
          const color = day.isFuture || day.seconds === 0 ? theme.surfaceMuted : day.seconds >= goalSeconds ? theme.accent : `${theme.accent}8C`;
          return <View key={day.date.toISOString()} accessible accessibilityLabel={`${formatDate(day.date, { weekday: 'long' })} ${formatDuration(day.seconds)}`} style={styles.barColumn}>
            <View style={[styles.bar, { height, backgroundColor: color }]} />
          </View>;
        })}
      </View>
    </View>
    <View style={styles.dayLabels}>
      {week.days.map((day, index) => <Text key={day.date.toISOString()} style={[styles.dayLabel, { color: day.isToday ? theme.accent : theme.tertiary, fontWeight: day.isToday ? '700' : '500' }]}>{labels[index]}</Text>)}
    </View>
  </View>;
}

function StatTile({ theme, symbol, color, label, value, unit, detail }: { theme: TempoTheme; symbol: NativeSymbolName; color: string; label: string; value: string; unit?: string; detail?: string }) {
  return <View accessible accessibilityLabel={[label, value, unit, detail].filter(Boolean).join(' ')} style={[styles.tile, { backgroundColor: theme.surface }]}>
    <View style={styles.tileHeader}>
      <NativeSymbol name={symbol} color={color} size={13} containerSize={16} />
      <Text style={[styles.tileLabel, { color: theme.secondary }]}>{label}</Text>
    </View>
    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.tileValue, { color: theme.text }]}>{value}{unit ? <Text style={[styles.tileUnit, { color: theme.secondary }]}> {unit}</Text> : null}</Text>
    <Text numberOfLines={1} style={[styles.tileDetail, { color: theme.tertiary }]}>{detail ?? ' '}</Text>
  </View>;
}

function Heatmap({ theme, columns }: { theme: TempoTheme; columns: HeatCell[][] }) {
  // A month's name sits over the week its first day falls in.
  const months = columns.map((column, index) => {
    const first = column.find((cell) => cell.date.getDate() === 1);
    if (first) return formatDate(first.date, { month: 'short' });
    const nextLabel = columns.findIndex((other, otherIndex) => otherIndex > index && other.some((cell) => cell.date.getDate() === 1));
    return index === 0 && (nextLabel === -1 || nextLabel > 2) ? formatDate(column[0]!.date, { month: 'short' }) : '';
  });
  return <View>
    <View style={styles.monthRow}>
      {months.map((month, index) => <View key={index} style={styles.monthCell}>{month ? <Text numberOfLines={1} style={[styles.monthLabel, { color: theme.tertiary }]}>{month}</Text> : null}</View>)}
    </View>
    <View style={styles.heatmap}>
      {columns.map((column, index) => <View key={index} style={styles.heatColumn}>
        {column.map((cell) => <View
          key={cell.date.toISOString()}
          accessible={!cell.isFuture}
          accessibilityLabel={`${formatDate(cell.date, { month: 'long', day: 'numeric' })} ${formatDuration(cell.seconds)}`}
          style={[styles.heatCell, { backgroundColor: cell.isFuture ? 'transparent' : heatColor(theme, cell.level) }]}
        />)}
      </View>)}
    </View>
  </View>;
}

function HourChart({ theme, hours, peakHour }: { theme: TempoTheme; hours: number[]; peakHour: number }) {
  const peak = Math.max(1, ...hours);
  return <View>
    <View style={[styles.hourBars, { height: HOUR_CHART_HEIGHT }]}>
      {hours.map((seconds, hour) => <View key={hour} style={styles.hourColumn}>
        <View style={[styles.hourBar, {
          height: seconds > 0 ? Math.max(4, HOUR_CHART_HEIGHT * seconds / peak) : 2,
          backgroundColor: seconds === 0 ? theme.surfaceMuted : hour === peakHour ? theme.accent : `${theme.accent}73`,
        }]} />
      </View>)}
    </View>
    <View style={styles.hourAxis}>
      {[0, 6, 12, 18].map((hour) => <Text key={hour} style={[styles.hourLabel, { color: theme.tertiary }]}>{hourLabel(hour)}</Text>)}
    </View>
  </View>;
}

function SessionRow({ theme, session, last }: { theme: TempoTheme; session: FocusSession; last: boolean }) {
  const started = new Date(session.startedAt);
  const ended = new Date(session.endedAt);
  const day = dayLabel(ended);
  const time = formatDate(started, { hour: '2-digit', minute: '2-digit' });
  return <View accessible accessibilityLabel={`${day} ${time}, ${formatDuration(session.durationSeconds)}, ${session.completed ? t('focus.sessionCompleted') : t('focus.sessionStopped')}`} style={styles.sessionRow}>
    <NativeSymbol name={session.completed ? 'checkmark.circle.fill' : 'xmark.circle.fill'} color={session.completed ? theme.success : theme.tertiary} size={20} containerSize={28} />
    <View style={styles.sessionCopy}>
      <Text style={[styles.sessionTitle, { color: theme.text }]}>{day} · {time}</Text>
      <Text style={[styles.sessionDetail, { color: theme.secondary }]}>{session.completed ? t('focus.sessionCompleted') : t('focus.sessionStopped')}</Text>
    </View>
    <Text style={[styles.sessionDuration, { color: theme.text }]}>{formatDuration(session.durationSeconds)}</Text>
    {!last ? <View style={[styles.sessionDivider, { backgroundColor: theme.separator }]} /> : null}
  </View>;
}

function heatColor(theme: TempoTheme, level: HeatCell['level']) {
  return [theme.surfaceMuted, `${theme.accent}47`, `${theme.accent}80`, `${theme.accent}BF`, theme.accent][level];
}

function hourLabel(hour: number) {
  return isChineseLanguage() ? t('focus.hour', { hour }) : formatDate(new Date(2024, 0, 1, hour), { hour: 'numeric' });
}

function dayLabel(date: Date) {
  const key = dayKey(date);
  const now = new Date();
  if (key === dayKey(now)) return t('tasks.today');
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === dayKey(yesterday)) return t('tasks.yesterday');
  return formatDate(date, { month: 'short', day: 'numeric', weekday: 'short' });
}

/** "45 分钟", "1 小时 15 分钟": for one day or one session. */
function formatDuration(seconds: number) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('focus.minutes', { count: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? t('focus.hoursMinutes', { hours, minutes: rest }) : t('focus.hours', { count: hours });
}

/** "45 分钟", "32.5 小时": short enough for a tile. */
function formatCompact(seconds: number) {
  return seconds < 3600 ? t('focus.minutes', { count: Math.round(seconds / 60) }) : t('focus.hours', { count: Math.round(seconds / 360) / 10 });
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: grouped.inset, paddingTop: 8, paddingBottom: 50 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -.4, marginBottom: 16 },
  card: { borderRadius: radius.card, padding: 18 },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  sectionTitle: { fontSize: 13, lineHeight: 18, fontWeight: '400', marginTop: 24, marginBottom: 7, paddingHorizontal: grouped.content },

  todayCard: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  ringValue: { fontSize: 24, lineHeight: 28, fontWeight: '700', letterSpacing: -.6, fontVariant: ['tabular-nums'] },
  ringGoal: { fontSize: 14, fontWeight: '600', letterSpacing: 0 },
  todayCopy: { flex: 1, minWidth: 0 },
  todayValue: { fontSize: 26, lineHeight: 32, fontWeight: '700', letterSpacing: -.6, marginTop: 2, fontVariant: ['tabular-nums'] },
  goalLine: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 4 },
  goalText: { flexShrink: 1, fontSize: 14, lineHeight: 19 },

  emptyCard: { alignItems: 'center', marginTop: 12, paddingVertical: 32 },
  emptyTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600', marginTop: 10 },
  emptyMessage: { fontSize: 14, lineHeight: 20, textAlign: 'center', marginTop: 4 },

  weekHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  weekTotals: { flexShrink: 1 },
  weekValue: { fontSize: 26, lineHeight: 32, fontWeight: '700', letterSpacing: -.6, fontVariant: ['tabular-nums'] },
  change: { alignItems: 'flex-end' },
  changePill: { flexDirection: 'row', alignItems: 'center', gap: 2, borderRadius: radius.pill, paddingLeft: 6, paddingRight: 9, paddingVertical: 3 },
  changeText: { fontSize: 13, lineHeight: 18, fontWeight: '700', fontVariant: ['tabular-nums'] },
  changeCaption: { fontSize: 12, lineHeight: 16, marginTop: 4 },
  weekChart: { marginTop: 18 },
  weekPlot: { paddingRight: 34 },
  goalRule: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth * 2 },
  goalLabel: { position: 'absolute', right: 0, fontSize: 11, lineHeight: 14, fontWeight: '600' },
  bars: { flex: 1, flexDirection: 'row', alignItems: 'flex-end' },
  barColumn: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  bar: { width: '52%', maxWidth: 24, borderRadius: 7 },
  dayLabels: { flexDirection: 'row', marginTop: 8, paddingRight: 34 },
  dayLabel: { flex: 1, textAlign: 'center', fontSize: 12, lineHeight: 16 },

  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 },
  tile: { flexGrow: 1, flexBasis: '45%', borderRadius: radius.large, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12 },
  tileHeader: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  tileLabel: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  tileValue: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -.5, marginTop: 6, fontVariant: ['tabular-nums'] },
  tileUnit: { fontSize: 14, fontWeight: '600', letterSpacing: 0 },
  tileDetail: { fontSize: 12, lineHeight: 16, marginTop: 1 },

  monthRow: { flexDirection: 'row', gap: 3, height: 16 },
  monthCell: { flex: 1, overflow: 'visible' },
  monthLabel: { position: 'absolute', left: 0, width: 48, fontSize: 11, lineHeight: 14 },
  heatmap: { flexDirection: 'row', gap: 3 },
  heatColumn: { flex: 1, gap: 3 },
  heatCell: { aspectRatio: 1, borderRadius: 3 },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 12 },
  legendCount: { flex: 1 },
  legendText: { fontSize: 12, lineHeight: 16 },
  legendCell: { width: 11, height: 11, borderRadius: 3 },

  peak: { fontSize: 15, lineHeight: 20, fontWeight: '600', marginBottom: 14 },
  hourBars: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  hourColumn: { flex: 1, justifyContent: 'flex-end' },
  hourBar: { borderRadius: 2 },
  hourAxis: { flexDirection: 'row', marginTop: 6 },
  hourLabel: { flex: 1, fontSize: 11, lineHeight: 14 },

  listCard: { paddingVertical: 4, paddingHorizontal: 0 },
  sessionRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, paddingRight: grouped.content, gap: 8 },
  sessionCopy: { flex: 1, minWidth: 0 },
  sessionTitle: { fontSize: 15, lineHeight: 20, fontWeight: '500' },
  sessionDetail: { fontSize: 12, lineHeight: 16, marginTop: 1 },
  sessionDuration: { fontSize: 15, lineHeight: 20, fontWeight: '600', fontVariant: ['tabular-nums'] },
  sessionDivider: { position: 'absolute', left: 48, right: grouped.content, bottom: 0, height: grouped.separator },
});
