import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { DarkTheme, DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useTransitionProgress } from 'react-native-screens';
import DragList, { type DragListRenderItemInfo } from 'react-native-draglist';

import { NativeMenuPicker, NativeSymbol } from '../components/NativeControls';
import { GroupedNavigationRow as SettingRow, tileTextInset } from '../components/GroupedNavigationRow';
import { Button, Divider, Row, Screen, Section, ToggleRow } from '../components/Primitives';
import { t, type TranslationKey } from '../i18n';
import { tempoNative } from '../native/TempoNative';
import { normalizeModuleOrder } from '../navigation';
import { grouped, tileColors, type TempoTheme } from '../theme';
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

  return <NavigationContainer theme={navigationTheme}>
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
  </NavigationContainer>;
}

function SettingsHome({ theme, snapshot, perform, openPage }: { theme: TempoTheme; snapshot: TempoSnapshot; perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>; openPage: (page: Page) => void }) {
  return <Screen theme={theme} backgroundColor={theme.background}>
    <ScrollView style={styles.scroll} alwaysBounceVertical contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
      <Section theme={theme}>
        <SettingRow theme={theme} icon="arrow.triangle.2.circlepath" tile="green" title={t('settings.sync')} onPress={() => openPage('sync')} /><Divider theme={theme} inset={tileTextInset} />
        <SettingRow theme={theme} icon="sparkles" tile="indigo" title={t('settings.ai')} onPress={() => openPage('ai')} right={<RowValue theme={theme} text={snapshot.ai?.configured ? t('settings.aiReady') : t('settings.aiNotConfigured')} />} /><Divider theme={theme} inset={tileTextInset} />
        <SettingRow theme={theme} icon="timer" tile="orange" title={t('settings.pomodoro')} onPress={() => openPage('focus')} />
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
  const content = page === 'sync' ? <SyncSettings theme={theme} value={snapshot.sync} supportsPairing={snapshot.capabilities?.includes('sync.qrPairing') ?? false} perform={perform} setMessage={setMessage} /> : page === 'ai' ? <AISettings theme={theme} value={snapshot.ai} syncConfigured={snapshot.sync?.configured ?? false} capabilities={snapshot.capabilities ?? []} preferences={snapshot.preferences} perform={perform} setMessage={setMessage} openSync={() => { setMessage(''); navigation.setParams({ page: 'sync' }); }} /> : page === 'focus' ? <FocusSettings theme={theme} value={snapshot.pomodoro} perform={perform} /> : page === 'calendar' ? <CalendarSettings theme={theme} value={snapshot.preferences} perform={perform} /> : page === 'modules' ? <ModuleSettings theme={theme} value={snapshot.preferences?.moduleOrder} supportsSelectionFeedback={snapshot.capabilities?.includes('feedback.selection') ?? false} perform={perform} /> : <AboutSettings theme={theme} value={snapshot.app} perform={perform} setMessage={setMessage} />;

  return <Screen theme={theme} backgroundColor={theme.background}><KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>{page === 'modules' ? <View style={styles.modulePage}>{content}</View> : <ScrollView style={styles.scroll} alwaysBounceVertical contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={styles.detailContent}>{content}{message ? <Text style={[styles.message, { color: theme.secondary }]}>{message}</Text> : null}</ScrollView>}</KeyboardAvoidingView></Screen>;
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
function AISettings({ theme, value, syncConfigured, capabilities, preferences, perform, setMessage, openSync }: {
  theme: TempoTheme; value: TempoSnapshot['ai']; syncConfigured: boolean; capabilities: string[];
  preferences: TempoSnapshot['preferences'];
  perform: <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;
  setMessage: (message: string) => void;
  openSync: () => void;
}) {
  const initialMode: AIProvider = value && aiProviders.includes(value.mode) ? value.mode : 'selfHosted';
  const [mode, setMode] = useState<AIProvider>(initialMode);
  const [baseURL, setBaseURL] = useState(value?.baseURL ?? aiPresets.openAI!.url);
  const [model, setModel] = useState(value?.model ?? aiPresets.openAI!.model);
  const [apiKey, setAPIKey] = useState('');
  const [summaryPrompt, setPrompt] = useState(value?.summaryPrompt ?? '');
  // One at a time: the other button waits while either is working.
  const [pending, setPending] = useState<'save' | 'test' | null>(null);
  async function save(test = false) {
    const payload = { mode, baseURL, model, apiKey, summaryPrompt };
    setPending(test ? 'test' : 'save');
    setMessage(t('settings.saving'));
    try {
      await perform('ai.save', payload);
      if (test) await perform('ai.test');
      setAPIKey('');
      setMessage(test ? t('settings.modelConnected') : t('settings.aiSaved'));
    } catch {
      setMessage(t('settings.modelConnectionFailed'));
    } finally {
      setPending(null);
    }
  }
  const selectProvider = (item: AIProvider) => {
    setMode(item);
    const preset = aiPresets[item];
    if (preset) {
      setBaseURL(preset.url);
      setModel(preset.model);
    }
  };
  const savePreference = (payload: Record<string, boolean>) => { void perform('preferences.save', payload).catch(() => undefined); };
  // The header shows what is saved, not the draft below it.
  const configured = value?.configured ?? false;
  const savedMode: AIProvider = value?.mode ?? 'selfHosted';
  const status = configured
    ? [providerLabel(savedMode), savedMode === 'selfHosted' ? undefined : value?.model].filter(Boolean).join(' · ')
    : savedMode === 'selfHosted' && !syncConfigured ? t('settings.aiNeedsSyncShort') : t('settings.aiNotConfiguredDetail');
  const supportsBrief = capabilities.includes('ai.brief');
  const supportsListSummary = capabilities.includes('rss.listSummary');
  const supportsQuickAdd = capabilities.includes('ai.parseTask');
  const noSwitch = <View />;
  return <>
    <Section theme={theme}>
      <View style={styles.aiHero}>
        <View style={[styles.aiHeroTile, { backgroundColor: tileColors.indigo }]}><NativeSymbol name="sparkles" color="#FFFFFF" size={24} containerSize={32} /></View>
        <View style={styles.aiHeroCopy}>
          <View style={styles.aiHeroStatus}>
            <View style={[styles.aiStatusDot, { backgroundColor: configured ? theme.success : theme.warning }]} />
            <Text style={[styles.aiHeroTitle, { color: theme.text }]}>{configured ? t('settings.aiReady') : t('settings.aiNotConfigured')}</Text>
          </View>
          <Text numberOfLines={2} style={[styles.aiHeroDetail, { color: theme.secondary }]}>{status}</Text>
        </View>
      </View>
    </Section>
    <Section theme={theme} title={t('settings.aiConnection')}>
      <View style={styles.choice}>
        <Text style={[styles.choiceTitle, { color: theme.text }]}>{t('settings.provider')}</Text>
        <NativeMenuPicker title={t('settings.provider')} value={mode} options={aiProviders} label={providerLabel} color={theme.secondary} onChange={selectProvider} />
      </View>
      <Divider theme={theme} />
      {mode === 'selfHosted'
        ? <Row theme={theme} title={t('settings.sync')} detail={syncConfigured ? t('settings.aiSelfHostedReady') : t('settings.aiSelfHostedNeedsSync')} onPress={syncConfigured ? undefined : openSync} />
        : <>
          <Field theme={theme} label={t('settings.apiURL')} value={baseURL} onChange={setBaseURL} />
          <Divider theme={theme} />
          <Field theme={theme} label={t('settings.model')} value={model} onChange={setModel} />
          <Divider theme={theme} />
          <Field theme={theme} label={t('settings.apiKey')} value={apiKey} onChange={setAPIKey} secure placeholder={value?.hasAPIKey ? t('settings.apiKeySavedPlaceholder') : 'sk-...'} />
        </>}
      <Divider theme={theme} />
      <Field theme={theme} label={t('settings.rssPrompt')} value={summaryPrompt} onChange={setPrompt} placeholder={t('settings.rssPromptPlaceholder')} multiline />
    </Section>
    <View style={styles.pageButtons}>
      <Button theme={theme} kind="tinted" title={t('common.save')} busy={pending === 'save'} disabled={pending === 'test'} onPress={() => { void save(false); }} style={styles.pageButtonsItem} />
      <Button theme={theme} title={t('settings.saveAndTest')} busy={pending === 'test'} disabled={pending === 'save'} onPress={() => { void save(true); }} style={styles.pageButtonsItem} />
    </View>
    {/* What the connection is for: the features that use it, with switches for the ones that run on their own. */}
    <Section theme={theme} title={t('settings.aiFeatures')}>
      {supportsBrief ? <><SettingRow theme={theme} icon="sun.max.fill" tile="orange" title={t('settings.aiBrief')} detail={t('settings.aiBriefDetail')} right={<Switch value={preferences?.aiDailyBrief ?? true} onValueChange={(aiDailyBrief) => savePreference({ aiDailyBrief })} trackColor={{ true: theme.success }} />} /><Divider theme={theme} inset={tileTextInset} /></> : null}
      {supportsListSummary ? <><SettingRow theme={theme} icon="newspaper.fill" tile="teal" title={t('settings.aiListSummary')} detail={t('settings.aiListSummaryDetail')} right={<Switch value={preferences?.aiRSSListSummary ?? true} onValueChange={(aiRSSListSummary) => savePreference({ aiRSSListSummary })} trackColor={{ true: theme.success }} />} /><Divider theme={theme} inset={tileTextInset} /></> : null}
      <SettingRow theme={theme} icon="text.cursor" tile="blue" title={t('settings.aiQuickAdd')} detail={supportsQuickAdd ? t('settings.aiQuickAddDetail') : t('settings.aiNeedsUpdate')} right={noSwitch} /><Divider theme={theme} inset={tileTextInset} />
      <SettingRow theme={theme} icon="checklist" tile="green" title={t('settings.aiPlanner')} detail={t('settings.aiPlannerDetail')} right={noSwitch} /><Divider theme={theme} inset={tileTextInset} />
      <SettingRow theme={theme} icon="translate" tile="purple" title={t('settings.aiReader')} detail={t('settings.aiReaderDetail')} right={noSwitch} />
    </Section>
    <Text style={[styles.aiFooter, { color: theme.secondary }]}>{t('settings.aiFeaturesFooter')}</Text>
  </>;
}
// The value-then-chevron of a Settings row, like "Wi-Fi   Home ›".
function RowValue({ theme, text }: { theme: TempoTheme; text: string }) {
  return <View style={styles.rowValue}>
    <Text numberOfLines={1} style={[styles.rowValueText, { color: theme.secondary }]}>{text}</Text>
    <NativeSymbol name="chevron.right" color={theme.tertiary} size={13} containerSize={20} />
  </View>;
}
function providerLabel(item: AIProvider) {
  return item === 'selfHosted' ? t('settings.aiSelfHosted') : item === 'openAI' ? 'OpenAI' : item === 'deepSeek' ? 'DeepSeek' : t('settings.compatibleAPI');
}
function FocusSettings({ theme, value, perform }: any) {
  return <Section theme={theme} title={t('settings.focusSection')}>
    <ChoiceRow theme={theme} title={t('settings.focusDuration')} current={value?.focusMinutes ?? 25} choices={[25, 35, 45, 60]} unitKey="unit.minute" action={(focus: number) => perform('pomodoro.settings', { focus })} />
    <Divider theme={theme} />
    <ChoiceRow theme={theme} title={t('settings.dailyGoal')} current={value?.dailyFocusGoal ?? 4} choices={[2, 4, 6, 8]} unitKey="unit.item" action={(dailyFocusGoal: number) => perform('pomodoro.settings', { dailyFocusGoal })} />
    <Divider theme={theme} />
    <ChoiceRow theme={theme} title={t('settings.longBreakInterval')} current={value?.longBreakEvery ?? 4} choices={[2, 3, 4, 5]} unitKey="unit.time" action={(longBreakEvery: number) => perform('pomodoro.settings', { longBreakEvery })} />
  </Section>;
}
function CalendarSettings({ theme, value, perform }: any) { const save = (payload: Record<string, boolean>) => perform('preferences.save', payload); return <Section theme={theme}><ToggleRow theme={theme} title={t('settings.weekStartsMonday')} value={value?.weekStartsMonday ?? true} onValueChange={(weekStartsMonday) => save({ weekStartsMonday })} /><Divider theme={theme} /><ToggleRow theme={theme} title={t('settings.showFestivals')} value={value?.showFestivals ?? true} onValueChange={(showFestivals) => save({ showFestivals })} /><Divider theme={theme} /><ToggleRow theme={theme} title={t('settings.showTaskIndicators')} value={value?.showTaskIndicators ?? true} onValueChange={(showTaskIndicators) => save({ showTaskIndicators })} /></Section>; }
function ModuleSettings({ theme, value, supportsSelectionFeedback, perform }: any) {
  const initial = normalizeModuleOrder(value);
  const [items, setItems] = useState<string[]>(initial);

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

  function renderItem({ item, index, onDragStart, onDragEnd, isActive }: DragListRenderItemInfo<string>) {
    const actions = [
      ...(index > 0 ? [{ name: 'decrement' as const, label: t('settings.moveUp') }] : []),
      ...(index < items.length - 1 ? [{ name: 'increment' as const, label: t('settings.moveDown') }] : []),
    ];
    return <ModuleDragRow
      theme={theme}
      title={moduleTitle(item)}
      index={index}
      isActive={isActive}
      onDragStart={() => {
        if (supportsSelectionFeedback) void perform('feedback.selection').catch(() => undefined);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      showDivider={index < items.length - 1}
      accessibilityRole="adjustable"
      accessibilityLabel={moduleTitle(item)}
      accessibilityHint={t('settings.modulesDragHint')}
      accessibilityValue={{ text: t('settings.modulePosition', { position: index + 1, count: items.length }) }}
      accessibilityActions={actions}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'decrement') void reorder(index, index - 1);
        if (nativeEvent.actionName === 'increment') void reorder(index, index + 1);
      }}
    />;
  }

  return <Section theme={theme} title={t('settings.modulesLimit')}>
    <DragList
      data={items}
      keyExtractor={(item) => item}
      renderItem={renderItem}
      onReordered={reorder}
      scrollEnabled={false}
      showsVerticalScrollIndicator={false}
      style={{ height: items.length * 56 }}
    />
    <View style={[styles.moduleHint, { borderTopColor: theme.separator }]}>
      <NativeSymbol name="hand.draw" color={theme.secondary} size={16} />
      <Text style={[styles.moduleHintText, { color: theme.secondary }]}>{t('settings.modulesDragHint')}</Text>
    </View>
  </Section>;
}
function ModuleDragRow({ theme, title, index, isActive, onDragStart, onDragEnd, showDivider, ...accessibilityProps }: {
  theme: TempoTheme;
  title: string;
  index: number;
  isActive: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  showDivider: boolean;
  accessibilityRole: 'adjustable';
  accessibilityLabel: string;
  accessibilityHint: string;
  accessibilityValue: { text: string };
  accessibilityActions: { name: 'decrement' | 'increment'; label: string }[];
  onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => void;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const highlight = useRef(new Animated.Value(0)).current;
  const dragging = useRef(false);

  const animateScale = (toValue: number, pressed = false) => {
    scale.stopAnimation();
    if (pressed) {
      Animated.timing(scale, { toValue, duration: 85, useNativeDriver: true }).start();
    } else {
      Animated.spring(scale, { toValue, stiffness: 390, damping: 27, mass: .62, useNativeDriver: true }).start();
    }
  };

  useEffect(() => {
    Animated.spring(highlight, { toValue: isActive ? 1 : 0, stiffness: 330, damping: 29, mass: .7, useNativeDriver: true }).start();
    animateScale(isActive ? 1.018 : 1);
  }, [isActive]);

  const beginDrag = () => {
    dragging.current = true;
    animateScale(1.018);
    onDragStart();
  };
  const finishPress = () => {
    if (dragging.current) {
      dragging.current = false;
      onDragEnd();
    }
    animateScale(isActive ? 1.018 : 1);
  };

  return <Animated.View style={[styles.moduleItem, { transform: [{ scale }] }, isActive && styles.moduleItemActive]}>
    <Animated.View pointerEvents="none" style={[styles.moduleHighlight, { backgroundColor: theme.accentSoft, opacity: highlight }]} />
    <Pressable
      {...accessibilityProps}
      delayLongPress={230}
      onPressIn={() => { if (!isActive) animateScale(.985, true); }}
      onLongPress={beginDrag}
      onPressOut={finishPress}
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
    </Pressable>
  </Animated.View>;
}
function AboutSettings({ theme, value, perform, setMessage }: any) { const update = value?.update; const updateAction = async () => { if (update?.state === 'available') { await perform('update.download'); return; } setMessage(t('settings.checking')); await perform('update.check'); setMessage(t('settings.checkComplete')); }; return <><Section theme={theme}><Row theme={theme} title="Tempo" detail={t('settings.tagline')} /><Divider theme={theme} /><Row theme={theme} title={t('settings.currentVersion')} detail={`v${value?.version ?? t('common.notAvailable')} (${value?.build ?? t('common.notAvailable')})`} /><Divider theme={theme} /><Row theme={theme} title={t('settings.updateStatus')} detail={update?.state === 'available' ? t('settings.updateAvailable', { version: update.version }) : update?.state === 'current' ? t('settings.upToDate') : update?.message ?? t('settings.notChecked')} /></Section><Button theme={theme} icon={update?.state === 'available' ? 'arrow.down.circle' : 'arrow.clockwise'} title={update?.state === 'available' ? t('settings.downloadUpdate') : t('settings.checkUpdate')} onPress={updateAction} style={styles.pageButton} /></>; }
function Field({ theme, label, value, onChange, placeholder, secure, multiline }: any) { return <View style={[styles.field, multiline && styles.fieldMultiline]}><Text style={[styles.fieldLabel, { color: theme.secondary }]}>{label}</Text><TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={theme.tertiary} secureTextEntry={secure} multiline={multiline} numberOfLines={multiline ? 3 : 1} autoCapitalize="none" style={[styles.fieldInput, multiline && styles.fieldInputMultiline, { color: theme.text, backgroundColor: theme.surfaceMuted }]} /></View>; }
function ChoiceRow({ theme, title, current, choices, unitKey, action }: { theme: TempoTheme; title: string; current: number; choices: number[]; unitKey: TranslationKey; action: (value: number) => unknown }) { return <View style={styles.choice}><Text style={[styles.choiceTitle, { color: theme.text }]}>{title}</Text><NativeMenuPicker title={title} value={current} options={choices} label={(value) => t(unitKey, { count: value })} color={theme.secondary} onChange={action} /></View>; }
function appearanceLabel(value: 'system' | 'light' | 'dark' | undefined) { return value === 'light' ? t('settings.appearanceLight') : value === 'dark' ? t('settings.appearanceDark') : t('settings.appearanceSystem'); }
function pageTitle(page: Page) { return ({ sync: t('settings.sync'), ai: t('settings.ai'), focus: t('settings.pomodoro'), appearance: t('settings.appearance'), calendar: t('settings.calendar'), modules: t('settings.modules'), about: t('settings.about') } as const)[page]; }
function moduleTitle(value: string) { return ({ inbox: t('settings.inbox'), today: t('settings.today'), tools: t('tools.title'), focus: t('settings.pomodoro'), pomodoro: t('settings.pomodoro'), rss: t('settings.rss'), settings: t('settings.title') } as Record<string, string>)[value] ?? value; }
const styles = StyleSheet.create({
  aiHero: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingVertical: 16 },
  aiHeroTile: { width: 52, height: 52, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  aiHeroCopy: { flex: 1, minWidth: 0 },
  aiHeroStatus: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  aiStatusDot: { width: 8, height: 8, borderRadius: 4 },
  aiHeroTitle: { fontSize: 20, lineHeight: 25, fontWeight: '700', letterSpacing: -.3 },
  aiHeroDetail: { fontSize: 14, lineHeight: 19, marginTop: 3 },
  aiFooter: { fontSize: 13, lineHeight: 18, marginHorizontal: grouped.inset + grouped.content, marginTop: -12, marginBottom: 24 },
  rowValue: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 8, maxWidth: '45%' },
  rowValueText: { fontSize: 17, lineHeight: 22, flexShrink: 1 },
  pairingHint: { paddingHorizontal: grouped.content, paddingTop: 10, paddingBottom: 16 }, cardButton: { marginHorizontal: 12, marginTop: 12 }, pageButton: { marginHorizontal: grouped.inset, marginBottom: 20 }, pageButtons: { flexDirection: 'row', gap: 12, marginHorizontal: grouped.inset, marginBottom: 20 }, pageButtonsItem: { flex: 1 }, checkSpace: { width: 24, height: 24 }, pairingHintText: { fontSize: 13, lineHeight: 19 }, scroll: { flex: 1 }, content: { flexGrow: 1, paddingTop: 6, paddingBottom: 92 }, detailContent: { flexGrow: 1, paddingTop: 6, paddingBottom: 34 }, modulePage: { flex: 1, paddingTop: 6 }, field: { paddingHorizontal: 17, paddingTop: 12, paddingBottom: 14 }, fieldMultiline: {}, fieldLabel: { fontSize: 13, lineHeight: 18, fontWeight: '400', marginBottom: 6, marginLeft: 2 }, fieldInput: { minHeight: 44, fontSize: 17, lineHeight: 22, paddingHorizontal: 12, paddingVertical: 11, borderRadius: 12 }, fieldInputMultiline: { minHeight: 88, paddingTop: 11, textAlignVertical: 'top' }, message: { textAlign: 'center', fontSize: 13, lineHeight: 18, marginTop: 4, marginBottom: 12, paddingHorizontal: 24 }, choice: { minHeight: grouped.rowHeight, paddingHorizontal: grouped.content, flexDirection: 'row', alignItems: 'center', gap: 12 }, choiceTitle: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '400', letterSpacing: -.2 },  moduleItem: { minHeight: 56, marginHorizontal: 6, borderRadius: 14 }, moduleItemActive: { zIndex: 2, shadowColor: '#000000', shadowOpacity: .12, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } }, moduleHighlight: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 14 }, modulePressable: { minHeight: 56, borderRadius: 14, overflow: 'hidden' }, moduleRow: { minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingLeft: 11, paddingRight: 3 }, moduleOrder: { width: 27, height: 27, borderRadius: 9, alignItems: 'center', justifyContent: 'center', marginRight: 12 }, moduleOrderText: { fontSize: 13, lineHeight: 17, fontWeight: '600' }, moduleTitle: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '400', letterSpacing: -.2 }, moduleDivider: { position: 'absolute', left: 50, right: 11, bottom: 0, height: StyleSheet.hairlineWidth }, moduleHint: { minHeight: 48, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13 }, moduleHintText: { flex: 1, fontSize: 13, lineHeight: 18, marginLeft: 2 }, });
