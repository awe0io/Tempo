import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, compareTasks, dayKey, dayOffset, isOnDay, isOverdue, parseDayKey, sameDay, startOfWeek } from '../src/taskDates.ts';

// Local times, so the tests hold in any time zone.
const task = (fields) => ({
  id: fields.id ?? 'a', title: 't', status: 'open', createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z', ...fields,
});
const iso = (...parts) => new Date(...parts).toISOString();

test('a day key round-trips and rejects anything else', () => {
  const date = new Date(2026, 1, 3);
  assert.equal(dayKey(date), '2026-02-03');
  assert.ok(sameDay(parseDayKey('2026-02-03'), date));
  for (const bad of ['2026-02-30', '2026-13-01', '2026-2-3', '', undefined, 'today']) assert.equal(parseDayKey(bad), undefined, String(bad));
});

test('a week starts on Monday or Sunday as asked', () => {
  const wednesday = new Date(2026, 11, 9, 15);
  assert.equal(dayKey(startOfWeek(wednesday, true)), '2026-12-07');
  assert.equal(dayKey(startOfWeek(wednesday, false)), '2026-12-06');
  const sunday = new Date(2026, 11, 13);
  assert.equal(dayKey(startOfWeek(sunday, true)), '2026-12-07');
  assert.equal(dayKey(startOfWeek(sunday, false)), '2026-12-13');
});

test('adding days crosses months and years by the calendar', () => {
  assert.equal(dayKey(addDays(new Date(2026, 11, 31), 1)), '2027-01-01');
  assert.equal(dayKey(addDays(new Date(2028, 1, 28), 1)), '2028-02-29');
  assert.equal(dayKey(addDays(new Date(2026, 2, 1), -1)), '2026-02-28');
});

test('day offsets count calendar days, whatever the time of day', () => {
  const now = new Date(2026, 11, 9, 23, 50);
  assert.equal(dayOffset(new Date(2026, 11, 10, 0, 5), now), 1);
  assert.equal(dayOffset(new Date(2026, 11, 9, 0, 0), now), 0);
  assert.equal(dayOffset(new Date(2026, 11, 8, 23, 59), now), -1);
});

test('a task is on a day by its start or its deadline', () => {
  const day = new Date(2026, 11, 9);
  assert.ok(isOnDay(task({ startAt: iso(2026, 11, 9, 9) }), day));
  assert.ok(isOnDay(task({ deadlineAt: iso(2026, 11, 9, 18) }), day));
  assert.ok(!isOnDay(task({ startAt: iso(2026, 11, 8, 9), deadlineAt: iso(2026, 11, 10, 9) }), day));
  assert.ok(!isOnDay(task({}), day));
});

test('a task is overdue only once all its dates are past', () => {
  const todayStart = new Date(2026, 11, 9);
  assert.ok(isOverdue(task({ deadlineAt: iso(2026, 11, 8, 18) }), todayStart));
  assert.ok(!isOverdue(task({ startAt: iso(2026, 11, 8, 9), deadlineAt: iso(2026, 11, 9, 9) }), todayStart));
  assert.ok(!isOverdue(task({ deadlineAt: iso(2026, 11, 9, 0) }), todayStart));
  assert.ok(!isOverdue(task({}), todayStart), 'undated tasks are never overdue');
});

test('open tasks keep their order and completed ones sink, newest first', () => {
  const first = task({ id: 'first', order: 1 });
  const second = task({ id: 'second', order: 2 });
  const doneEarly = task({ id: 'early', status: 'completed', completedAt: '2026-12-09T08:00:00.000Z' });
  const doneLate = task({ id: 'late', status: 'completed', completedAt: '2026-12-09T09:00:00.000Z' });
  const sorted = [doneEarly, second, doneLate, first].sort((a, b) => compareTasks(a, b, new Set()));
  assert.deepEqual(sorted.map((item) => item.id), ['first', 'second', 'late', 'early']);
  // A task just checked off stays among the open ones while it is held.
  const held = [doneLate, first].sort((a, b) => compareTasks(a, b, new Set(['late'])));
  assert.equal(held[0].id, 'first');
});
