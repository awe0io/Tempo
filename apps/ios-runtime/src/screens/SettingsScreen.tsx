import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { durations, uiSpring, uiTiming, useReducedMotion } from '../motion';
import { DarkTheme, DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useTransitionProgress } from 'react-native-screens';

import { FeatureHeader } from '../components/FeatureHeader';
import { NativeMenuPicker, NativeSymbol } from '../components/NativeControls';
import { GroupedNavigationRow as SettingRow, tileTextInset } from '../components/GroupedNavigationRow';
import { Button, Divider, Row, Screen, Section, ToggleRow, useChromeTopInset } from '../components/Primitives';
import { bottomChromeHeight, TAB_BAR_HEIGHT } from '../bottomChrome';
import { t, type TranslationKey } from '../i18n';
import { tempoNative } from '../native/TempoNative';
import { normalizeModuleOrder } from '../navigation';
import { grouped, type TempoTheme } from '../theme';
import type { TempoSnapshot } from '../types';

type Page = 'sync' | 'ai' | 'focus' | 'calendar' | 'modules' | 'about';
const appearances = ['system', 'light', 'dark'] as const;
type SettingsStackParamList = {
  home: undefined;
  detail: { page: Page };
};

const Stack = createNativeStackNavigator<SettingsStackParamList>();

export function SettingsScreen({ theme, snapshot, perform }: { theme: TempoTheme; snapshot: TempoSnapshot; perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T> }) {
  const [message, setMessage] = useState('');
  const topInset = useChromeTopInset();
  const navigationThemeBase = theme.dark ? DarkTheme : DefaultTheme;
  const navigationTheme = {
    ...navigationThemeBase,
    colors: {
      ...navigationThemeBase.colors,
      primary: theme.accent,
      background: theme.background,
      card: theme.background,
      text: theme.text,
      border: theme.separator,
      notification: theme.accent,
    },
  };

  // The runtime is drawn under the status bar, but this stack keeps starting
  // below it: there the system bar centres its title 32pt below the safe
  // area, level with the title band of the other tabs, where from the top of
  // the screen it would sit 10pt higher and jump on switching tabs. The bar
  // is shared by both pages, so it isn't dimmed on a back swipe anyway.
  return <View style={{ flex: 1, paddingTop: topInset, backgroundColor: theme.background }}><NavigationContainer theme={navigationTheme}>
    <Stack.Navigator screenOptions={{
      contentStyle: { backgroundColor: theme.background },
      headerStyle: { backgroundColor: theme.background },
      headerTintColor: theme.accent,
      headerTitleAlign: 'center',
      headerTitleStyle: { color: theme.text, fontSize: 17, fontWeight: '700' },
      headerShadowVisible: false,
      headerBackButtonDisplayMode: 'minimal',
      gestureEnabled: true,
      fullScreenGestureEnabled: true,
      animationMatchesGesture: true,
      animation: 'slide_from_right',
    }}>
      <Stack.Screen name="home" options={{ title: t('settings.title'), headerTransparent: false }}>
        {({ navigation }) => <SettingsHome theme={theme} snapshot={snapshot} perform={perform} openPage={(page) => { setMessage(''); navigation.navigate('detail', { page }); }} />}
      </Stack.Screen>
      <Stack.Screen name="detail" options={({ route }) => ({ title: pageTitle(route.params.page) })}>
        {({ route, navigation }) => <DetailPage navigation={navigation} page={route.params.page} theme={theme} snapshot={snapshot} perform={perform} message={message} setMessage={setMessage} />}
      </Stack.Screen>
    </Stack.Navigator>
  </NavigationContainer></View>;
}

function SettingsHome({ theme, snapshot, perform, openPage }: { theme: TempoTheme; snapshot: TempoSnapshot; perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>; openPage: (page: Page) => void }) {
  return <Screen theme={theme} backgroundColor={theme.background}>
    <ScrollView style={styles.scroll} alwaysBounceVertical contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.content, { paddingBottom: 92 + bottomChromeHeight(snapshot) - TAB_BAR_HEIGHT }]}>
      <Section theme={theme}>
        <SettingRow theme={theme} icon="arrow.triangle.2.circlepath" tile="green" title={t('settings.sync')} onPress={() => openPage('sync')} /><Divider theme={theme} inset={tileTextInset} />
        <SettingRow theme={theme} icon="sparkles" tile="indigo" title={t('settings.ai')} onPress={() => openPage('ai')} right={<RowValue theme={theme} text={snapshot.ai?.configured ? t('settings.aiReady') : t('settings.aiNotConfigured')} />} /><Divider theme={theme} inset={tileTextInset} />
        <SettingRow theme={theme} icon="timer" tile="red" title={t('settings.pomodoro')} onPress={() => openPage('focus')} />
      </Section>
      <Section theme={theme}>
        {/* Picked right here from a menu: three choices don't need a page. */}
        <SettingRow theme={theme} icon="circle.lefthalf.filled" tile="blue" title={t('settings.appearance')} right={<NativeMenuPicker
          title={t('settings.appearance')}
          value={snapshot.preferences?.appearance ?? 'system'}
          options={appearances}
          label={appearanceLabel}
          color={theme.secondary}
          onChange={(appearance) => perform('preferences.save', { appearance })}
        />} /><Divider theme={theme} inset={tileTextInset} />
        <SettingRow theme={theme} icon="hand.tap.fill" tile="teal" title={t('settings.haptics')} right={<Switch value={snapshot.preferences?.haptics ?? true} onValueChange={(haptics) => { void perform('preferences.save', { haptics }).catch(() => undefined); }} trackColor={{ true: theme.success }} />} /><Divider theme={theme} inset={tileTextInset} />
        <SettingRow theme={theme} icon="calendar" tile="red" title={t('settings.calendar')} onPress={() => openPage('calendar')} /><Divider theme={theme} inset={tileTextInset} />
        <SettingRow theme={theme} icon="square.grid.2x2" tile="purple" title={t('settings.modules')} onPress={() => openPage('modules')} />
      </Section>
      <Section theme={theme}>
        <SettingRow theme={theme} icon="info.circle" tile="gray" title={t('settings.about')} detail={`${t('settings.tagline')} · v${snapshot.app?.version ?? t('common.notAvailable')}`} onPress={() => openPage('about')} />
      </Section>
    </ScrollView>
  </Screen>;
}

