import 'package:flutter_test/flutter_test.dart';
import 'package:tempo/models/pomodoro_state.dart';

void main() {
  test('fresh state uses an old timestamp so remote state wins first sync', () {
    expect(
      PomodoroState.initial().updatedAt,
      DateTime.fromMillisecondsSinceEpoch(0, isUtc: true),
    );
  });

  test('running pomodoro derives the same remaining time from endsAt', () {
    final state = PomodoroState(
      mode: PomodoroMode.focus,
      status: PomodoroStatus.running,
      remainingSeconds: 1500,
      completedFocusSessions: 2,
      phaseId: 'focus-20260822-1025',
      endsAt: DateTime.utc(2026, 8, 22, 10, 25),
      updatedAt: DateTime.utc(2026, 8, 22, 10),
    );

    expect(state.remainingAt(DateTime.utc(2026, 8, 22, 10, 10)), 900);
    expect(state.remainingAt(DateTime.utc(2026, 8, 22, 10, 30)), 0);
    expect(PomodoroState.fromJson(state.toJson()).toJson(), state.toJson());
  });

  test('custom durations round-trip and legacy data keeps defaults', () {
    final customized = PomodoroState.initial(DateTime.utc(2026, 8, 23))
        .copyWith(
          focusMinutes: 45,
          shortBreakMinutes: 8,
          longBreakMinutes: 24,
          dailyFocusGoal: 6,
          phaseId: 'focus-20260823',
        );

    final restored = PomodoroState.fromJson(customized.toJson());
    expect(restored.focusMinutes, 45);
    expect(restored.shortBreakMinutes, 8);
    expect(restored.longBreakMinutes, 24);
    expect(restored.dailyFocusGoal, 6);
    expect(restored.phaseId, 'focus-20260823');
    expect(
      restored.configuredDurationFor(PomodoroMode.longBreak),
      const Duration(minutes: 24),
    );

    final legacy = PomodoroState.fromJson({
      'mode': 'shortBreak',
      'status': 'idle',
      'updatedAt': '2026-08-23T00:00:00.000Z',
    });
    expect(legacy.focusMinutes, PomodoroState.defaultFocusMinutes);
    expect(legacy.shortBreakMinutes, PomodoroState.defaultShortBreakMinutes);
    expect(legacy.dailyFocusGoal, 4);
    expect(legacy.remainingSeconds, 5 * 60);
  });

  test('adopting a newer remote timer keeps focus records only held locally', () {
    FocusSessionRecord record(String id, int hour) => FocusSessionRecord(
      id: id,
      startedAt: DateTime.utc(2026, 8, 22, hour),
      endedAt: DateTime.utc(2026, 8, 22, hour, 25),
      durationSeconds: 1500,
      completed: true,
    );
    final local = PomodoroState.initial(
      DateTime.utc(2026, 8, 22, 10),
    ).copyWith(focusHistory: [record('offline', 10), record('shared', 8)]);
    final remote = PomodoroState.initial(DateTime.utc(2026, 8, 22, 11))
        .copyWith(
          status: PomodoroStatus.running,
          focusHistory: [record('remote', 9), record('shared', 8)],
        );

    final merged = remote.mergingFocusHistory(local);

    expect(merged.status, PomodoroStatus.running);
    expect(merged.updatedAt, remote.updatedAt);
    expect(merged.focusHistory.map((item) => item.id), [
      'offline',
      'remote',
      'shared',
    ]);
    expect(identical(remote.mergingFocusHistory(remote), remote), isTrue);
  });
}
