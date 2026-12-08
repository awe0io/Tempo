import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, Easing, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { durations, prefersReducedMotion, timeTo } from '../motion';
import type { TempoTheme } from '../theme';

/**
 * A progress ring drawn without SVG: a "half ring" is a circle with only its
 * top and right borders painted, which, rotated 45°, covers exactly the right
 * half. Each half of the dial clips one such ring and rotates it into view, so
 * 0–180° fills the right side and 180–360° the left.
 *
 * With `beat`, the app icon's dot rides the leading edge of the progress;
 * without it a dot the width of the stroke still rounds the arc's end.
 *
 * Everything that moves is a rotation, so the ring animates on the UI thread:
 * a timer's once-a-second step sweeps on through that second, so the arc
 * moves continuously, and a bigger jump (a new phase, a reset) eases there.
 * The dot rides a full-size layer that turns with the progress.
 */
export function ProgressRing({ theme, progress, size, label, stroke = 6, beat = true, color, style, children }: {
  theme: TempoTheme; progress: number; size: number; label: string;
  stroke?: number; beat?: boolean; color?: string;
  style?: StyleProp<ViewStyle>; children?: ReactNode;
}) {
  const fill = color ?? theme.accent;
  const clamped = Math.max(0, Math.min(1, progress));
  const value = useRef(new Animated.Value(clamped)).current;
  const shown = useRef(clamped);
  useEffect(() => {
    const step = Math.abs(clamped - shown.current);
    shown.current = clamped;
    value.stopAnimation();
    if (step === 0) return;
    if (prefersReducedMotion()) value.setValue(clamped);
    else if (step < .02) Animated.timing(value, { toValue: clamped, duration: 1000, easing: Easing.linear, useNativeDriver: true }).start();
    else timeTo(value, clamped, durations.emphasis).start();
  }, [clamped, value]);
  const half = size / 2;
  const ring = { width: size, height: size, borderRadius: half, borderWidth: stroke };
  const halfRing = [ring, styles.halfRing, { borderTopColor: fill, borderRightColor: fill }];
  const dot = beat ? 16 : stroke;
  const halo = beat ? 3 : 0;
  // At the top of the dial; the layer it sits on turns it into place.
  const dotPosition = { left: half - dot / 2 - halo, top: stroke / 2 - dot / 2 - halo };
  const rightTurn = value.interpolate({ inputRange: [0, .5, 1], outputRange: ['225deg', '405deg', '405deg'], extrapolate: 'clamp' });
  const leftTurn = value.interpolate({ inputRange: [0, .5, 1], outputRange: ['45deg', '45deg', '225deg'], extrapolate: 'clamp' });
  const dotTurn = value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'], extrapolate: 'clamp' });
  const showDot = beat || (clamped > 0 && clamped < 1);
  return <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(clamped * 100) }} style={[styles.ring, { width: size, height: size }, style]}>
    <View style={[ring, styles.track, { borderColor: theme.surfaceMuted }]} />
    <View style={[styles.clip, { left: half, width: half, height: size }]}>
      <Animated.View style={[halfRing, { left: -half, transform: [{ rotate: rightTurn }] }]} />
    </View>
    <View style={[styles.clip, { left: 0, width: half, height: size }]}>
      <Animated.View style={[halfRing, { left: 0, transform: [{ rotate: leftTurn }] }]} />
    </View>
    {clamped > 0 && clamped < 1 ? <View style={[styles.startCap, { left: half - stroke / 2, width: stroke, height: stroke, borderRadius: stroke / 2, backgroundColor: fill }]} /> : null}
    {showDot ? <Animated.View pointerEvents="none" style={[styles.dotLayer, { width: size, height: size, transform: [{ rotate: dotTurn }] }]}>
      <View style={[styles.dot, dotPosition, { width: dot + halo * 2, height: dot + halo * 2, borderRadius: dot / 2 + halo, borderWidth: halo, borderColor: theme.background, backgroundColor: fill }]} />
    </Animated.View> : null}
    {children}
  </View>;
}

const styles = StyleSheet.create({
  ring: { alignItems: 'center', justifyContent: 'center' },
  track: { position: 'absolute', top: 0, left: 0 },
  clip: { position: 'absolute', top: 0, overflow: 'hidden' },
  halfRing: { position: 'absolute', top: 0, borderColor: 'transparent' },
  startCap: { position: 'absolute', top: 0 },
  dotLayer: { position: 'absolute', top: 0, left: 0 },
  dot: { position: 'absolute' },
});