function DetailPage({ navigation, page, theme, snapshot, perform, message, setMessage }: { navigation: any; page: Page; theme: TempoTheme; snapshot: TempoSnapshot; perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>; message: string; setMessage: (value: string) => void }) {
  const transition = useTransitionProgress();

  useEffect(() => {
    let progressValue = 0;
    let closingValue = 0;
    let lastVisibility = -1;
    const publishVisibility = () => {
      const visibility = Math.max(0, Math.min(1, closingValue >= .5 ? progressValue : 1 - progressValue));
      if (Math.abs(visibility - lastVisibility) < .004) return;
      lastVisibility = visibility;
      tempoNative.setNavigationProgress(visibility);
    };
    const progressListener = transition.progress.addListener(({ value }) => {
      progressValue = value;
      publishVisibility();
    });
    const closingListener = transition.closing.addListener(({ value }) => {
      closingValue = value;
      publishVisibility();
    });

    tempoNative.setNavigationDepth(1);
    const stopTransitionStart = navigation.addListener('transitionStart', (event: { data: { closing: boolean } }) => {
      tempoNative.setNavigationDepth(event.data.closing ? 0 : 1);
    });
    const stopGestureCancel = navigation.addListener('gestureCancel', () => tempoNative.setNavigationDepth(1));
    const stopTransitionEnd = navigation.addListener('transitionEnd', (event: { data: { closing: boolean } }) => {
      if (!event.data.closing) tempoNative.setNavigationDepth(1);
    });
    return () => {
      transition.progress.removeListener(progressListener);
      transition.closing.removeListener(closingListener);
      stopTransitionStart();
      stopGestureCancel();
      stopTransitionEnd();
      tempoNative.setNavigationProgress(1);
      tempoNative.setNavigationDepth(0);
    };
  }, [navigation, transition.closing, transition.progress]);
  const content = page === 'sync' ? <SyncSettings theme={theme} value={snapshot.sync} supportsPairing={snapshot.capabilities?.includes('sync.qrPairing') ?? false} perform={perform} setMessage={setMessage} /> : page === 'ai' ? <AISettings theme={theme} value={snapshot.ai} syncConfigured={snapshot.sync?.configured ?? false} capabilities={snapshot.capabilities ?? []} preferences={snapshot.preferences} perform={perform} openSync={() => { setMessage(''); navigation.setParams({ page: 'sync' }); }} /> : page === 'focus' ? <FocusSettings theme={theme} value={snapshot.pomodoro} preferences={snapshot.preferences} perform={perform} /> : page === 'calendar' ? <CalendarSettings theme={theme} value={snapshot.preferences} perform={perform} /> : page === 'modules' ? <ModuleSettings theme={theme} value={snapshot.preferences?.moduleOrder} supportsSelectionFeedback={snapshot.capabilities?.includes('feedback.selection') ?? false} perform={perform} /> : <AboutSettings theme={theme} value={snapshot.app} perform={perform} setMessage={setMessage} />;

  return <Screen theme={theme} backgroundColor={theme.background}>{page === 'modules' ? <View style={styles.modulePage}>{content}</View> : <KeyboardAwareScrollView style={styles.scroll} bottomOffset={24} alwaysBounceVertical contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={styles.detailContent}>{content}{message ? <Text style={[styles.message, { color: theme.secondary }]}>{message}</Text> : null}</KeyboardAwareScrollView>}</Screen>;
}
function SyncSettings({ theme, value, supportsPairing, perform, setMessage }: {
  theme: TempoTheme; value: TempoSnapshot['sync']; supportsPairing: boolean;
  perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;
  setMessage: (message: string) => void;
}) {
  const configured = value?.configured ?? false;
  const scan = async () => {
    setMessage('');
    try { await perform('sync.scan'); } catch { /* Shared error banner reports presentation failures. */ }
  };
  return <>
    <Section theme={theme}>
      <Button theme={theme} kind={configured ? 'tinted' : 'filled'} icon="qrcode.viewfinder" title={configured ? t('settings.scanAgain') : t('settings.scanPairing')} onPress={supportsPairing ? scan : () => setMessage(t('settings.pairingNeedsUpdate'))} style={styles.cardButton} />
      <View style={styles.pairingHint}><Text style={[styles.pairingHintText, { color: theme.secondary }]}>{supportsPairing ? t('settings.pairingInstructions') : t('settings.pairingNeedsUpdate')}</Text></View>
    </Section>
    <Section theme={theme} title={t('settings.currentConnection')}>
      {configured ? <>
        <Row theme={theme} title={t('settings.server')} detail={value?.serverURL} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('settings.deviceName')} detail={value?.deviceName} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('settings.currentStatus')} detail={[value?.phase, value?.pendingChangeCount ? t('sync.pending', { count: value.pendingChangeCount }) : undefined].filter(Boolean).join(' · ')} />
      </> : <Row theme={theme} title={t('settings.notPaired')} detail={t('settings.notPairedDetail')} />}
    </Section>
    {configured && supportsPairing ? <Section theme={theme}>
      <ToggleRow theme={theme} title={t('settings.autoSync')} detail={t('settings.autoSyncDetail')} value={value?.autoSync ?? true} onValueChange={(autoSync) => { void perform('sync.autoSync', { autoSync }).catch(() => undefined); }} />
    </Section> : null}
    {configured ? <Button theme={theme} icon="arrow.triangle.2.circlepath" title={t('settings.syncNow')} onPress={() => perform('sync.now').catch(() => undefined)} style={styles.pageButton} /> : null}
  </>;
}
// The native default is 'selfHosted' (AI through the paired sync server), so
// it must be one of the choices: without it no segment was selected and the
// indicator sat under "OpenAI" with grey text. Presets match AIConnectionMode.
const aiProviders = ['selfHosted', 'openAI', 'deepSeek', 'compatible'] as const;
type AIProvider = typeof aiProviders[number];
const aiPresets: Partial<Record<AIProvider, { url: string; model: string }>> = {
  openAI: { url: 'https://api.openai.com/v1/chat/completions', model: 'gpt-5.6-terra' },
  deepSeek: { url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash' },
};
type ConnectionTest = { state: 'idle' | 'testing' | 'ok' | 'failed'; message?: string };

// Laid out like an iOS Settings feature page: what it is and whether it works
// at the top, then what it does, then the model behind it. Every change saves
// as it is made, so there is no Save button to forget.
function AISettings({ theme, value, syncConfigured, capabilities, preferences, perform, openSync }: {
  theme: TempoTheme; value: TempoSnapshot['ai']; syncConfigured: boolean; capabilities: string[];
  preferences: TempoSnapshot['preferences'];
  perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;
  openSync: () => void;
}) {
  const initialMode: AIProvider = value && aiProviders.includes(value.mode) ? value.mode : 'selfHosted';
  const [mode, setMode] = useState<AIProvider>(initialMode);
  const [baseURL, setBaseURL] = useState(value?.baseURL ?? aiPresets.openAI!.url);
  const [model, setModel] = useState(value?.model ?? aiPresets.openAI!.model);
  const [apiKey, setAPIKey] = useState('');
  const [summaryPrompt, setPrompt] = useState(value?.summaryPrompt ?? '');
  const [promptOpen, setPromptOpen] = useState(!!value?.summaryPrompt);
  const [test, setTest] = useState<ConnectionTest>({ state: 'idle' });
  // Leaving the page doesn't always end editing first, so an edit no save has
  // stored yet (one still running, or one that failed) is saved on the way out.
  const draft = useRef({ edits: 0, saved: 0, payload: { mode, baseURL, model, apiKey, summaryPrompt } });
  draft.current.payload = { mode, baseURL, model, apiKey, summaryPrompt };
  const edit = (setter: (value: string) => void) => (value: string) => { draft.current.edits += 1; setter(value); };
  useEffect(() => () => {
    if (draft.current.saved < draft.current.edits) void perform('ai.save', draft.current.payload).catch(() => undefined);
  }, [perform]);

  // An empty key keeps the saved one, so saving on every edit is safe.
  async function save(overrides: Partial<{ mode: AIProvider; baseURL: string; model: string }> = {}) {
    const payload = { mode, baseURL, model, apiKey, summaryPrompt, ...overrides };
    const edits = draft.current.edits;
    await perform('ai.save', payload);
    draft.current.saved = Math.max(draft.current.saved, edits);
    if (apiKey && draft.current.edits === edits) setAPIKey('');
  }
  async function saveQuietly(overrides?: Partial<{ mode: AIProvider; baseURL: string; model: string }>) {
    setTest({ state: 'idle' });
    try { await save(overrides); } catch { setTest({ state: 'failed', message: t('settings.aiSaveFailed') }); }
  }
  async function runTest() {
    setTest({ state: 'testing' });
    try {
      await save();
      await perform('ai.test');
      setTest({ state: 'ok' });
    } catch (reason) {
      setTest({ state: 'failed', message: reason instanceof Error && reason.message ? reason.message : t('settings.modelConnectionFailed') });
    }
  }
  const selectProvider = (item: AIProvider) => {
    const preset = aiPresets[item];
    draft.current.edits += 1;
    setMode(item);
    if (preset) {
      setBaseURL(preset.url);
      setModel(preset.model);
    }
    void saveQuietly({ mode: item, ...(preset ? { baseURL: preset.url, model: preset.model } : {}) });
  };
  const savePreference = (payload: Record<string, boolean>) => { void perform('preferences.save', payload).catch(() => undefined); };

  // The header shows what is saved, not the draft below it.
  const configured = value?.configured ?? false;
  const savedMode: AIProvider = value?.mode ?? 'selfHosted';
  const status = configured
    ? [providerLabel(savedMode), savedMode === 'selfHosted' ? undefined : value?.model].filter(Boolean).join(' · ')
    : savedMode === 'selfHosted' && !syncConfigured ? t('settings.aiNeedsSyncShort') : t('settings.aiNotConfigured');
  const supportsBrief = capabilities.includes('ai.brief');
  const supportsListSummary = capabilities.includes('rss.listSummary');
  const direct = mode !== 'selfHosted';

  return <>
    <FeatureHeader
      theme={theme}
      tagline={t('settings.aiTagline')}
      status={configured ? `${t('settings.aiReady')} · ${status}` : status}
      statusLabel={`${configured ? t('settings.aiReady') : t('settings.aiNotConfigured')}, ${status}`}
      tone={configured ? 'success' : 'accent'}
    />

    {supportsBrief || supportsListSummary ? <>
      <Section theme={theme} title={t('settings.aiAutomatic')}>
        {supportsBrief ? <SettingRow theme={theme} icon="sun.max.fill" tile="orange" title={t('settings.aiBrief')} right={<Switch value={preferences?.aiDailyBrief ?? true} onValueChange={(aiDailyBrief) => savePreference({ aiDailyBrief })} trackColor={{ true: theme.success }} />} /> : null}
        {supportsBrief && supportsListSummary ? <Divider theme={theme} inset={tileTextInset} /> : null}
        {supportsListSummary ? <SettingRow theme={theme} icon="newspaper.fill" tile="teal" title={t('settings.aiListSummary')} right={<Switch value={preferences?.aiRSSListSummary ?? true} onValueChange={(aiRSSListSummary) => savePreference({ aiRSSListSummary })} trackColor={{ true: theme.success }} />} /> : null}
      </Section>
      <Text style={[styles.sectionFooter, { color: theme.secondary }]}>{t('settings.aiAlwaysAvailable')}</Text>
    </> : null}

    <Section theme={theme} title={t('settings.model')}>
      <View style={styles.choice}>
        <Text style={[styles.choiceTitle, { color: theme.text }]}>{t('settings.provider')}</Text>
        <NativeMenuPicker title={t('settings.provider')} value={mode} options={aiProviders} label={providerLabel} color={theme.secondary} onChange={selectProvider} />
      </View>
      <Divider theme={theme} />
      {direct ? <>
        {mode === 'compatible' ? <>
          <FormField theme={theme} label={t('settings.apiURL')} value={baseURL} onChangeText={edit(setBaseURL)} onEndEditing={() => { void saveQuietly(); }} placeholder="https://…/chat/completions" keyboardType="url" />
          <Divider theme={theme} />
        </> : null}
        <FormField theme={theme} label={t('settings.model')} value={model} onChangeText={edit(setModel)} onEndEditing={() => { void saveQuietly(); }} placeholder={aiPresets[mode]?.model ?? 'model'} />
        <Divider theme={theme} />
        <FormField theme={theme} label={t('settings.apiKey')} value={apiKey} onChangeText={edit(setAPIKey)} onEndEditing={() => { if (apiKey) void saveQuietly(); }} placeholder={value?.hasAPIKey ? t('settings.apiKeySaved') : t('settings.apiKeyRequired')} secure />
      </> : <Row theme={theme} title={t('settings.syncServer')} onPress={syncConfigured ? undefined : openSync} right={<RowValue theme={theme} text={syncConfigured ? t('settings.paired') : t('settings.notPaired')} chevron={!syncConfigured} />} />}
      <Divider theme={theme} />
      <Pressable accessibilityRole="button" accessibilityState={{ busy: test.state === 'testing' }} disabled={test.state === 'testing'} onPress={() => { void runTest(); }} style={({ pressed }) => [styles.choice, pressed && styles.rowPressed]}>
        <Text style={[styles.choiceTitle, { color: theme.accent }]}>{t('settings.testConnection')}</Text>
        {test.state === 'testing' ? <ActivityIndicator size="small" color={theme.secondary} />
          : test.state === 'ok' ? <View style={styles.testResult}><NativeSymbol name="checkmark.circle.fill" color={theme.success} size={15} containerSize={18} /><Text style={[styles.testText, { color: theme.success }]}>{t('settings.modelConnected')}</Text></View>
          : test.state === 'failed' ? <NativeSymbol name="exclamationmark.circle.fill" color={theme.danger} size={15} containerSize={18} /> : null}
      </Pressable>
    </Section>
    {test.state === 'failed' && test.message
      ? <Text accessibilityRole="alert" style={[styles.sectionFooter, { color: theme.danger }]}>{test.message}</Text>
      : <Text style={[styles.sectionFooter, { color: theme.secondary }]}>{direct ? t('settings.aiDirectFooter') : t('settings.aiSelfHostedReady')}</Text>}

    <Section theme={theme} title={t('settings.aiAdvanced')}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: promptOpen }} onPress={() => setPromptOpen((open) => !open)} style={({ pressed }) => [styles.choice, pressed && styles.rowPressed]}>
        <Text style={[styles.choiceTitle, { color: theme.text }]}>{t('settings.summaryPrompt')}</Text>
        <Text numberOfLines={1} style={[styles.rowValueText, styles.promptValue, { color: theme.secondary }]}>{summaryPrompt.trim() ? t('settings.custom') : t('settings.builtIn')}</Text>
        <NativeSymbol name={promptOpen ? 'chevron.up' : 'chevron.down'} color={theme.tertiary} size={13} containerSize={20} />
      </Pressable>
      {promptOpen ? <>
        <Divider theme={theme} />
        <TextInput
          value={summaryPrompt}
          onChangeText={edit(setPrompt)}
          onEndEditing={() => { void saveQuietly(); }}
          placeholder={t('settings.rssPromptPlaceholder')}
          placeholderTextColor={theme.tertiary}
          multiline
          textAlignVertical="top"
          style={[styles.promptInput, { color: theme.text }]}
        />
      </> : null}
    </Section>
    <Text style={[styles.sectionFooter, { color: theme.secondary }]}>{t('settings.aiFeaturesFooter')}</Text>
  </>;
}

