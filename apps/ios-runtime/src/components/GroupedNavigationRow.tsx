import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { NativeSymbol, type NativeSymbolName } from './NativeControls';
import { grouped, tileColors, type TempoTheme, type TileColor } from '../theme';

// Settings and tool navigation share the same inset, typography and hit area.
// With a tile, the separator should start at `tileTextInset`.
export const tileTextInset = 60;
export function GroupedNavigationRow({ theme, icon, tile, title, detail, onPress, disabled = false, busy = false, right }: {
  theme: TempoTheme;
  icon: NativeSymbolName;
  /** Settings-style colored square behind a white glyph. */
  tile?: TileColor;
  title: string;
  detail?: string;
  /** Without it the row is a label for the control in `right`, not a button. */
  onPress?: () => void;
  disabled?: boolean;
  busy?: boolean;
  right?: ReactNode;
}) {
  const content = <>
    {tile
      ? <View style={[styles.tile, { backgroundColor: tileColors[tile] }]}><NativeSymbol name={icon} color="#FFFFFF" size={16} /></View>
      : <View style={styles.icon}><NativeSymbol name={icon} color={theme.text} size={21} /></View>}
    <View style={styles.copy}>
      <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
      {detail ? <Text style={[styles.detail, { color: theme.secondary }]}>{detail}</Text> : null}
    </View>
    {right ?? <View style={styles.chevron}><NativeSymbol name="chevron.right" color={theme.tertiary} size={13} containerSize={20} /></View>}
  </>;
  if (!onPress) return <View style={styles.row}>{content}</View>;
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={[title, detail].filter(Boolean).join(', ')}
    accessibilityState={{ disabled, busy }}
    disabled={disabled}
    onPress={onPress}
    style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.surfaceMuted : 'transparent' }]}
  >
    {content}
  </Pressable>;
}

const styles = StyleSheet.create({
  row: { minHeight: grouped.rowHeight, flexDirection: 'row', alignItems: 'center', paddingLeft: 13, paddingRight: 15, paddingVertical: 6 },
  // Measured from iOS Settings: 28pt tile, 18pt from the card edge, text at 60pt.
  tile: { width: 28, height: 28, borderRadius: 7, marginLeft: 5, marginRight: 14, alignItems: 'center', justifyContent: 'center' },
  icon: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', marginRight: 8 },
  copy: { flex: 1, minWidth: 0 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '400', letterSpacing: -.2 },
  detail: { fontSize: 13, lineHeight: 18, marginTop: 1 },
  chevron: { marginLeft: 8 },
});
