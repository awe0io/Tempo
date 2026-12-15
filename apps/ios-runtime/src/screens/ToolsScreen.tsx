import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NativeSymbol, type NativeSymbolName } from '../components/NativeControls';
import { GroupedNavigationRow, tileTextInset } from '../components/GroupedNavigationRow';
import { Divider, NativeChromeGap, Screen, Section } from '../components/Primitives';
import { bottomChromeHeight } from '../bottomChrome';
import { t } from '../i18n';
import { spacing, type TempoTheme, type TileColor } from '../theme';
import type { TempoSnapshot } from '../types';

type Tool = 'pomodoro' | 'rss';

export function ToolsScreen({ theme, snapshot, perform }: {
  theme: TempoTheme;
  snapshot: TempoSnapshot;
  perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;
}) {
  const insets = useSafeAreaInsets();
  const [opening, setOpening] = useState<Tool>();
  const timer = snapshot.pomodoro;
  const tools: { id: Tool; icon: NativeSymbolName; tile: TileColor; title: string; detail: string; status?: string; statusColor?: string }[] = [
    {
      id: 'pomodoro',
      icon: 'timer',
      tile: 'red',
      title: t('settings.pomodoro'),
      detail: t('tools.focusDetail'),
      status: timer?.status === 'running' ? t('focus.running') : timer?.status === 'paused' ? t('focus.paused') : undefined,
      // Blue while it runs; a paused timer is waiting, not in progress.
      statusColor: timer?.status === 'running' ? theme.accent : theme.secondary,
    },
    {
      id: 'rss',
      icon: 'dot.radiowaves.left.and.right',
      tile: 'orange',
      title: 'RSS',
      detail: t('tools.rssDetail'),
      status: snapshot.rss?.unreadCount ? t('rss.unread', { count: snapshot.rss.unreadCount }) : undefined,
    },
  ];

  async function openTool(tool: Tool) {
    if (opening) return;
    setOpening(tool);
    try {
      await perform('tools.open', { tool });
    } catch {
      // The shared error banner reports bridge failures.
    } finally {
      setOpening(undefined);
    }
  }

  return <Screen theme={theme}>
    <NativeChromeGap title={t('tools.title')} theme={theme} />
    <ScrollView alwaysBounceVertical showsVerticalScrollIndicator={false} contentContainerStyle={[styles.content, { paddingBottom: bottomChromeHeight(snapshot) + insets.bottom + spacing.xl }]}>
      <View style={styles.directory}><Section theme={theme}>
        {tools.map((tool, index) => <View key={tool.id}>
          <GroupedNavigationRow
            theme={theme}
            icon={tool.icon}
            tile={tool.tile}
            title={tool.title}
            detail={tool.detail}
            disabled={Boolean(opening)}
            busy={opening === tool.id}
            onPress={() => void openTool(tool.id)}
            // The state sits at the end of the row, as in Settings: "Running ›".
            right={opening === tool.id ? <ActivityIndicator size="small" color={theme.accent} /> : <View style={styles.trailing}>
              {tool.status ? <Text numberOfLines={1} style={[styles.status, { color: tool.statusColor ?? theme.secondary }]}>{tool.status}</Text> : null}
              <NativeSymbol name="chevron.right" color={theme.tertiary} size={13} containerSize={20} />
            </View>}
          />
          {index < tools.length - 1 ? <Divider theme={theme} inset={tileTextInset} /> : null}
        </View>)}
      </Section></View>
    </ScrollView>
  </Screen>;
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, paddingTop: 6 },
  directory: { width: '100%', maxWidth: 680, alignSelf: 'center' },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 8, maxWidth: '45%' },
  status: { fontSize: 17, lineHeight: 22, letterSpacing: -.2, flexShrink: 1 },
});
