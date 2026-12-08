import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, LayoutAnimation, type LayoutAnimationConfig } from 'react-native';

// One place for how things move. Every animation here runs on the UI thread
// (native driver or LayoutAnimation), and every one gives way to Reduce
// Motion: no bounce, no travel, just a short ease or a cross-fade.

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

/** Springs a native-driven value; under Reduce Motion, a short ease instead. */
export function springTo(value: Animated.Value, toValue: number, role: SpringRole = 'standard') {
  if (reduceMotion) {
    return Animated.timing(value, { toValue, duration: durations.short, easing: Easing.out(Easing.quad), useNativeDriver: true });
  }
  return Animated.spring(value, { toValue, ...springs[role], useNativeDriver: true });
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

// Rows fade in and out while the others slide into place on a soft spring,
// as UITableView does. Under Reduce Motion rows only fade.
const listLayout: LayoutAnimationConfig = {
  duration: 300,
  create: { type: 'easeInEaseOut', property: 'opacity', duration: 200 },
  update: { type: 'spring', springDamping: .86 },
  delete: { type: 'easeInEaseOut', property: 'opacity', duration: 180 },
};
const fadeLayout: LayoutAnimationConfig = {
  duration: 180,
  create: { type: 'easeInEaseOut', property: 'opacity' },
  delete: { type: 'easeInEaseOut', property: 'opacity' },
};

/** Animates the next layout change of a list: rows added, removed or moved. */
export function animateNextLayout() {
  LayoutAnimation.configureNext(reduceMotion ? fadeLayout : listLayout);
}
