import type { TempoSnapshot } from './types';

/** The native tab bar's height above the home indicator. */
export const TAB_BAR_HEIGHT = 49;
/** The running timer the shell hangs above the tab bar, with its gap. */
export const TIMER_ACCESSORY_HEIGHT = 60;

/**
 * How much of the bottom the shell's chrome covers on a tab page, above the
 * safe area: the tab bar, plus the timer accessory while a timer runs or is
 * paused (iOS 26 shells that declare it). Lists pad by this and the undo bar
 * sits above it.
 */
export function bottomChromeHeight(snapshot: Pick<TempoSnapshot, 'capabilities' | 'pomodoro'> | undefined): number {
  const timer = snapshot?.capabilities?.includes('tabBar.timerAccessory')
    && !!snapshot.pomodoro && snapshot.pomodoro.status !== 'idle';
  return TAB_BAR_HEIGHT + (timer ? TIMER_ACCESSORY_HEIGHT : 0);
}
