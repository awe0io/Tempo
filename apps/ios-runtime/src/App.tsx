import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import { NativeSymbol } from './components/NativeControls';
import { chromeBand, Sheet, useChromeTopInset } from './components/Primitives';
import { useForegroundOTA } from './hooks/useForegroundOTA';
import { useTempo } from './hooks/useTempo';
import { bottomChromeHeight } from './bottomChrome';
import { setAppLocale, t } from './i18n';
import { DeveloperToolsContent } from './screens/DeveloperToolsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { TasksScreen } from './screens/TasksScreen';
import { ToolsNavigator } from './screens/ToolsNavigator';
import type { TempoRoute } from './types';

type RuntimeProps = {
  route?: TempoRoute;
  locale?: string;
  palette?: 'abyss';
};

export default function App(props: RuntimeProps) {
  setAppLocale(props.locale);
  const foregroundOTA = useForegroundOTA();
  const tempo = useTempo(props.route, props.palette === 'abyss' ? 'abyss' : 'legacy');
  const { snapshot, route, theme, error, clearError, globalCommand, consumeCommand } = tempo;
  const [developerToolsVisible, setDeveloperToolsVisible] = useState(false);

  useEffect(() => {
    if (!globalCommand) return;
    setDeveloperToolsVisible(true);
    consumeCommand(globalCommand);
  }, [globalCommand, consumeCommand]);

  useEffect(() => {
    if (developerToolsVisible) void foregroundOTA.checkNow();
  }, [developerToolsVisible, foregroundOTA.checkNow]);

  return (
    <GestureHandlerRootView style={styles.safeArea}>
    <KeyboardProvider>
    <SafeAreaProvider style={[styles.safeArea, { backgroundColor: theme.background }]}>
      <StatusBar style={theme.dark ? 'light' : 'dark'} />
      {snapshot ? <RouteView tempo={tempo} /> : <View style={styles.loading}><ActivityIndicator color={theme.accent} /></View>}
      {error ? <ErrorToast theme={theme} error={error} onClose={clearError} /> : null}
      {snapshot ? <Sheet visible={developerToolsVisible} onClose={() => setDeveloperToolsVisible(false)} theme={theme} snapPoints={['82%', '96%']}>
        <DeveloperToolsContent theme={theme} snapshot={snapshot} foregroundOTA={foregroundOTA} />
      </Sheet> : null}
    </SafeAreaProvider>
    </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

/**
 * Errors drop in under the top bar, clear of the tab bar and of the undo bar
 * and composer at the bottom.
 */
function ErrorToast({ theme, error, onClose }: { theme: ReturnType<typeof useTempo>['theme']; error: string; onClose: () => void }) {
  const top = useChromeTopInset() + chromeBand;
  return <Pressable accessibilityRole="button" accessibilityLabel={t('app.closeError')} accessibilityLiveRegion="polite" onPress={onClose} style={({ pressed }) => [styles.toast, { top, backgroundColor: theme.dark ? theme.surfaceElevated : theme.text, borderColor: theme.dark ? theme.separator : 'transparent', opacity: pressed ? .82 : 1 }]}><Text numberOfLines={2} style={[styles.toastText, { color: theme.dark ? theme.text : theme.background }]}>{error}</Text><View style={styles.toastClose}><NativeSymbol name="xmark" color={theme.dark ? theme.secondary : theme.background} size={12} containerSize={20} /></View></Pressable>;
}

function RouteView({ tempo }: { tempo: ReturnType<typeof useTempo> }) {
  const { snapshot, route, theme, command, consumeCommand, perform } = tempo;
  if (!snapshot) return null;
  if (route === 'tools' || route === 'focus' || route === 'rss') return <ToolsNavigator tempo={tempo} route={route} />;
  if (route === 'inbox' || route === 'today') return <TasksScreen route={route} theme={theme} bottomChrome={bottomChromeHeight(snapshot)} tasks={snapshot.tasks} preferences={snapshot.preferences} capabilities={snapshot.capabilities ?? []} aiConfigured={snapshot.ai?.configured ?? false} command={command} consumeCommand={consumeCommand} perform={perform} />;
  return <SettingsScreen theme={theme} snapshot={snapshot} perform={perform} />;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  toast: { position: 'absolute', left: 18, right: 18, zIndex: 100, minHeight: 50, borderRadius: 25, borderWidth: StyleSheet.hairlineWidth, paddingLeft: 18, paddingRight: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', shadowColor: '#000', shadowOpacity: .28, shadowRadius: 18, shadowOffset: { width: 0, height: 9 } },
  toastText: { flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '600' },
  toastClose: { width: 30, alignItems: 'center', justifyContent: 'center', opacity: .72 },
});