/** A Settings form row: the label on the left, the editable value on the right. */
function FormField({ theme, label, value, onChangeText, onEndEditing, placeholder, secure, keyboardType }: {
  theme: TempoTheme; label: string; value: string; onChangeText: (value: string) => void; onEndEditing: () => void;
  placeholder?: string; secure?: boolean; keyboardType?: 'default' | 'url';
}) {
  return <View style={styles.choice}>
    <Text style={[styles.formLabel, { color: theme.text }]}>{label}</Text>
    <TextInput
      value={value}
      onChangeText={onChangeText}
      onEndEditing={onEndEditing}
      placeholder={placeholder}
      placeholderTextColor={theme.tertiary}
      secureTextEntry={secure}
      keyboardType={keyboardType}
      autoCapitalize="none"
      autoCorrect={false}
      returnKeyType="done"
      accessibilityLabel={label}
      style={[styles.formInput, { color: theme.secondary }]}
    />
  </View>;
}
// The value-then-chevron of a Settings row, like "Wi-Fi   Home ›".
function RowValue({ theme, text, chevron = true }: { theme: TempoTheme; text: string; chevron?: boolean }) {
  return <View style={styles.rowValue}>
    <Text numberOfLines={1} style={[styles.rowValueText, { color: theme.secondary }]}>{text}</Text>
    {chevron ? <NativeSymbol name="chevron.right" color={theme.tertiary} size={13} containerSize={20} /> : null}
  </View>;
}
function providerLabel(item: AIProvider) {
  return item === 'selfHosted' ? t('settings.aiSelfHosted') : item === 'openAI' ? 'OpenAI' : item === 'deepSeek' ? 'DeepSeek' : t('settings.compatibleAPI');
}
function FocusSettings({ theme, value, preferences, perform }: any) {
  return <><Section theme={theme} title={t('settings.focusSection')}>
    <ChoiceRow theme={theme} title={t('settings.focusDuration')} current={value?.focusMinutes ?? 25} choices={[25, 35, 45, 60]} unitKey="unit.minute" action={(focus: number) => perform('pomodoro.settings', { focus })} />
    <Divider theme={theme} />
    <ChoiceRow theme={theme} title={t('settings.shortBreakDuration')} current={value?.shortBreakMinutes ?? 5} choices={[3, 5, 10, 15]} unitKey="unit.minute" action={(shortBreak: number) => perform('pomodoro.settings', { shortBreak })} />
    <Divider theme={theme} />
    <ChoiceRow theme={theme} title={t('settings.longBreakDuration')} current={value?.longBreakMinutes ?? 15} choices={[10, 15, 20, 30]} unitKey="unit.minute" action={(longBreak: number) => perform('pomodoro.settings', { longBreak })} />
    <Divider theme={theme} />
    <ChoiceRow theme={theme} title={t('settings.dailyGoal')} current={value?.dailyFocusGoal ?? 4} choices={[2, 4, 6, 8]} unitKey="unit.item" action={(dailyFocusGoal: number) => perform('pomodoro.settings', { dailyFocusGoal })} />
    <Divider theme={theme} />
    <ChoiceRow theme={theme} title={t('settings.longBreakInterval')} current={value?.longBreakEvery ?? 4} choices={[2, 3, 4, 5]} unitKey="unit.time" action={(longBreakEvery: number) => perform('pomodoro.settings', { longBreakEvery })} />
  </Section>
  <Section theme={theme}>
    <ToggleRow theme={theme} title={t('settings.completionSound')} detail={t('settings.completionSoundDetail')} value={preferences?.completionSound ?? true} onValueChange={(completionSound) => { void perform('preferences.save', { completionSound }).catch(() => undefined); }} />
  </Section></>;
}
function CalendarSettings({ theme, value, perform }: any) { const save = (payload: Record<string, boolean>) => perform('preferences.save', payload); return <Section theme={theme}><ToggleRow theme={theme} title={t('settings.weekStartsMonday')} value={value?.weekStartsMonday ?? true} onValueChange={(weekStartsMonday) => save({ weekStartsMonday })} /><Divider theme={theme} /><ToggleRow theme={theme} title={t('settings.showFestivals')} value={value?.showFestivals ?? true} onValueChange={(showFestivals) => save({ showFestivals })} /><Divider theme={theme} /><ToggleRow theme={theme} title={t('settings.showTaskIndicators')} value={value?.showTaskIndicators ?? true} onValueChange={(showTaskIndicators) => save({ showTaskIndicators })} /></Section>; }
function ModuleSettings({ theme, value, supportsSelectionFeedback, perform }: any) {
  const initial = normalizeModuleOrder(value);
  const [items, setItems] = useState<string[]>(initial);
  const dragFrom = useSharedValue(-1);
  const dragTarget = useSharedValue(-1);
  const drag = useMemo(() => ({ from: dragFrom, target: dragTarget }), [dragFrom, dragTarget]);

  async function reorder(fromIndex: number, toIndex: number) {
    if (fromIndex === toIndex || fromIndex < 0 || fromIndex >= items.length) return;
    const previous = [...items];
    const next = [...items];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return;
    const destination = Math.max(0, Math.min(toIndex, next.length));
    next.splice(destination, 0, moved);
    setItems(next);
    AccessibilityInfo.announceForAccessibility(t('settings.moduleMoved', {
      title: moduleTitle(moved),
      position: destination + 1,
    }));
    try {
      await perform('preferences.save', { moduleOrder: next.join(',') });
    } catch {
      setItems(previous);
    }
  }

  const reorderRef = useRef(reorder);
  reorderRef.current = reorder;
  const onReorder = useCallback((from: number, to: number) => { void reorderRef.current(from, to); }, []);
  const onDragStart = useCallback(() => {
    if (supportsSelectionFeedback) void perform('feedback.selection').catch(() => undefined);
  }, [perform, supportsSelectionFeedback]);

  return <Section theme={theme} title={t('settings.modulesLimit')}>
    <ModuleDragContext.Provider value={drag}><View style={{ height: items.length * MODULE_ROW_HEIGHT }}>
      {items.map((item, index) => <ModuleDragRow
        key={item}
        id={item}
        order={items}
        theme={theme}
        title={moduleTitle(item)}
        index={index}
        onDragStart={onDragStart}
        onReorder={onReorder}
        showDivider={index < items.length - 1}
        accessibilityActions={[
          ...(index > 0 ? [{ name: 'decrement' as const, label: t('settings.moveUp') }] : []),
          ...(index < items.length - 1 ? [{ name: 'increment' as const, label: t('settings.moveDown') }] : []),
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === 'decrement') void reorder(index, index - 1);
          if (nativeEvent.actionName === 'increment') void reorder(index, index + 1);
        }}
        accessibilityValue={{ text: t('settings.modulePosition', { position: index + 1, count: items.length }) }}
      />)}
    </View></ModuleDragContext.Provider>
    <View style={[styles.moduleHint, { borderTopColor: theme.separator }]}>
      <NativeSymbol name="hand.draw" color={theme.secondary} size={16} />
      <Text style={[styles.moduleHintText, { color: theme.secondary }]}>{t('settings.modulesDragHint')}</Text>
    </View>
  </Section>;
}

