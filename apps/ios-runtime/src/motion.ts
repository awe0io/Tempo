import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';
import { Easing as UIEasing, FadeIn, FadeOut, LinearTransition, ReduceMotion, withSpring, withTiming } from 'react-native-reanimated';

// One place for how things move. Every animation here runs on the UI thread
// (Reanimated or the native driver), and every one gives way to
// Reduce Motion: no bounce, no travel, just a short ease or a cross-fade.

/** Springs by role, matching the shell's SwiftUI animations. */
export const springs = {
  /** A control answering a touch: a check, a pressed or lifted row. */
  snappy: { stiffness: 390, damping: 27, mass: .62 },
  /** Something arriving or settling back: a banner, a released drag. */
  standard: { stiffness: 330, damping: 28, mass: .72 },
  /** A panel or large surface. */
  gentle: { stiffness: 240, damping: 26, mass: .8 },
} as const;

/** Milliseconds by role. */
export const durations = { tap: 85, short: 150, standard: 220, emphasis: 360 } as const;

export type SpringRole = keyof typeof springs;

let reduceMotion = false;
const listeners = new Set<(value: boolean) => void>();
void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
  reduceMotion = value;
  listeners.forEach((listener) => listener(value));
}).catch(() => undefined);
AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
  reduceMotion = value;
  listeners.forEach((listener) => listener(value));
});

/** Whether the system asks for less motion, right now. */
export function prefersReducedMotion() { return reduceMotion; }

/** The same, as state that follows the setting. */
export function useReducedMotion() {
  const [value, setValue] = useState(reduceMotion);
  useEffect(() => {
    listeners.add(setValue);
    setValue(reduceMotion);
    return () => { listeners.delete(setValue); };
  }, []);
  return value;
}

/** Eases a native-driven value; under Reduce Motion, at most a short ease. */
export function timeTo(value: Animated.Value, toValue: number, duration: number = durations.standard, easing = Easing.out(Easing.cubic)) {
  return Animated.timing(value, {
    toValue,
    duration: reduceMotion ? Math.min(duration, durations.short) : duration,
    easing,
    useNativeDriver: true,
  });
}

// Reanimated versions of the same roles, for gestures and lists that run on the
// UI thread. They are worklets so a gesture can start them without a bridge hop.

/**
 * Springs a shared value from a worklet. Pass `reduced` from `useReducedMotion`
 * (read on the JS side, so it is a plain boolean inside the worklet); under
 * Reduce Motion it becomes a short ease, as `timeTo` does.
 */
export function uiSpring(toValue: number, role: SpringRole, reduced: boolean, velocity = 0) {
  'worklet';
  if (reduced) return withTiming(toValue, { duration: durations.short, easing: UIEasing.out(UIEasing.quad) });
  return withSpring(toValue, { ...springs[role], velocity, reduceMotion: ReduceMotion.Never });
}

/** Eases a shared value from a worklet, at most a short ease under Reduce Motion. */
export function uiTiming(toValue: number, duration: number, reduced: boolean) {
  'worklet';
  return withTiming(toValue, { duration: reduced ? Math.min(duration, durations.short) : duration, easing: UIEasing.out(UIEasing.cubic) });
}

/**
 * How list rows move when rows are added, removed or reordered: the others
 * spring into place, as UITableView does. Under Reduce Motion they just jump,
 * and rows arriving or leaving only fade.
 */
export const listItemLayout = LinearTransition.springify()
  .stiffness(springs.standard.stiffness)
  .damping(springs.standard.damping)
  .mass(springs.standard.mass)
  .reduceMotion(ReduceMotion.System);

/** A row arriving in a list. Fades also under Reduce Motion. */
export const listItemEntering = FadeIn.duration(200).reduceMotion(ReduceMotion.Never);
/** A row leaving a list. Fades also under Reduce Motion. */
export const listItemExiting = FadeOut.duration(180).reduceMotion(ReduceMotion.Never);
