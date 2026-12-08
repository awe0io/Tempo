import { StyleSheet, Text, View } from 'react-native';

import { NativeSymbol, type NativeSymbolName } from './NativeControls';
import type { TempoTheme } from '../theme';

export type StatusTone = 'success' | 'warning' | 'danger' | 'accent' | 'neutral';

/**
 * The centred head of a feature page, the same on every one: a 64pt tile,
 * the title, one line on what it does, and a capsule with its state.
 */
export function FeatureHeader({ theme, symbol, tile, title, tagline, status, tone, statusLabel }: {
  theme: TempoTheme;
  symbol: NativeSymbolName;
  tile: string;
  title: string;
  tagline: string;
  status: string;
  tone: StatusTone;
  /** VoiceOver text for the capsule, when it should say more than it shows. */
  statusLabel?: string;
}) {
  const color = tone === 'neutral' ? theme.secondary : theme[tone];
  return (
    <View style={styles.header}>
      <View style={[styles.tile, { backgroundColor: tile }]}><NativeSymbol name={symbol} color="#FFFFFF" size={30} containerSize={40} /></View>
      <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
      <Text style={[styles.tagline, { color: theme.secondary }]}>{tagline}</Text>
      <View accessible accessibilityLabel={statusLabel ?? status} style={[styles.status, { backgroundColor: `${color}1F` }]}>
        <View style={[styles.dot, { backgroundColor: color }]} />
        <Text numberOfLines={1} style={[styles.statusText, { color }]}>{status}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: 'center', paddingHorizontal: 32, paddingTop: 8, paddingBottom: 24 },
  tile: { width: 64, height: 64, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -.5, marginTop: 14 },
  tagline: { fontSize: 15, lineHeight: 21, textAlign: 'center', marginTop: 4 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, marginTop: 14 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: '600' },
});
