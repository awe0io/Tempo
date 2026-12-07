import type { FocusSession } from './types';

// Pure numbers for the focus statistics, kept apart from the screen so they
// can be tested. A session belongs to the day it ended, as in the widget and
// the Live Activity, and only completed sessions count as focused time.

export type FocusDay = { date: Date; seconds: number; sessions: number; isToday: boolean; isFuture: boolean };
export type FocusWeek = {
  days: FocusDay[];
  total: number;
  /** Per day so far this week, today included. */
  average: number;
  /** The same days of last week, for a fair comparison mid-week. */
  previousTotal: number;
};
export type HeatCell = { date: Date; seconds: number; level: 0 | 1 | 2 | 3 | 4; isFuture: boolean };
export type FocusStats = {
  today: { seconds: number; sessions: number };
  week: FocusWeek;
  streak: number;
  totalSeconds: number;
  totalSessions: number;
  longestSeconds: number;
  /** Completed out of all sessions, or null before the first one. */
  completionRate: number | null;
  interrupted: number;
  activeDays: number;
  heatmap: HeatCell[][];
  hours: number[];
  peakHour: number | null;
  recent: FocusSession[];
};

export function startOfDay(date: Date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function addDays(date: Date, count: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + count);
  return result;
}

export function dayKey(date: Date) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function startOfWeek(date: Date, mondayFirst: boolean) {
  const day = startOfDay(date);
  const offset = mondayFirst ? (day.getDay() + 6) % 7 : day.getDay();
  return addDays(day, -offset);
}

/** Focused seconds and finished sessions per local day. */
export function totalsByDay(history: FocusSession[]) {
  const totals = new Map<string, { seconds: number; sessions: number }>();
  for (const session of history) {
    if (!session.completed) continue;
    const key = dayKey(new Date(session.endedAt));
    const entry = totals.get(key) ?? { seconds: 0, sessions: 0 };
    entry.seconds += Math.max(0, session.durationSeconds);
    entry.sessions += 1;
    totals.set(key, entry);
  }
  return totals;
}

export function heatLevel(seconds: number): HeatCell['level'] {
  const minutes = seconds / 60;
  if (minutes <= 0) return 0;
  if (minutes < 25) return 1;
  if (minutes < 50) return 2;
  if (minutes < 100) return 3;
  return 4;
}

/** Days in a row with focused time, ending today, or yesterday while today is still empty. */
export function focusStreak(totals: Map<string, { seconds: number }>, now: Date) {
  let day = startOfDay(now);
  if (!totals.get(dayKey(day))?.seconds) day = addDays(day, -1);
  let count = 0;
  while (totals.get(dayKey(day))?.seconds) {
    count += 1;
    day = addDays(day, -1);
  }
  return count;
}

export function focusWeek(totals: Map<string, { seconds: number; sessions: number }>, now: Date, mondayFirst: boolean): FocusWeek {
  const today = startOfDay(now);
  const first = startOfWeek(today, mondayFirst);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(first, index);
    const entry = totals.get(dayKey(date));
    return {
      date,
      seconds: entry?.seconds ?? 0,
      sessions: entry?.sessions ?? 0,
      isToday: date.getTime() === today.getTime(),
      isFuture: date.getTime() > today.getTime(),
    };
  });
  const elapsed = days.filter((day) => !day.isFuture);
  const total = elapsed.reduce((sum, day) => sum + day.seconds, 0);
  const previousTotal = elapsed.reduce((sum, day) => sum + (totals.get(dayKey(addDays(day.date, -7)))?.seconds ?? 0), 0);
  return { days, total, average: elapsed.length ? total / elapsed.length : 0, previousTotal };
}

/** Columns of seven days, oldest first, ending with the current week. */
export function focusHeatmap(totals: Map<string, { seconds: number }>, now: Date, weeks: number, mondayFirst: boolean): HeatCell[][] {
  const today = startOfDay(now);
  const first = addDays(startOfWeek(today, mondayFirst), -7 * (weeks - 1));
  return Array.from({ length: weeks }, (_, column) => Array.from({ length: 7 }, (_, row) => {
    const date = addDays(first, column * 7 + row);
    const seconds = totals.get(dayKey(date))?.seconds ?? 0;
    return { date, seconds, level: heatLevel(seconds), isFuture: date.getTime() > today.getTime() };
  }));
}

/** Focused seconds by the hour each completed session started. */
export function focusHours(history: FocusSession[]) {
  const hours = Array.from({ length: 24 }, () => 0);
  for (const session of history) {
    if (!session.completed) continue;
    const hour = new Date(session.startedAt).getHours();
    hours[hour] = (hours[hour] ?? 0) + Math.max(0, session.durationSeconds);
  }
  return hours;
}

export function buildFocusStats(history: FocusSession[], now: Date, mondayFirst: boolean, heatmapWeeks = 16): FocusStats {
  const totals = totalsByDay(history);
  const completed = history.filter((session) => session.completed);
  const hours = focusHours(history);
  const peak = Math.max(...hours);
  const todayEntry = totals.get(dayKey(now));
  return {
    today: { seconds: todayEntry?.seconds ?? 0, sessions: todayEntry?.sessions ?? 0 },
    week: focusWeek(totals, now, mondayFirst),
    streak: focusStreak(totals, now),
    totalSeconds: completed.reduce((sum, session) => sum + Math.max(0, session.durationSeconds), 0),
    totalSessions: completed.length,
    longestSeconds: completed.reduce((longest, session) => Math.max(longest, session.durationSeconds), 0),
    completionRate: history.length ? completed.length / history.length : null,
    interrupted: history.length - completed.length,
    activeDays: [...totals.values()].filter((entry) => entry.seconds > 0).length,
    heatmap: focusHeatmap(totals, now, heatmapWeeks, mondayFirst),
    hours,
    peakHour: peak > 0 ? hours.indexOf(peak) : null,
    recent: [...history].sort((a, b) => b.endedAt.localeCompare(a.endedAt)).slice(0, 8),
  };
}
