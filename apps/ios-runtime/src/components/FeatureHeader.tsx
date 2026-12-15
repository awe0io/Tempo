import { StyleSheet, Text, View } from 'react-native';

import { t } from '../i18n';
import { grouped, radius, type TempoTheme } from '../theme';

/** Red for trouble, blue for waiting or in progress, green for working. */
export type StatusTone = 'success' | 'danger' | 'accent' | 'neutral';

/**
 * The head of a feature page, as in iOS Settings: the first group is one
 * plain row, "Status" on the left and the state at its end in the state's
 * colour, with what the feature does in the group's footer. No tinted card:
 * a big coloured block said less than the row and took more room. A title
 * goes above it, on the left, only where no navigation bar names the page
 * (Developer Tools, a sheet).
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
      <View accessible accessibilityLabel={`${t('dev.status')}, ${statusLabel ?? status}`} style={[styles.card, { backgroundColor: theme.groupedSurface }]}>
        <Text style={[styles.label, { color: theme.text }]}>{t('dev.status')}</Text>
        <Text numberOfLines={2} style={[styles.status, { color }]}>{status}</Text>
      </View>
      <Text style={[styles.tagline, { color: theme.secondary }]}>{tagline}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { marginHorizontal: grouped.inset, paddingTop: 4, marginBottom: 20 },
  title: { fontSize: 24, lineHeight: 30, fontWeight: '700', letterSpacing: -.5, marginLeft: grouped.content, marginBottom: 12 },
  card: { minHeight: grouped.rowHeight, borderRadius: radius.card, paddingHorizontal: grouped.content, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 12 },
  label: { fontSize: 17, lineHeight: 22, letterSpacing: -.2 },
  status: { flex: 1, fontSize: 17, lineHeight: 22, textAlign: 'right', letterSpacing: -.2 },
  // A group footer: under the card, on the rows' left edge.
  tagline: { fontSize: 13, lineHeight: 18, marginTop: 7, marginHorizontal: grouped.content },
});
