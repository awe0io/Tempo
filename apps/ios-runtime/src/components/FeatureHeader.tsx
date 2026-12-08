import { StyleSheet, Text, View } from 'react-native';

import { grouped, radius, type TempoTheme } from '../theme';

export type StatusTone = 'success' | 'warning' | 'danger' | 'accent' | 'neutral';

/**
 * The head of a feature page: a card as wide as the groups below it, tinted
 * with the state's colour, saying the state on its first line and what the
 * feature does on the second. A title goes above it, on the left, only
 * where no navigation bar names the page (Developer Tools, a sheet).
 *
 * Everything shares the groups' width and left edge: a centred tagline over
 * a narrow capsule over wide cards made the top of the page taper and widen.
 */
export function FeatureHeader({ theme, title, tagline, status, tone, statusLabel }: {
  theme: TempoTheme;
  title?: string;
  tagline: string;
  status: string;
  tone: StatusTone;
  /** VoiceOver text for the state, when it should say more than it shows. */
  statusLabel?: string;
}) {
  const color = tone === 'neutral' ? theme.secondary : theme[tone];
  return (
    <View style={styles.header}>
      {title ? <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{title}</Text> : null}
      <View accessible accessibilityLabel={`${statusLabel ?? status}. ${tagline}`} style={[styles.card, { backgroundColor: `${color}1F` }]}>
        <View style={styles.statusRow}>
          <View style={[styles.dot, { backgroundColor: color }]} />
          <Text numberOfLines={2} style={[styles.status, { color }]}>{status}</Text>
        </View>
        <Text style={[styles.tagline, { color: theme.secondary }]}>{tagline}</Text>
      </View>
    </View>
  );
}

const dot = 8;
const dotGap = 8;

const styles = StyleSheet.create({
  header: { marginHorizontal: grouped.inset, paddingTop: 4, marginBottom: 24 },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -.5, marginLeft: grouped.content, marginBottom: 12 },
  card: { borderRadius: radius.card, paddingHorizontal: grouped.content, paddingVertical: 14 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: dotGap },
  dot: { width: dot, height: dot, borderRadius: dot / 2 },
  status: { flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  // Under the state's words, not under the dot.
  tagline: { fontSize: 15, lineHeight: 20, marginTop: 3, marginLeft: dot + dotGap },
});