const MODULE_ROW_HEIGHT = 56;

// One row of the tab order. A long press lifts it; while it is held, the row
// follows the finger and the others slide out of its way, all on the UI thread.
// The order only changes in React when the finger lets go.
function ModuleDragRow({ id, order, theme, title, index, onDragStart, onReorder, showDivider, accessibilityActions, onAccessibilityAction, accessibilityValue }: {
  id: string;
  order: string[];
  theme: TempoTheme;
  title: string;
  index: number;
  onDragStart: () => void;
  onReorder: (from: number, to: number) => void;
  showDivider: boolean;
  accessibilityActions: { name: 'decrement' | 'increment'; label: string }[];
  onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => void;
  accessibilityValue: { text: string };
}) {
  const reduced = useReducedMotion();
  const count = order.length;
  // Where this row sits, in rows, while a drag is in progress.
  const slot = useSharedValue(index);
  const dragY = useSharedValue(0);
  const scale = useSharedValue(1);
  const highlight = useSharedValue(0);
  const [isActive, setActive] = useState(false);
  const shared = useModuleDrag();

  // A new order from React (a drop, a rollback or VoiceOver) moves the row home.
  useEffect(() => {
    slot.value = uiSpring(index, 'standard', reduced);
  }, [index, reduced, slot]);

  // Rows that are not being dragged make way for the one that is.
  useAnimatedReaction(() => shared.target.value, (target) => {
    const from = shared.from.value;
    if (from < 0 || from === index) return;
    let next = index;
    if (from < index && target >= index) next = index - 1;
    if (from > index && target <= index) next = index + 1;
    slot.value = uiSpring(next, 'standard', reduced);
  }, [index, reduced]);

  const lifted = useCallback(() => {
    setActive(true);
    onDragStart();
  }, [onDragStart]);
  const dropped = useCallback((from: number, to: number) => {
    setActive(false);
    onReorder(from, to);
  }, [onReorder]);

  const pan = useMemo(() => Gesture.Pan()
    .activateAfterLongPress(230)
    .onBegin(() => { scale.value = uiTiming(.985, durations.tap, reduced); })
    .onStart(() => {
      shared.from.value = index;
      shared.target.value = index;
      scale.value = uiSpring(1.018, 'snappy', reduced);
      highlight.value = uiSpring(1, 'standard', reduced);
      scheduleOnRN(lifted);
    })
    .onUpdate((event) => {
      const top = Math.max(0, Math.min((count - 1) * MODULE_ROW_HEIGHT, index * MODULE_ROW_HEIGHT + event.translationY));
      dragY.value = top - index * MODULE_ROW_HEIGHT;
      const target = Math.round(top / MODULE_ROW_HEIGHT);
      if (target !== shared.target.value) shared.target.value = target;
    })
    .onEnd(() => {
      const to = shared.target.value;
      // Land in the new slot, then let React catch up with the order.
      slot.value = to;
      dragY.value = dragY.value - (to - index) * MODULE_ROW_HEIGHT;
      dragY.value = uiSpring(0, 'standard', reduced);
      shared.from.value = -1;
      scheduleOnRN(dropped, index, to);
    })
    .onFinalize(() => {
      scale.value = uiSpring(1, 'snappy', reduced);
      highlight.value = uiSpring(0, 'standard', reduced);
    }), [count, dragY, dropped, highlight, index, lifted, reduced, scale, shared, slot]);

  const rowStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: slot.value * MODULE_ROW_HEIGHT + dragY.value }, { scale: scale.value }],
    zIndex: highlight.value > 0 ? 2 : 0,
  }));
  const highlightStyle = useAnimatedStyle(() => ({ opacity: highlight.value }));

  return <GestureDetector gesture={pan}>
    <Animated.View style={[styles.moduleItem, isActive && styles.moduleItemActive, rowStyle]}>
      <Animated.View pointerEvents="none" style={[styles.moduleHighlight, { backgroundColor: theme.accentSoft }, highlightStyle]} />
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={title}
        accessibilityHint={t('settings.modulesDragHint')}
        accessibilityValue={accessibilityValue}
        accessibilityActions={accessibilityActions}
        onAccessibilityAction={onAccessibilityAction}
        style={styles.modulePressable}
      >
        <View style={styles.moduleRow}>
          <View style={[styles.moduleOrder, { backgroundColor: isActive ? theme.accentFill : theme.surfaceMuted }]}>
            <Text style={[styles.moduleOrderText, { color: isActive ? theme.onAccent : theme.secondary }]}>{index + 1}</Text>
          </View>
          <Text style={[styles.moduleTitle, { color: theme.text }]}>{title}</Text>
          <NativeSymbol name="line.3.horizontal" color={isActive ? theme.accent : theme.tertiary} size={18} />
        </View>
        {showDivider ? <View style={[styles.moduleDivider, { backgroundColor: theme.separator }]} /> : null}
      </View>
    </Animated.View>
  </GestureDetector>;
}

