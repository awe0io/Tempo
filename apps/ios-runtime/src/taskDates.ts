import type { TempoTask } from './types';

// Day arithmetic for the task lists, kept apart from the screen so it can be
// tested. Everything is in local time: a "day" is the user's calendar day.

/** Open tasks first in their manual order; completed ones after, newest first. */
export function compareTasks(a: TempoTask, b: TempoTask, holding: ReadonlySet<string>) {
  const aDone = a.status === 'completed' && !holding.has(a.id);
  const bDone = b.status === 'completed' && !holding.has(b.id);
  if (aDone !== bDone) return aDone ? 1 : -1;
  // Most recently completed first, matching the native task screens.
  if (aDone) return (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt);
  const aOrder = a.order ?? Date.parse(a.createdAt);
  const bOrder = b.order ?? Date.parse(b.createdAt);
  return aOrder - bOrder || a.createdAt.localeCompare(b.createdAt);
}

/** Matches the native "tasks on a day" rule: a start or a deadline on that day. */
export function isOnDay(task: TempoTask, date: Date) { return sameDay(task.startAt, date) || sameDay(task.deadlineAt, date); }

/** Overdue once every date the task has is before today. */
export function isOverdue(task: TempoTask, todayStart: Date) {
  const dates = [task.startAt, task.deadlineAt].filter((value): value is string => !!value).map((value) => new Date(value));
  return dates.length > 0 && dates.every((date) => date < todayStart);
}

export function sameDay(value: string | Date | null | undefined, compare: Date) {
  if (!value) return false;
  const date = typeof value === 'string' ? new Date(value) : value;
  return date.getFullYear() === compare.getFullYear() && date.getMonth() === compare.getMonth() && date.getDate() === compare.getDate();
}

export function sameOptionalDay(a: Date | null, b: Date | null) { return a === null || b === null ? a === b : sameDay(a, b); }

export function startOfDay(date: Date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()); }

/** Calendar days, not 24-hour steps, so daylight saving never skips a day. */
export function addDays(date: Date, count: number) { const result = new Date(date); result.setDate(result.getDate() + count); return result; }

export function startOfWeek(date: Date, mondayFirst: boolean) {
  return addDays(startOfDay(date), -(mondayFirst ? (date.getDay() + 6) % 7 : date.getDay()));
}

/** yyyy-MM-dd, the form the shell and the runtime exchange days in. */
export function dayKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** A yyyy-MM-dd key back into a local date, or undefined when it isn't one. */
export function parseDayKey(value: string | undefined) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getMonth() === month - 1 && date.getDate() === day ? date : undefined;
}

/** Whole days from today's start to the date's, negative in the past. */
export function dayOffset(date: Date, now = new Date()) {
  return Math.round((startOfDay(date).getTime() - startOfDay(now).getTime()) / 864e5);
}
