import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { NativeMenuPicker, NativeSymbol, NativeTimerControls, NativeTimerDirectionControl } from '../components/NativeControls';
import { chromeBand, Screen, Sheet, useChromeTopInset } from '../components/Primitives';
import { ProgressRing } from '../components/ProgressRing';
import { FocusStatistics } from './FocusStatistics';
import { t } from '../i18n';
import { grouped, radius, type TempoTheme } from '../theme';
import type { PomodoroState, TempoCommand } from '../types';

export function FocusScreen({ theme, pomodoro, remaining, weekStartsMonday = true, command, consumeCommand, perform }: {
  theme: TempoTheme; pomodoro?: PomodoroState; remaining: number; weekStartsMonday?: boolean; command?: TempoCommand; consumeCommand: (command: TempoCommand) => void;
  perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;
}) {
  const [statistics, setStatistics] = useState(false);
  const [timerSettings, setTimerSettings] = useState(false);
  useEffect(() => {
    if (command?.type === 'statistics') setStatistics(true);
    if (command?.type === 'timerSettings') setTimerSettings(true);
    if (command?.type === 'resetTimer') void perform('pomodoro.reset');
    if (command?.type === 'stopTimer') void perform('pomodoro.stop');
    if (command) consumeCommand(command);
  }, [command, consumeCommand]);
  const state = pomodoro ?? { mode: 'focus', status: 'idle', remainingSeconds: remaining, completedFocusSessions: 0, focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4, dailyFocusGoal: 4, timerDirection: 'countdown', focusHistory: [] } as PomodoroState;
  const totalSeconds = Math.max(1, (state.mode === 'focus' ? state.focusMinutes : state.mode === 'shortBreak' ? state.shortBreakMinutes : state.longBreakMinutes) * 60);
  const progress = state.timerDirection === 'countUp'
    ? Math.min(1, remaining / totalSeconds)
    : Math.min(1, Math.max(0, remaining / totalSeconds));
  // completedFocusSessions only drives the long-break cycle and never resets;
  // "today" comes from the history, as in the widget and Live Activity.
  const completedToday = completedFocusCountOn(state.focusHistory, new Date());
  const focusedToday = focusSecondsOn(state.focusHistory, new Date());
  const { width, height } = useWindowDimensions();
  const topInset = useChromeTopInset();
  // The dial grows with the screen, but leaves room for the controls and the
  // today summary on short phones. Landscape phones are too short for the
  // column, so the controls and summary sit beside a dial sized to the height.
  const landscape = width > height;
  const bodyHeight = height - chromeBand - topInset - 26 - 16;
  const dialSize = landscape
    ? Math.max(140, Math.min(bodyHeight, width * .42, 300))
    : Math.max(220, Math.min(width - 64, height * .38, 340));
  const sideWidth = landscape ? Math.min(width * .46 - 24, 360) : Math.min(width - grouped.inset * 2, 360);
  return (
    <Screen theme={theme}>
      <View style={[styles.timerChrome, { height: chromeBand + topInset, paddingTop: topInset }]}>
        <NativeTimerDirectionControl
          value={state.timerDirection}
          onChange={(direction) => perform('pomodoro.direction', { direction })}
        />
      </View>
      <View style={[styles.timerBody, landscape && styles.timerBodyLandscape]}>
        <ProgressRing theme={theme} progress={progress} size={dialSize} label={modeTitle(state.mode)} style={landscape ? styles.ringLandscape : styles.ring}>
          <Text style={[styles.mode, { color: theme.secondary }]}>{modeTitle(state.mode)}</Text>
          <Text style={[styles.time, { color: theme.text, fontSize: Math.round(dialSize * .2), lineHeight: Math.round(dialSize * .23) }]}>{formatTime(remaining)}</Text>
          <Text style={[styles.status, { color: theme.secondary }]}>{state.status === 'running' ? t('focus.running') : state.status === 'paused' ? t('focus.paused') : t('focus.todayProgress', { completed: completedToday, goal: state.dailyFocusGoal })}</Text>
        </ProgressRing>
        <View style={landscape ? [styles.side, { width: sideWidth }] : styles.column}>
          <NativeTimerControls
            status={state.status}
            startLabel={state.mode === 'focus' ? t('focus.startFocus') : t('focus.startBreak')}
            accent={theme.accentFill}
            neutral={theme.text}
            width={sideWidth}
            onToggle={() => { void perform('pomodoro.toggle'); }}
            onStop={() => { void perform('pomodoro.stop'); }}
          />
          <TodaySummary theme={theme} completed={completedToday} goal={state.dailyFocusGoal} focusedSeconds={focusedToday} compact={landscape} onPress={() => setStatistics(true)} />
        </View>
      </View>
      <Sheet visible={statistics} onClose={() => setStatistics(false)} theme={theme} snapPoints={['94%']}>
        <FocusStatistics theme={theme} state={state} mondayFirst={weekStartsMonday} />
      </Sheet>
      <Sheet visible={timerSettings} onClose={() => setTimerSettings(false)} theme={theme} snapPoints={['42%', '68%']}>
        <TimerSettings theme={theme} state={state} perform={perform} />
      </Sheet>
    </Screen>
  );
}
/** Today at a glance under the controls; opens the full statistics. */
function TodaySummary({ theme, completed, goal, focusedSeconds, compact = false, onPress }: { theme: TempoTheme; completed: number; goal: number; focusedSeconds: number; compact?: boolean; onPress: () => void }) {
  const safeGoal = Math.max(1, goal);
  const width = `${Math.round(Math.min(1, completed / safeGoal) * 100)}%` as `${number}%`;
  return <Pressable accessibilityRole="button" accessibilityLabel={t('focus.statistics')} onPress={onPress} style={({ pressed }) => [styles.summary, compact && styles.summaryCompact, { backgroundColor: theme.surface }, pressed && styles.summaryPressed]}>
    <View style={styles.summaryRow}>
      <View style={styles.summaryItem}>
        <Text style={[styles.summaryLabel, { color: theme.secondary }]}>{t('focus.todayPomodoros')}</Text>
        <Text style={[styles.summaryStat, { color: theme.text }]}>{completed}<Text style={[styles.summaryStatGoal, { color: theme.tertiary }]}> / {goal}</Text></Text>
      </View>
      <View style={[styles.summaryItem, styles.summaryItemEnd]}>
        <Text style={[styles.summaryLabel, { color: theme.secondary }]}>{t('focus.todayFocus')}</Text>
        <Text style={[styles.summaryStat, { color: theme.text }]}>{formatFocusDuration(focusedSeconds)}</Text>
      </View>
      <NativeSymbol name="chevron.right" color={theme.tertiary} size={13} containerSize={20} />
    </View>
    <View style={[styles.progressTrack, styles.summaryTrack, { backgroundColor: theme.surfaceMuted }]}><View style={[styles.progressFill, { backgroundColor: theme.accent, width }]} /></View>
  </Pressable>;
}
function TimerSettings({ theme, state, perform }: { theme: TempoTheme; state: PomodoroState; perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T> }) {
  return <View style={styles.timerSettingsBody}>
    <Text style={[styles.statsTitle, { color: theme.text }]}>{t('focus.timerSettings')}</Text>
    <View style={[styles.settingsGroup, { backgroundColor: theme.surface }]}>
      <OptionRow theme={theme} label={t('focus.duration')} values={[25, 35, 45, 60]} selected={state.focusMinutes} accessibilityLabel={(value) => t('focus.minutes', { count: value })} onSelect={(focus) => perform('pomodoro.settings', { focus })} />
      <View style={[styles.settingDivider, { backgroundColor: theme.separator }]} />
      <OptionRow theme={theme} label={t('focus.todayGoal')} values={[2, 4, 6, 8]} selected={state.dailyFocusGoal} accessibilityLabel={(value) => t('focus.sessions', { count: value })} onSelect={(dailyFocusGoal) => perform('pomodoro.settings', { dailyFocusGoal })} />
      <View style={[styles.settingDivider, { backgroundColor: theme.separator }]} />
      <OptionRow theme={theme} label={t('settings.longBreakInterval')} values={[2, 3, 4, 5]} selected={state.longBreakEvery} accessibilityLabel={(value) => t('settings.times', { count: value })} onSelect={(longBreakEvery) => perform('pomodoro.settings', { longBreakEvery })} />
    </View>
  </View>;
}
function OptionRow({ theme, label, values, selected, accessibilityLabel, onSelect }: { theme: TempoTheme; label: string; values: number[]; selected: number; accessibilityLabel: (value: number) => string; onSelect: (value: number) => void | Promise<unknown> }) { return <View style={styles.optionRow}><Text style={[styles.optionLabel, { color: theme.text }]}>{label}</Text><NativeMenuPicker title={label} value={selected} options={values} label={accessibilityLabel} color={theme.secondary} onChange={onSelect} /></View>; }
function modeTitle(mode: PomodoroState['mode']) { return mode === 'focus' ? t('focus.focus') : mode === 'shortBreak' ? t('focus.shortBreak') : t('focus.longBreak'); }
// A count-up past the hour reads 1:05:09, not 65:09.
function formatTime(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const rest = String(safe % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${String(minutes).padStart(2, '0')}:${rest}`;
}
function formatFocusDuration(seconds: number) { return seconds < 3600 ? t('focus.minutes', { count: Math.round(seconds / 60) }) : t('focus.hours', { count: Math.round(seconds / 360) / 10 }); }
function focusSecondsOn(history: PomodoroState['focusHistory'], date: Date) { return history.filter((item) => item.completed && sameDate(new Date(item.endedAt), date)).reduce((sum, item) => sum + item.durationSeconds, 0); }
function completedFocusCountOn(history: PomodoroState['focusHistory'], date: Date) { return history.filter((item) => item.completed && sameDate(new Date(item.endedAt), date)).length; }
function sameDate(a: Date, b: Date) { return a.toDateString() === b.toDateString(); }
const styles = StyleSheet.create({
  // Centered on the same 32pt line as the native buttons and page titles.
  timerChrome: { alignItems: 'center', justifyContent: 'center' },
  timerBody: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: 26 },
  timerBodyLandscape: { flexDirection: 'row', paddingHorizontal: 24, gap: 32 },
  // The controls' host is taller than the buttons, which centre in it.
  ring: { marginBottom: 28 },
  ringLandscape: {},
  column: { alignSelf: 'stretch', alignItems: 'center' },
  side: { alignItems: 'center' },
  summaryCompact: { alignSelf: 'stretch', marginHorizontal: 0, marginTop: 16 },
  summary: { alignSelf: 'stretch', marginHorizontal: grouped.inset, marginTop: 24, borderRadius: radius.card, paddingLeft: grouped.content, paddingRight: 12, paddingTop: 14, paddingBottom: 16 },
  summaryPressed: { opacity: .62 },
  summaryRow: { flexDirection: 'row', alignItems: 'center' },
  summaryItem: { flex: 1 },
  summaryItemEnd: { alignItems: 'flex-end', marginRight: 6 },
  summaryStat: { fontSize: 22, lineHeight: 28, fontWeight: '600', marginTop: 2, fontVariant: ['tabular-nums'] },
  summaryStatGoal: { fontSize: 15, fontWeight: '500' },
  summaryTrack: { marginTop: 12, marginRight: 8 },
  mode: { fontSize: 15, lineHeight: 20, fontWeight: '600', marginBottom: 6 },
  time: { fontWeight: '300', letterSpacing: -1.6, fontVariant: ['tabular-nums'] },
  status: { fontSize: 15, lineHeight: 20, marginTop: 6, fontVariant: ['tabular-nums'] },
  timerSettingsBody: { flex: 1, paddingHorizontal: grouped.inset, paddingTop: 8 },
  statsTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -.4, marginBottom: 16 },
  summaryLabel: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  progressTrack: { height: 6, borderRadius: 3, overflow: 'hidden', marginTop: 15 },
  progressFill: { height: 6, borderRadius: 3 },
  settingsGroup: { borderRadius: radius.card, overflow: 'hidden' },
  optionRow: { minHeight: grouped.rowHeight, paddingHorizontal: grouped.content, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  optionLabel: { fontSize: 17, lineHeight: 22, fontWeight: '400', letterSpacing: -.2, flexShrink: 1 },
  settingDivider: { height: grouped.separator, marginLeft: grouped.content, marginRight: grouped.content },
});
