import { useEffect, useRef, useState, type PropsWithChildren, type ReactNode } from 'react';
import BottomSheet, { BottomSheetView } from '@expo/ui/community/bottom-sheet';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { NativeSymbol, type NativeSymbolName } from './NativeControls';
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

// The band the native glass buttons sit in. Every page puts its title in
// that row, centered between the buttons: a separate 34pt large-title row
// under them took another ~60pt, a fifth of the screen with the buttons.
// 64pt centers the title 32pt below the safe area, where the system bar on
// the settings pages centers its own, and where the native buttons sit
// (48pt at 8pt before shell 1.0.1, 44pt at 10pt after).
export function NativeChromeGap({ title, theme, children }: { title?: string; theme?: TempoTheme; children?: ReactNode } = {}) {
  return (
    <View style={styles.chromeGap}>
      {children ?? (title && theme ? <Text accessibilityRole="header" numberOfLines={1} style={[styles.chromeTitle, { color: theme.text }]}>{title}</Text> : null)}
    </View>
  );
}

/**
 * An empty page the way iOS draws one (Messages' Recently Deleted, the TV
 * library): centered on the page, an optional filled system-gray symbol,
 * a bold 22pt title and a 17pt secondary line, with no card around them.
 */
export type EmptyStateAction = { title: string; icon?: NativeSymbolName; onPress: () => unknown };

/**
 * What a page shows when it has nothing in it: a symbol on a round tile,
 * one line saying it is empty, one line on what to do next and, where that
 * next step is a single tap, a button for it. `compact` fits it inside a
 * card.
 */
export function EmptyState({ theme, symbol, title, message, action, compact = false }: {
  theme: TempoTheme;
  symbol?: NativeSymbolName;
  title: string;
  message?: string;
  action?: EmptyStateAction;
  compact?: boolean;
}) {
  const tile = compact ? 56 : 80;
  return (
    <View style={[styles.empty, compact && styles.emptyCompact]}>
      <View accessible accessibilityLabel={message ? `${title}. ${message}` : title} style={styles.emptyText}>
        {symbol ? <View style={[styles.emptyTile, { width: tile, height: tile, borderRadius: tile / 2, backgroundColor: compact ? theme.groupedBackground : theme.groupedSurface }]}>
          <NativeSymbol name={symbol} color={emptySymbolColor} size={compact ? 24 : 34} containerSize={compact ? 32 : 44} />
        </View> : null}
        <Text style={[compact ? styles.emptyTitleCompact : styles.emptyTitle, { color: theme.text }, symbol && (compact ? styles.emptyTitleAfterSmallTile : styles.emptyTitleAfterTile)]}>{title}</Text>
        {message ? <Text style={[styles.emptyMessage, { color: theme.secondary }]}>{message}</Text> : null}
      </View>
      {action ? <Button theme={theme} kind="tinted" icon={action.icon} title={action.title} onPress={action.onPress} style={styles.emptyAction} /> : null}
    </View>
  );
}
// iOS systemGray, the same in light and dark, as on system empty pages.
const emptySymbolColor = '#8E8E93';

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
  selected,
}: {
  theme: TempoTheme;
  title: string;
  detail?: string;
  onPress?: () => void;
  right?: ReactNode;
  destructive?: boolean;
  /** For a row that is one of a set of choices. */
  selected?: boolean;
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
  return onPress
    ? <Pressable accessibilityRole="button" accessibilityState={selected === undefined ? undefined : { selected }} onPress={onPress} style={({ pressed }) => pressed && styles.pressed}>{body}</Pressable>
    : body;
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

/**
 * A button with a shape of its own: a capsule filled with the accent for a
 * page's main action, or tinted with it for one beside it. Blue text on the
 * card's grey didn't read as something to press. While the promise `onPress`
 * returns is pending it shows a spinner and ignores further taps.
 */
export function Button({ theme, title, onPress, kind = 'filled', icon, busy = false, disabled = false, style }: {
  theme: TempoTheme;
  title: string;
  onPress: () => unknown;
  kind?: 'filled' | 'tinted';
  icon?: NativeSymbolName;
  busy?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const [running, setRunning] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const working = busy || running;
  const filled = kind === 'filled';
  const ink = filled ? theme.onAccent : theme.accent;
  const press = () => {
    const result = onPress();
    if (!result || typeof (result as Promise<unknown>).finally !== 'function') return;
    setRunning(true);
    void (result as Promise<unknown>).catch(() => undefined).finally(() => { if (mounted.current) setRunning(false); });
  };
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={title}
    accessibilityState={{ disabled: disabled || working, busy: working }}
    disabled={disabled || working}
    onPress={press}
    style={({ pressed }) => [
      styles.button,
      { backgroundColor: filled ? theme.accentFill : `${theme.accentFill}2E`, opacity: disabled ? .42 : pressed ? .78 : 1 },
      pressed && styles.buttonPressed,
      style,
    ]}
  >
    {working ? <ActivityIndicator color={ink} /> : <>
      {icon ? <NativeSymbol name={icon} color={ink} size={17} containerSize={22} /> : null}
      <Text numberOfLines={1} style={[styles.buttonTitle, { color: ink }]}>{title}</Text>
    </>}
  </Pressable>;
}

export function PrimaryButton({ theme, label, onPress, loading, disabled }: {
  theme: TempoTheme; label: string; onPress: () => unknown; loading?: boolean; disabled?: boolean;
}) {
  return <Button theme={theme} title={label} onPress={onPress} busy={loading} disabled={disabled} style={styles.primary} />;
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
  chromeGap: { height: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 82 },
  // 700 like the native stack headers on Settings and its pages.
  chromeTitle: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -.2, textAlign: 'center' },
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
  button: { minHeight: 50, borderRadius: radius.pill, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  buttonPressed: { transform: [{ scale: .98 }] },
  buttonTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -.2, flexShrink: 1 },
  primary: { minHeight: 52, marginHorizontal: grouped.inset },
  sheet: { flex: 1 },
  // Centred a little above the middle, where the eye rests on an empty page.
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, paddingTop: 24, paddingBottom: 72 },
  emptyCompact: { flex: 0, paddingHorizontal: 20, paddingTop: 28, paddingBottom: 28 },
  emptyText: { alignItems: 'center' },
  emptyTile: { alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -.3, textAlign: 'center' },
  emptyTitleCompact: { fontSize: 17, lineHeight: 22, fontWeight: '600', textAlign: 'center' },
  emptyTitleAfterTile: { marginTop: 16 },
  emptyTitleAfterSmallTile: { marginTop: 12 },
  emptyMessage: { fontSize: 15, lineHeight: 20, marginTop: 6, textAlign: 'center', maxWidth: 300 },
  emptyAction: { marginTop: 20, minHeight: 44, paddingHorizontal: 18 },
  pressed: { opacity: .62 },
});

/** The type of a page title in the chrome band, for titles built by the page. */
export const chromeTitleStyle = styles.chromeTitle;
