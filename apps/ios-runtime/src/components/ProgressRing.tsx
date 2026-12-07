import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import type { TempoTheme } from '../theme';

/**
 * A progress ring drawn without SVG: a "half ring" is a circle with only its
 * top and right borders painted, which, rotated 45°, covers exactly the right
 * half. Each half of the dial clips one such ring and rotates it into view, so
 * 0–180° fills the right side and 180–360° the left.
 *
 * With `beat`, the app icon's dot rides the leading edge of the progress;
 * without it a dot the width of the stroke still rounds the arc's end.
 */
export function ProgressRing({ theme, progress, size, label, stroke = 6, beat = true, color, style, children }: {
  theme: TempoTheme; progress: number; size: number; label: string;
  stroke?: number; beat?: boolean; color?: string;
  style?: StyleProp<ViewStyle>; children?: ReactNode;
}) {
  const fill = color ?? theme.accent;
  const clamped = Math.max(0, Math.min(1, progress));
  const degrees = clamped * 360;
  const half = size / 2;
  const ring = { width: size, height: size, borderRadius: half, borderWidth: stroke };
  const halfRing = [ring, styles.halfRing, { borderTopColor: fill, borderRightColor: fill }];
  const track = half - stroke / 2;
  const radians = degrees * Math.PI / 180;
  const dot = beat ? 16 : stroke;
  const halo = beat ? 3 : 0;
  const dotPosition = {
    left: half + track * Math.sin(radians) - dot / 2 - halo,
    top: half - track * Math.cos(radians) - dot / 2 - halo,
  };
  const showDot = beat || (clamped > 0 && clamped < 1);
  return <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(clamped * 100) }} style={[styles.ring, { width: size, height: size }, style]}>
    <View style={[ring, styles.track, { borderColor: theme.surfaceMuted }]} />
    <View style={[styles.clip, { left: half, width: half, height: size }]}>
      <View style={[halfRing, { left: -half, transform: [{ rotate: `${225 + Math.min(degrees, 180)}deg` }] }]} />
    </View>
    <View style={[styles.clip, { left: 0, width: half, height: size }]}>
      <View style={[halfRing, { left: 0, transform: [{ rotate: `${45 + Math.max(0, degrees - 180)}deg` }] }]} />
    </View>
    {clamped > 0 && clamped < 1 ? <View style={[styles.startCap, { left: half - stroke / 2, width: stroke, height: stroke, borderRadius: stroke / 2, backgroundColor: fill }]} /> : null}
    {showDot ? <View style={[styles.dot, dotPosition, { width: dot + halo * 2, height: dot + halo * 2, borderRadius: dot / 2 + halo, borderWidth: halo, borderColor: theme.background, backgroundColor: fill }]} /> : null}
    {children}
  </View>;
}

const styles = StyleSheet.create({
  ring: { alignItems: 'center', justifyContent: 'center' },
  track: { position: 'absolute', top: 0, left: 0 },
  clip: { position: 'absolute', top: 0, overflow: 'hidden' },
  halfRing: { position: 'absolute', top: 0, borderColor: 'transparent' },
  startCap: { position: 'absolute', top: 0 },
  dot: { position: 'absolute' },
});
