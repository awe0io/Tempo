import { useEffect, useRef, useState, type PropsWithChildren, type ReactNode } from 'react';
import BottomSheet, { BottomSheetView } from '@expo/ui/community/bottom-sheet';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NativeEmptyPage, NativeSymbol, type NativeSymbolName } from './NativeControls';
import { grouped, radius, spacing, type TempoTheme } from '../theme';
import { emptyActions, emptyStates, type EmptyAction, type EmptyKind } from '../emptyStates';
import { t } from '../i18n';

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
//
// Shells that draw the runtime under the status bar too report its height as
// the top inset, and the band starts with it; older shells report 0.
export function NativeChromeGap({ title, theme, children }: { title?: string; theme?: TempoTheme; children?: ReactNode } = {}) {
  const top = useChromeTopInset();
  return (
    <View style={[styles.chromeGap, { height: chromeBand + top, paddingTop: top }]}>
      {children ?? (title && theme ? <Text accessibilityRole="header" numberOfLines={1} style={[styles.chromeTitle, { color: theme.text }]}>{title}</Text> : null)}
    </View>
  );
}

/** The status bar's height when the runtime is drawn under it, else 0. */
export function useChromeTopInset() {
  return useSafeAreaInsets().top;
}

export const chromeBand = 64;

export type EmptyStateAction = { title: string; icon?: NativeSymbolName; onPress: () => unknown };

/**
 * What a page shows when it has nothing in it, the way system apps do: a
 * large gray symbol, one line saying it is empty, one line on what to do
 * next and, where that next step is a single tap, a system button for it.
 *
 * A page is drawn by the system (ContentUnavailableView) and sits a third of
 * the way down the space it has, as in Notes and Reminders. `compact` fits
 * the same three lines inside a card, a size smaller and without a button.
 */
export function EmptyState({ theme, symbol, title, message, action, compact = false }: {
  theme: TempoTheme;
  symbol?: NativeSymbolName;
  title: string;
  message?: string;
  action?: EmptyStateAction;
  compact?: boolean;
}) {
  if (!compact) {
    return (
      <View style={styles.empty}>
        <View style={styles.emptyAbove} />
        <NativeEmptyPage symbol={symbol} title={title} message={message} action={action} accent={theme.accent} />
        <View style={styles.emptyBelow} />
      </View>
    );
  }
  return (
    <View accessible accessibilityLabel={message ? `${title}. ${message}` : title} style={styles.emptyCompact}>
      {symbol ? <NativeSymbol name={symbol} color={emptySymbolColor} size={28} containerSize={34} /> : null}
      <Text style={[styles.emptyTitleCompact, { color: theme.text }, symbol && styles.emptyTitleAfterSymbol]}>{title}</Text>
      {message ? <Text style={[styles.emptyMessage, { color: theme.secondary }]}>{message}</Text> : null}
    </View>
  );
}
/**
 * One of the app's empty pages, from the table in `emptyStates.ts`. The
 * screen hands over what each action does; an action it leaves out gets no
 * button. `query` fills in a search page's title.
 */
export function EmptyPage({ theme, kind, query, actions }: {
  theme: TempoTheme;
  kind: EmptyKind;
  query?: string;
  actions?: Partial<Record<EmptyAction, () => unknown>>;
}) {
  const content: { symbol: NativeSymbolName; title: Parameters<typeof t>[0]; message: Parameters<typeof t>[0]; action?: EmptyAction } = emptyStates[kind];
  const run = content.action ? actions?.[content.action] : undefined;
  const label = content.action ? emptyActions[content.action] : undefined;
  return (
    <EmptyState
      theme={theme}
      symbol={content.symbol}
      title={t(content.title, { query: query ?? '' })}
      message={t(content.message)}
      action={run && label ? { title: t(label.title), icon: 'icon' in label ? label.icon : undefined, onPress: run } : undefined}
    />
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
 *
 * Never as wide as the screen: a page gets a small capsule sized to its words,
 * and a sheet's one submit button a regular capsule about 220pt wide, both
 * centred.
 */
export function Button({ theme, title, onPress, kind = 'filled', size = 'small', icon, busy = false, disabled = false, style }: {
  theme: TempoTheme;
  title: string;
  onPress: () => unknown;
  kind?: 'filled' | 'tinted';
  size?: 'small' | 'regular';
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
      size === 'small' ? styles.buttonSmall : styles.buttonRegular,
      { backgroundColor: filled ? theme.accentFill : `${theme.accentFill}2E`, opacity: disabled ? .42 : pressed ? .78 : 1 },
      pressed && styles.buttonPressed,
      style,
    ]}
  >
    {working ? <ActivityIndicator size="small" color={ink} /> : <>
      {icon ? <NativeSymbol name={icon} color={ink} size={size === 'small' ? 15 : 17} containerSize={size === 'small' ? 20 : 22} /> : null}
      <Text numberOfLines={1} style={[size === 'small' ? styles.buttonTitleSmall : styles.buttonTitle, { color: ink }]}>{title}</Text>
    </>}
  </Pressable>;
}

export function PrimaryButton({ theme, label, onPress, loading, disabled }: {
  theme: TempoTheme; label: string; onPress: () => unknown; loading?: boolean; disabled?: boolean;
}) {
  return <Button theme={theme} title={label} onPress={onPress} size="regular" busy={loading} disabled={disabled} />;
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
  chromeGap: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 82 },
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
  button: { alignSelf: 'center', borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  // iOS small and regular system capsules.
  buttonSmall: { minHeight: 34, paddingHorizontal: 14 },
  buttonRegular: { minHeight: 44, minWidth: 220, maxWidth: 300, paddingHorizontal: 20 },
  buttonPressed: { transform: [{ scale: .98 }] },
  buttonTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -.2, flexShrink: 1 },
  buttonTitleSmall: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -.2, flexShrink: 1 },
  sheet: { flex: 1 },
  // Centred a little above the middle, where the eye rests on an empty page.
  // A third of the free space above the content, two thirds below.
  empty: { flex: 1 },
  emptyAbove: { flex: 1 },
  emptyBelow: { flex: 2 },
  emptyCompact: { alignItems: 'center', paddingHorizontal: 20, paddingTop: 28, paddingBottom: 28 },
  emptyTitleCompact: { fontSize: 17, lineHeight: 22, fontWeight: '600', textAlign: 'center' },
  emptyTitleAfterSymbol: { marginTop: 8 },
  emptyMessage: { fontSize: 15, lineHeight: 20, marginTop: 4, textAlign: 'center', maxWidth: 300 },
  pressed: { opacity: .62 },
});

/** The type of a page title in the chrome band, for titles built by the page. */
export const chromeTitleStyle = styles.chromeTitle;
