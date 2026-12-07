import type { PropsWithChildren, ReactNode } from 'react';
import BottomSheet, { BottomSheetView } from '@expo/ui/community/bottom-sheet';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { NativeSymbol } from './NativeControls';
import { grouped, radius, spacing, type TempoTheme } from '../theme';

export function Screen({ children, theme, scroll = false, backgroundColor }: PropsWithChildren<{ theme: TempoTheme; scroll?: boolean; backgroundColor?: string }>) {
  const content = <View style={styles.screenContent}>{children}</View>;
  const color = backgroundColor ?? theme.background;
  return (
    <View style={[styles.screen, { backgroundColor: color }]}>
      {scroll ? <ScrollView contentContainerStyle={styles.scrollContent}>{content}</ScrollView> : content}
    </View>
  );
}

// `large` puts a left-aligned 34pt title under the glass buttons, as root
// pages do in iOS (Settings, Music Library); pushed pages stay inline. The
// native glass buttons are centered in the 56pt chrome gap (44pt from shell
// 1.0.1, 48pt before, which filled it). The large title starts 11pt below
// the gap, clear of either, and level with the native large title on
// Settings.
export function NativeChromeGap({ title, theme, large = false }: { title?: string; theme?: TempoTheme; large?: boolean } = {}) {
  if (large) {
    return (
      <View>
        <View style={[styles.chromeGap, styles.largeChromeGap]} />
        {title && theme ? <Text accessibilityRole="header" numberOfLines={1} style={[styles.largeTitle, { color: theme.text }]}>{title}</Text> : null}
      </View>
    );
  }
  return (
    <View style={styles.chromeGap}>
      {title && theme ? <Text style={[styles.chromeTitle, { color: theme.text }]}>{title}</Text> : null}
    </View>
  );
}

export function Section({ children, theme, title }: PropsWithChildren<{ theme: TempoTheme; title?: string }>) {
  return (
    <View style={styles.sectionWrap}>
      {title ? <Text style={[styles.sectionLabel, { color: theme.secondary }]}>{title}</Text> : null}
      <View style={[styles.section, { backgroundColor: theme.groupedSurface, borderColor: theme.cardBorder }]}>{children}</View>
    </View>
  );
}

export function Divider({ theme, inset = grouped.content }: { theme: TempoTheme; inset?: number }) {
  return <View style={[styles.divider, { backgroundColor: theme.separator, marginLeft: inset, marginRight: grouped.content }]} />;
}

export function Row({
  theme,
  title,
  detail,
  onPress,
  right,
  destructive,
}: {
  theme: TempoTheme;
  title: string;
  detail?: string;
  onPress?: () => void;
  right?: ReactNode;
  destructive?: boolean;
}) {
  const body = (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={[styles.rowTitle, { color: destructive ? theme.danger : theme.text }]}>{title}</Text>
        {detail ? <Text style={[styles.rowDetail, { color: theme.secondary }]}>{detail}</Text> : null}
      </View>
      {right ?? (onPress ? <NativeSymbol name="chevron.right" color={theme.tertiary} size={13} containerSize={20} /> : null)}
    </View>
  );
  return onPress ? <Pressable onPress={onPress} style={({ pressed }) => pressed && styles.pressed}>{body}</Pressable> : body;
}

export function ToggleRow({ theme, title, value, onValueChange, detail }: {
  theme: TempoTheme; title: string; value: boolean; onValueChange: (value: boolean) => void; detail?: string;
}) {
  return <Row theme={theme} title={title} detail={detail} right={<Switch value={value} onValueChange={onValueChange} trackColor={{ true: theme.success }} />} />;
}

export function Pill({ theme, label, selected, onPress }: {
  theme: TempoTheme; label: string; selected?: boolean; onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.pill, { backgroundColor: selected ? theme.accentFill : theme.surfaceMuted }, pressed && styles.pressed]}>
      <Text style={[styles.pillText, { color: selected ? theme.onAccent : theme.text }]}>{label}</Text>
    </Pressable>
  );
}

export function PrimaryButton({ theme, label, onPress, loading, disabled }: {
  theme: TempoTheme; label: string; onPress: () => void; loading?: boolean; disabled?: boolean;
}) {
  return (
    <Pressable disabled={disabled || loading} onPress={onPress} style={({ pressed }) => [styles.primary, { backgroundColor: theme.surface, opacity: disabled ? .42 : pressed ? .62 : 1 }]}>
      {loading ? <ActivityIndicator color={theme.accent} /> : <Text style={[styles.primaryText, { color: theme.accent }]}>{label}</Text>}
    </Pressable>
  );
}

export function Sheet({ visible, onClose, children, theme, snapPoints = ['58%', '92%'], initialIndex = 0 }: PropsWithChildren<{
  visible: boolean;
  onClose: () => void;
  theme: TempoTheme;
  snapPoints?: (string | number)[];
  initialIndex?: number;
}>) {
  return (
    <BottomSheet
      index={visible ? initialIndex : -1}
      snapPoints={snapPoints}
      enablePanDownToClose
      onClose={onClose}
      backgroundStyle={{ backgroundColor: theme.groupedBackground }}
    >
      <BottomSheetView style={[styles.sheet, { backgroundColor: theme.groupedBackground }]}>
        {children}
      </BottomSheetView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  screenContent: { flex: 1 },
  scrollContent: { paddingBottom: 44 },
  chromeGap: { height: 56, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 82 },
  largeChromeGap: { height: 67 },
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700', letterSpacing: .4, paddingHorizontal: grouped.inset, paddingBottom: 8 },
  chromeTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -.2, textAlign: 'center' },
  sectionWrap: { marginHorizontal: grouped.inset, marginBottom: 20 },
  sectionLabel: { fontSize: 13, lineHeight: 18, fontWeight: '400', marginBottom: 7, marginLeft: grouped.content },
  section: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  divider: { height: grouped.separator },
  row: { minHeight: grouped.rowHeight, flexDirection: 'row', alignItems: 'center', paddingHorizontal: grouped.content, paddingVertical: 10 },
  rowText: { flex: 1 },
  rowTitle: { fontSize: 17, lineHeight: 22, fontWeight: '400', letterSpacing: -.2 },
  rowDetail: { fontSize: 13, lineHeight: 18, marginTop: 2 },
  pill: { height: 38, paddingHorizontal: spacing.lg, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  pillText: { fontSize: 15, fontWeight: '600' },
  primary: { height: 52, borderRadius: radius.card, alignItems: 'center', justifyContent: 'center', marginHorizontal: grouped.inset },
  primaryText: { fontSize: 17, fontWeight: '600' },
  sheet: { flex: 1 },
  pressed: { opacity: .62 },
});
