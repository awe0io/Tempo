import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFocusStats, focusStreak, heatLevel, startOfWeek, totalsByDay } from '../src/focusStats.ts';

// Local times, so the tests hold in any time zone.
function session(id, end, minutes, completed = true) {
  const endedAt = new Date(end);
  const startedAt = new Date(endedAt.getTime() - minutes * 60_000);
  return { id, startedAt: startedAt.toISOString(), endedAt: endedAt.toISOString(), durationSeconds: minutes * 60, completed };
}

// Wednesday 2026-12-09, mid-afternoon.
const now = new Date(2026, 11, 9, 15, 0);

test('a week starts on Monday or Sunday as asked', () => {
  assert.equal(startOfWeek(now, true).getDate(), 7);
  assert.equal(startOfWeek(now, false).getDate(), 6);
});

test('only completed sessions count, on the day they ended', () => {
  const history = [
    session('a', new Date(2026, 11, 9, 10, 25), 25),
    session('b', new Date(2026, 11, 9, 11, 0), 10, false),
    // Started before midnight, ended after: it belongs to the 9th.
    session('c', new Date(2026, 11, 9, 0, 10), 25),
  ];
  const stats = buildFocusStats(history, now, true);
  assert.equal(stats.today.sessions, 2);
  assert.equal(stats.today.seconds, 50 * 60);
  assert.equal(stats.interrupted, 1);
  assert.equal(stats.completionRate, 2 / 3);
});

test('the week compares with the same days of last week', () => {
  const history = [
    session('mon', new Date(2026, 11, 7, 9, 0), 25),
    session('wed', new Date(2026, 11, 9, 9, 0), 50),
    // Last Monday counts; last Thursday is past the comparable span.
    session('lastMon', new Date(2026, 10, 30, 9, 0), 25),
    session('lastThu', new Date(2026, 11, 3, 9, 0), 100),
  ];
  const { week } = buildFocusStats(history, now, true);
  assert.equal(week.total, 75 * 60);
  assert.equal(week.previousTotal, 25 * 60);
  assert.equal(week.average, 25 * 60);
  assert.deepEqual(week.days.map((day) => day.isToday), [false, false, true, false, false, false, false]);
  assert.deepEqual(week.days.map((day) => day.isFuture), [false, false, false, true, true, true, true]);
});

test('a streak still counts while today is empty', () => {
  const history = [
    session('d1', new Date(2026, 11, 8, 9, 0), 25),
    session('d2', new Date(2026, 11, 7, 9, 0), 25),
    session('gap', new Date(2026, 11, 5, 9, 0), 25),
  ];
  assert.equal(focusStreak(totalsByDay(history), now), 2);
  assert.equal(focusStreak(totalsByDay([...history, session('today', new Date(2026, 11, 9, 9, 0), 25)]), now), 3);
  assert.equal(focusStreak(totalsByDay([]), now), 0);
});

test('the heatmap ends with this week and marks the days ahead', () => {
  const stats = buildFocusStats([session('a', new Date(2026, 11, 9, 9, 0), 60)], now, true, 4);
  assert.equal(stats.heatmap.length, 4);
  const lastWeek = stats.heatmap[3];
  assert.equal(lastWeek[0].date.getDate(), 7);
  assert.equal(lastWeek[2].level, 3);
  assert.equal(lastWeek[3].isFuture, true);
  assert.equal(heatLevel(0), 0);
  assert.equal(heatLevel(100 * 60), 4);
});

test('the busiest hour is the one most focus started in', () => {
  const stats = buildFocusStats([
    session('a', new Date(2026, 11, 9, 10, 25), 25),
    session('b', new Date(2026, 11, 8, 10, 50), 50),
    session('c', new Date(2026, 11, 8, 21, 25), 25),
  ], now, true);
  assert.equal(stats.peakHour, 10);
  assert.equal(buildFocusStats([], now, true).peakHour, null);
});