// The drag in progress, shared by the rows of one list: which row was lifted
// (-1 for none) and the slot it would land in now.
const ModuleDragContext = createContext<{ from: SharedValue<number>; target: SharedValue<number> } | undefined>(undefined);
function useModuleDrag() {
  const value = useContext(ModuleDragContext);
  if (!value) throw new Error('ModuleDragRow needs a ModuleDragContext');
  return value;
}
function AboutSettings({ theme, value, perform, setMessage }: any) { const update = value?.update; const updateAction = async () => { if (update?.state === 'available') { await perform('update.download'); return; } setMessage(t('settings.checking')); await perform('update.check'); setMessage(t('settings.checkComplete')); }; return <><Section theme={theme}><Row theme={theme} title="Tempo" detail={t('settings.tagline')} /><Divider theme={theme} /><Row theme={theme} title={t('settings.currentVersion')} detail={`v${value?.version ?? t('common.notAvailable')} (${value?.build ?? t('common.notAvailable')})`} /><Divider theme={theme} /><Row theme={theme} title={t('settings.updateStatus')} detail={update?.state === 'available' ? t('settings.updateAvailable', { version: update.version }) : update?.state === 'current' ? t('settings.upToDate') : update?.message ?? t('settings.notChecked')} /></Section><Button theme={theme} icon={update?.state === 'available' ? 'arrow.down.circle' : 'arrow.clockwise'} title={update?.state === 'available' ? t('settings.downloadUpdate') : t('settings.checkUpdate')} onPress={updateAction} style={styles.pageButton} /></>; }
function ChoiceRow({ theme, title, current, choices, unitKey, action }: { theme: TempoTheme; title: string; current: number; choices: number[]; unitKey: TranslationKey; action: (value: number) => unknown }) { return <View style={styles.choice}><Text style={[styles.choiceTitle, { color: theme.text }]}>{title}</Text><NativeMenuPicker title={title} value={current} options={choices} label={(value) => t(unitKey, { count: value })} color={theme.secondary} onChange={action} /></View>; }
function appearanceLabel(value: 'system' | 'light' | 'dark' | undefined) { return value === 'light' ? t('settings.appearanceLight') : value === 'dark' ? t('settings.appearanceDark') : t('settings.appearanceSystem'); }
function pageTitle(page: Page) { return ({ sync: t('settings.sync'), ai: t('settings.ai'), focus: t('settings.pomodoro'), appearance: t('settings.appearance'), calendar: t('settings.calendar'), modules: t('settings.modules'), about: t('settings.about') } as const)[page]; }
function moduleTitle(value: string) { return ({ inbox: t('settings.inbox'), today: t('settings.today'), tools: t('tools.title'), focus: t('settings.pomodoro'), pomodoro: t('settings.pomodoro'), rss: t('settings.rss'), settings: t('settings.title') } as Record<string, string>)[value] ?? value; }
const styles = StyleSheet.create({
  sectionFooter: { fontSize: 13, lineHeight: 18, marginHorizontal: grouped.inset + grouped.content, marginTop: -12, marginBottom: 24 },
  rowPressed: { opacity: .55 },
  testResult: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  testText: { fontSize: 15, lineHeight: 20 },
  formLabel: { fontSize: 17, lineHeight: 22, letterSpacing: -.2 },
  formInput: { flex: 1, minHeight: 44, fontSize: 17, textAlign: 'right' },
  promptValue: { flex: 0 },
  promptInput: { minHeight: 112, fontSize: 15, lineHeight: 21, paddingHorizontal: grouped.content, paddingTop: 14, paddingBottom: 14 },
  rowValue: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 8, maxWidth: '45%' },
  rowValueText: { fontSize: 17, lineHeight: 22, flexShrink: 1 },
  pairingHint: { paddingHorizontal: grouped.content, paddingTop: 10, paddingBottom: 16 }, cardButton: { alignSelf: 'flex-start', marginLeft: grouped.content, marginTop: 14 }, pageButton: { marginBottom: 20 }, pairingHintText: { fontSize: 13, lineHeight: 19 }, scroll: { flex: 1 }, content: { flexGrow: 1, paddingTop: 6, paddingBottom: 92 }, detailContent: { flexGrow: 1, paddingTop: 6, paddingBottom: 34 }, modulePage: { flex: 1, paddingTop: 6 }, message: { textAlign: 'center', fontSize: 13, lineHeight: 18, marginTop: 4, marginBottom: 12, paddingHorizontal: 24 }, choice: { minHeight: grouped.rowHeight, paddingHorizontal: grouped.content, flexDirection: 'row', alignItems: 'center', gap: 12 }, choiceTitle: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '400', letterSpacing: -.2 },  moduleItem: { position: 'absolute', top: 0, left: 6, right: 6, height: MODULE_ROW_HEIGHT, borderRadius: 14 }, moduleItemActive: { zIndex: 2, shadowColor: '#000000', shadowOpacity: .12, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } }, moduleHighlight: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 14 }, modulePressable: { minHeight: 56, borderRadius: 14, overflow: 'hidden' }, moduleRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingLeft: 11, paddingRight: 3 }, moduleOrder: { width: 27, height: 27, borderRadius: 9, alignItems: 'center', justifyContent: 'center', marginRight: 12 }, moduleOrderText: { fontSize: 13, lineHeight: 17, fontWeight: '600' }, moduleTitle: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '400', letterSpacing: -.2 }, moduleDivider: { position: 'absolute', left: 50, right: 11, bottom: 0, height: StyleSheet.hairlineWidth }, moduleHint: { minHeight: 48, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13 }, moduleHintText: { flex: 1, fontSize: 13, lineHeight: 18, marginLeft: 2 }, });
