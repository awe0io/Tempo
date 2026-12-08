import { StyleSheet, Text, View } from 'react-native';

import type { TempoTheme } from '../theme';

export type StatusTone = 'success' | 'warning' | 'danger' | 'accent' | 'neutral';

/**
 * The centred head of a feature page: a title (left out where the
 * navigation bar already shows it), one line on what the feature does, and
 * a coloured capsule with its state. No icon tile: a large symbol over a
 * page that is already named only takes room.
 */
export function FeatureHeader({ theme, title, tagline, status, tone, statusLabel }: {
  theme: TempoTheme;
  title?: string;
  tagline: string;
  status: string;
  tone: StatusTone;
  /** VoiceOver text for the capsule, when it should say more than it shows. */
  statusLabel?: string;
}) {
  const color = tone === 'neutral' ? theme.secondary : theme[tone];
  return (
    <View style={[styles.header, !title && styles.headerUntitled]}>
      {title ? <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{title}</Text> : null}
      <Text style={[styles.tagline, { color: theme.secondary }, title ? styles.taglineAfterTitle : null]}>{tagline}</Text>
      <View accessible accessibilityLabel={statusLabel ?? status} style={[styles.status, { backgroundColor: `${color}1F` }]}>
        <View style={[styles.dot, { backgroundColor: color }]} />
        <Text numberOfLines={1} style={[styles.statusText, { color }]}>{status}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { alignItems: 'center', paddingHorizontal: 32, paddingTop: 12, paddingBottom: 24 },
  headerUntitled: { paddingTop: 4 },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -.5, textAlign: 'center' },
  tagline: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  taglineAfterTitle: { marginTop: 4 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, marginTop: 14 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: '600' },
});
