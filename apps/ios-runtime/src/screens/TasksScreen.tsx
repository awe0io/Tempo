import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, Keyboard, LayoutAnimation, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SwipeListView } from 'react-native-swipe-list-view';
import { DatePicker, Host, Spacer } from '@expo/ui/swift-ui';
import { datePickerStyle, frame, glassEffect, labelsHidden } from '@expo/ui/swift-ui/modifiers';

import { NativeSymbol, liquidGlass } from '../components/NativeControls';
import { EmptyState as PageEmptyState, NativeChromeGap, Pill, PrimaryButton, Screen, Sheet, chromeTitleStyle } from '../components/Primitives';
import { formatDate, isChineseLanguage, t, weekdayLabels } from '../i18n';
import { launchOptions } from '../launchOptions';
import { tempoNative } from '../native/TempoNative';
import { grouped, radius, type TempoTheme } from '../theme';
import type { TaskPriority, TempoCommand, TempoSnapshot, TempoTask } from '../types';

type Perform = <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;

type Props = {
  route: 'inbox' | 'today'; theme: TempoTheme; tasks: TempoTask[];
  preferences?: TempoSnapshot['preferences'];
  capabilities: string[];
  /** Whether a model is set up; the AI features below also need host support. */
  aiConfigured: boolean;
  command?: TempoCommand; consumeCommand: () => void;
  perform: Perform;
};

type SectionKey = 'main' | 'overdue' | 'completed';
type TaskSection = { key: SectionKey; title: string; data: TempoTask[] };

type AIPlanSuggestion = { title: string; dayOffset: number };
type AIPlan = { summary: string; suggestions: AIPlanSuggestion[] };
type AIParsedTask = { title?: string; dayOffset?: number; priority?: string; notes?: string };
type AIBrief = { text: string; cached: boolean };

// A completed task stays in place briefly so the check registers before it sinks.
const COMPLETION_HOLD_MS = 650;

export function TasksScreen({ route, theme, tasks, preferences, capabilities, aiConfigured, command, consumeCommand, perform }: Props) {
  const safeAreaInsets = useSafeAreaInsets();
  const supportsSelectionFeedback = capabilities.includes('feedback.selection');
  const nativeToggleFeedback = capabilities.includes('feedback.taskToggle');
  // Older hosts ignore priority on task.add; editing has always supported it.
  const supportsAddPriority = capabilities.includes('task.addPriority');
  // A shell with its own calendar draws Today's title and month itself and
  // tells the page which day it chose.
  const nativeCalendar = route === 'today' && capabilities.includes('today.nativeCalendar');
  const weekStartsMonday = preferences?.weekStartsMonday ?? true;
  const showTaskIndicators = preferences?.showTaskIndicators ?? true;
  // Festival labels come from the native calendar and are Chinese-only.
  const showFestivals = (preferences?.showFestivals ?? true) && capabilities.includes('calendar.festivals') && isChineseLanguage();
  const supportsAIParse = aiConfigured && capabilities.includes('ai.parseTask');
  const briefEnabled = aiConfigured && capabilities.includes('ai.brief') && (preferences?.aiDailyBrief ?? true);

  const [composerVisible, setComposerVisible] = useState(false);
  const [aiVisible, setAIVisible] = useState(false);
  const [editing, setEditing] = useState<TempoTask>();
  const [draftTitle, setDraftTitle] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [draftDate, setDraftDate] = useState<Date | null>(null);
  const [draftPriority, setDraftPriority] = useState<TaskPriority | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseNote, setParseNote] = useState<{ text: string; failed: boolean }>();
  const [query, setQuery] = useState('');
  const [searchActive, setSearchActive] = useState(false);
  const [showCompleted, setShowCompleted] = useState(true);
  const [undo, setUndo] = useState<TempoTask>();
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [calendarExpanded, setCalendarExpandedState] = useState(() => route === 'today' && launchOptions.calendarOpen);
  // Where the title band ends: the calendar drops over the list from there.
  const [calendarTop, setCalendarTop] = useState(0);
  const [nativeCalendarOpen, setNativeCalendarOpen] = useState(false);
  const [holding, setHolding] = useState<ReadonlySet<string>>(() => new Set());
  const holdTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const notesInput = useRef<TextInput>(null);
  // Bumped whenever the composer opens, so a slow AI reply can't fill in a different draft.
  const composerSession = useRef(0);
  // The title as typed right now, for checking a reply against after the await.
  const latestTitle = useRef(draftTitle);
  latestTitle.current = draftTitle;
  const calendar = useRef(new Animated.Value(route === 'today' && launchOptions.calendarOpen ? 1 : 0)).current;

  useEffect(() => {
    if (command?.type === 'search') {
      setQuery(command.query ?? '');
      setSearchActive(command.active ?? false);
    }
    if (command?.type === 'newTask') openComposer();
    if (command?.type === 'showCompleted') setShowCompleted(true);
    if (command?.type === 'hideCompleted') setShowCompleted(false);
    if (command?.type === 'returnToday') setSelectedDate(new Date());
    if (command?.type === 'aiAssistant') setAIVisible(true);
    if (command?.type === 'calendar') {
      const [year, month, day] = (command.date ?? '').split('-').map(Number);
      if (year && month && day) {
        const next = new Date(year, month - 1, day);
        setSelectedDate((current) => sameDay(current, next) ? current : next);
      }
      setNativeCalendarOpen(command.active ?? false);
    }
    if (command) consumeCommand();
  }, [command, consumeCommand]);

  useEffect(() => {
    const timers = holdTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);

  const setCalendarExpanded = useCallback((next: boolean) => {
    calendar.stopAnimation();
    setCalendarExpandedState(next);
    Animated.spring(calendar, { toValue: next ? 1 : 0, useNativeDriver: true, stiffness: 240, damping: 26, mass: .8 }).start();
  }, [calendar]);

  // Recomputed every render so the overdue boundary moves at midnight.
  const todayKey = dayKey(new Date());
  const viewingToday = route === 'today' && dayKey(selectedDate) === todayKey;
  const normalizedQuery = query.trim().toLowerCase();

  const sections = useMemo(() => {
    const matches = (task: TempoTask) => !normalizedQuery || `${task.title} ${task.notes}`.toLowerCase().includes(normalizedQuery);
    const order = (a: TempoTask, b: TempoTask) => compareTasks(a, b, holding);
    const live = tasks.filter((task) => task.status !== 'cancelled');
    const shown = live
      .filter((task) => route === 'inbox' ? !task.startAt : isOnDay(task, selectedDate))
      .filter((task) => showCompleted || task.status !== 'completed' || holding.has(task.id))
      .filter(matches)
      .sort(order);
    // A task just ticked off holds its place for a moment before it goes.
    const isDone = (task: TempoTask) => task.status === 'completed' && !holding.has(task.id);
    const main = shown.filter((task) => !isDone(task));
    const completed = shown.filter(isDone);
    // Unfinished work from earlier days would otherwise vanish: it has a date,
    // so it is not in the inbox, and that date is no longer today.
    const todayStart = startOfDay(new Date());
    const overdue = viewingToday
      ? live
        .filter((task) => (task.status === 'open' || holding.has(task.id)) && !isOnDay(task, selectedDate) && isOverdue(task, todayStart))
        .filter(matches)
        .sort(order)
      : [];
    const mainTitle = route === 'today' ? fullDate(selectedDate) : normalizedQuery ? t('tasks.searchResults') : t('tasks.unorganized');
    // What's left to do first; work carried over from earlier days and what's
    // already done follow it.
    const result: TaskSection[] = [
      { key: 'main', title: mainTitle, data: main },
      { key: 'overdue', title: t('tasks.overdue'), data: overdue },
      { key: 'completed', title: t('tasks.completed'), data: completed },
    ];
    return result.filter((section) => section.data.length > 0);
  }, [tasks, route, selectedDate, showCompleted, holding, normalizedQuery, viewingToday, todayKey]);

  const shownByID = useMemo(() => {
    const map = new Map<string, { task: TempoTask; section: SectionKey }>();
    for (const section of sections) for (const task of section.data) map.set(task.id, { task, section: section.key });
    return map;
  }, [sections]);

  const markedDays = useMemo(() => {
    const keys = new Set<string>();
    if (!showTaskIndicators) return keys;
    for (const task of tasks) {
      if (task.status !== 'open') continue;
      for (const value of [task.startAt, task.deadlineAt]) if (value) keys.add(dayKey(new Date(value)));
    }
    return keys;
  }, [tasks, showTaskIndicators]);

  function openComposer(task?: TempoTask) {
    setEditing(task);
    setDraftTitle(task?.title ?? '');
    setDraftNotes(task?.notes ?? '');
    setDraftDate(task
      ? (task.startAt ? startOfDay(new Date(task.startAt)) : null)
      : route === 'today' ? startOfDay(selectedDate) : null);
    setDraftPriority(task?.priority ?? null);
    setParseNote(undefined);
    composerSession.current += 1;
    setComposerVisible(true);
  }

  // One sentence in, the fields filled out: the title loses the date words and
  // the date and priority pickers move to what the sentence said.
  async function parseDraft() {
    const text = draftTitle.trim();
    if (!text || parsing) return;
    const token = composerSession.current;
    setParsing(true);
    setParseNote(undefined);
    try {
      const parsed = await tempoNative.perform('ai.parseTask', { text }, { timeoutMs: 60_000 }) as AIParsedTask;
      // The sheet was closed or reopened, or the sentence was rewritten, in the meantime.
      if (token !== composerSession.current || latestTitle.current.trim() !== text) return;
      const title = parsed.title?.trim();
      if (title) setDraftTitle(title);
      if (typeof parsed.dayOffset === 'number') setDraftDate(addDays(startOfDay(new Date()), parsed.dayOffset));
      if (parsed.priority === 'high' && supportsAddPriority) setDraftPriority('high');
      const notes = parsed.notes?.trim();
      if (notes && !draftNotes.trim()) setDraftNotes(notes);
      setParseNote({ text: t('tasks.aiParsed'), failed: false });
    } catch (reason) {
      if (token !== composerSession.current) return;
      const message = reason instanceof Error && reason.message ? reason.message : t('tasks.aiParseFailed');
      setParseNote({ text: message, failed: true });
    } finally {
      setParsing(false);
    }
  }

  function closeComposer() {
    Keyboard.dismiss();
    setTimeout(() => setComposerVisible(false), 80);
  }

  async function saveTask() {
    const title = draftTitle.trim();
    if (!title) return;
    if (editing) {
      const payload: Record<string, unknown> = { id: editing.id, title, notes: draftNotes.trim() };
      const originalDate = editing.startAt ? startOfDay(new Date(editing.startAt)) : null;
      // An empty string clears the field; the bridge drops JSON nulls.
      if (!sameOptionalDay(originalDate, draftDate)) payload.scheduledAt = draftDate ? draftDate.toISOString() : '';
      if ((editing.priority ?? null) !== draftPriority) payload.priority = draftPriority ?? '';
      await perform('task.update', payload);
    } else {
      await perform('task.add', {
        title,
        notes: draftNotes.trim(),
        forToday: false,
        scheduledAt: draftDate ? draftDate.toISOString() : undefined,
        priority: supportsAddPriority ? draftPriority ?? undefined : undefined,
      });
    }
    setDraftTitle('');
    setDraftNotes('');
    setEditing(undefined);
    setComposerVisible(false);
  }

  async function remove(task: TempoTask) {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setUndo(task);
    try {
      await perform('task.delete', { id: task.id });
    } catch (error) {
      setUndo(undefined);
      throw error;
    }
  }

  function moveTarget(section: SectionKey) {
    if (route === 'inbox' || section === 'overdue') return startOfDay(new Date());
    return addDays(startOfDay(selectedDate), 1);
  }

  async function move(task: TempoTask, section: SectionKey) {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    await perform('task.update', { id: task.id, scheduledAt: moveTarget(section).toISOString() });
  }

  // Moving changes only the start date, so a task whose deadline falls on the
  // selected day stays in this section and its swiped row must slide back.
  function staysAfterMove(task: TempoTask, section: SectionKey) {
    return route === 'today' && section !== 'overdue' && sameDay(task.deadlineAt, selectedDate);
  }

  function moveSwiped(task: TempoTask, section: SectionKey, closeRow: () => void) {
    const stays = staysAfterMove(task, section);
    void move(task, section).then(() => { if (stays) closeRow(); }, closeRow);
  }

  function release(id: string, animated: boolean) {
    const timer = holdTimers.current.get(id);
    if (timer) clearTimeout(timer);
    holdTimers.current.delete(id);
    if (animated) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setHolding((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }

  function toggle(task: TempoTask) {
    if (task.status !== 'completed') {
      const existing = holdTimers.current.get(task.id);
      if (existing) clearTimeout(existing);
      setHolding((current) => new Set(current).add(task.id));
      holdTimers.current.set(task.id, setTimeout(() => release(task.id, true), COMPLETION_HOLD_MS));
    }
    // Newer hosts give completion its own haptic; older ones only know selection.
    if (!nativeToggleFeedback && supportsSelectionFeedback) void perform('feedback.selection').catch(() => undefined);
    void perform('task.toggle', { id: task.id }).catch(() => release(task.id, false));
  }

  const dateOptions = useMemo(() => {
    const today = startOfDay(new Date());
    return [
      { key: 'none', label: t('tasks.noDate'), date: null },
      { key: 'today', label: t('tasks.today'), date: today },
      { key: 'tomorrow', label: t('tasks.tomorrow'), date: addDays(today, 1) },
      { key: 'nextWeek', label: t('tasks.nextWeek'), date: addDays(startOfWeek(today, weekStartsMonday), 7) },
    ];
  }, [weekStartsMonday, todayKey]);

  // On Today the month is the page title, and the calendar folds into it.
  const showMonthTitle = route === 'today' && !searchActive;
  // Whatever calendar is open covers the list, so VoiceOver skips the list.
  const listCovered = route === 'today' && (nativeCalendar ? nativeCalendarOpen : calendarExpanded);
  // A brief of an empty day says nothing the empty state doesn't.
  const showBrief = briefEnabled && viewingToday && !normalizedQuery && sections.length > 0;
  const canParse = supportsAIParse && !editing;

  return (
    <Screen theme={theme}>
      <View style={styles.flex}>
        <NativeChromeGap title={searchActive ? undefined : t('tasks.inbox')} theme={theme}>
          {showMonthTitle && nativeCalendar ? <View /> : showMonthTitle ? <MonthTitle
            theme={theme}
            selected={selectedDate}
            progress={calendar}
            expanded={calendarExpanded}
            onToggle={() => setCalendarExpanded(!calendarExpanded)}
            onSelect={setSelectedDate}
          /> : null}
        </NativeChromeGap>

        {route === 'today' && !nativeCalendar ? <View onLayout={(event) => setCalendarTop(event.nativeEvent.layout.y)} /> : null}

        <View
          style={styles.listPanel}
          accessibilityElementsHidden={listCovered}
          importantForAccessibility={listCovered ? 'no-hide-descendants' : 'auto'}
        >
          <SwipeListView<TempoTask>
            useSectionList
            sections={sections}
            stickySectionHeadersEnabled={false}
            style={styles.flex}
            directionalLockEnabled
            keyExtractor={(item) => item.id}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            renderSectionHeader={({ section }) => (
              <View style={[styles.groupHeader, section.key !== sections[0]?.key && styles.groupHeaderSpaced]}>
                <Text style={[styles.groupTitle, { color: section.key === 'overdue' ? theme.danger : theme.text }]}>{section.title}</Text>
                <Text style={[styles.groupCount, { color: theme.secondary }]}>{section.data.length}</Text>
              </View>
            )}
            ListHeaderComponent={showBrief ? <DailyBrief theme={theme} day={todayKey} /> : null}
            ListEmptyComponent={<EmptyState theme={theme} route={route} searching={!!normalizedQuery} viewingToday={viewingToday} onNewTask={() => openComposer()} />}
            renderItem={(data) => {
              const { item, index } = data;
              const section = (data as unknown as { section: TaskSection }).section;
              return (
                <TaskRow
                  theme={theme}
                  task={item}
                  done={item.status === 'completed'}
                  first={index === 0}
                  last={index === section.data.length - 1}
                  showDate={route !== 'today' || section.key === 'overdue'}
                  overdue={section.key === 'overdue'}
                  onOpen={() => openComposer(item)}
                  onToggle={() => toggle(item)}
                />
              );
            }}
            renderHiddenItem={(data, rowMap) => {
              const { item, index } = data;
              const section = (data as unknown as { section: TaskSection }).section;
              const target = moveTarget(section.key);
              return (
                <TaskBehindRow
                  theme={theme}
                  first={index === 0}
                  last={index === section.data.length - 1}
                  moveLabel={relativeDayLabel(target) ?? shortDate(target)}
                  onMove={() => {
                    const row = rowMap[item.id];
                    const run = () => moveSwiped(item, section.key, () => row?.closeRow());
                    if (row) row.manuallySwipeRow(460, run); else run();
                  }}
                  onDelete={() => {
                    const row = rowMap[item.id];
                    if (row) row.manuallySwipeRow(-460, () => void remove(item));
                    else void remove(item);
                  }}
                />
              );
            }}
            leftOpenValue={76}
            leftActivationValue={112}
            leftActionValue={460}
            stopLeftSwipe={132}
            rightOpenValue={-76}
            rightActivationValue={-112}
            rightActionValue={-460}
            stopRightSwipe={-132}
            directionalDistanceChangeThreshold={6}
            swipeToOpenPercent={38}
            swipeToClosePercent={42}
            swipeToOpenVelocityContribution={6}
            friction={8}
            tension={78}
            restSpeedThreshold={0.5}
            restDisplacementThreshold={0.5}
            closeOnRowOpen
            closeOnScroll
            useNativeDriver
            onLeftActionStatusChange={({ isActivated }) => {
              if (isActivated && supportsSelectionFeedback) void perform('feedback.selection').catch(() => undefined);
            }}
            onRightActionStatusChange={({ isActivated }) => {
              if (isActivated && supportsSelectionFeedback) void perform('feedback.selection').catch(() => undefined);
            }}
            onLeftAction={(rowKey, rowMap) => {
              const entry = shownByID.get(rowKey);
              if (entry) moveSwiped(entry.task, entry.section, () => rowMap[rowKey]?.closeRow());
            }}
            onRightAction={(rowKey) => {
              const entry = shownByID.get(rowKey);
              if (entry) void remove(entry.task);
            }}
            contentContainerStyle={[sections.length ? styles.listContent : styles.emptyContent, { paddingBottom: 49 + safeAreaInsets.bottom + 24 }]}
          />
        </View>

        {/* The calendar is a sheet of glass that drops from the title over
            the tasks, which stay where they are and dim a little; touching
            them, to tap or to scroll, folds it. */}
        {route === 'today' && !nativeCalendar ? <View pointerEvents="box-none" style={[styles.calendarLayer, { top: calendarTop }]}>
          <Animated.View
            pointerEvents={calendarExpanded ? 'auto' : 'none'}
            style={[StyleSheet.absoluteFill, styles.calendarScrim, { opacity: calendar.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }) }]}
          >
            <Pressable
              accessible={false}
              importantForAccessibility="no"
              onPressIn={() => setCalendarExpanded(false)}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
          <CalendarStrip
            theme={theme}
            selected={selectedDate}
            onSelect={setSelectedDate}
            progress={calendar}
            expanded={calendarExpanded}
            onExpandedChange={setCalendarExpanded}
            mondayFirst={weekStartsMonday}
            markedDays={markedDays}
            showFestivals={showFestivals}
          />
        </View> : null}

        {undo ? <UndoBanner key={undo.id} task={undo} theme={theme} bottomInset={safeAreaInsets.bottom} onUndo={() => perform('task.restore', { id: undo.id })} onDismiss={() => setUndo(undefined)} /> : null}
      </View>

      <Sheet visible={composerVisible} onClose={closeComposer} theme={theme} snapPoints={['72%', '94%']}>
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetBody}>
          <Text style={[styles.sheetTitle, { color: theme.text }]}>{editing ? t('tasks.edit') : route === 'today' ? t('tasks.schedule') : t('tasks.capture')}</Text>
          <View style={[styles.titleField, { backgroundColor: theme.surface }]}>
            <TextInput
              autoFocus
              value={draftTitle}
              onChangeText={setDraftTitle}
              onSubmitEditing={() => notesInput.current?.focus()}
              blurOnSubmit={false}
              returnKeyType="next"
              placeholder={canParse ? t('tasks.titlePlaceholderAI') : t('tasks.titlePlaceholder')}
              placeholderTextColor={theme.tertiary}
              style={[styles.titleInput, canParse && styles.titleInputWithAction, { color: theme.text }]}
            />
            {canParse ? <Pressable
              accessibilityRole="button"
              accessibilityLabel={parsing ? t('tasks.aiParsing') : t('tasks.aiParse')}
              accessibilityState={{ disabled: !draftTitle.trim(), busy: parsing }}
              disabled={!draftTitle.trim() || parsing}
              hitSlop={6}
              onPress={() => { void parseDraft(); }}
              style={({ pressed }) => [styles.parseButton, { backgroundColor: draftTitle.trim() ? theme.accentSoft : theme.surfaceMuted, opacity: pressed ? .6 : 1 }]}
            >
              {parsing
                ? <ActivityIndicator size="small" color={theme.accent} />
                : <NativeSymbol name="sparkles" color={draftTitle.trim() ? theme.accent : theme.tertiary} size={16} containerSize={22} />}
            </Pressable> : null}
          </View>
          {canParse && parseNote ? <Text accessibilityLiveRegion="polite" style={[styles.parseNote, { color: parseNote.failed ? theme.danger : theme.accent }]}>{parseNote.text}</Text> : null}
          <TextInput
            ref={notesInput}
            value={draftNotes}
            onChangeText={setDraftNotes}
            placeholder={t('tasks.notesPlaceholder')}
            placeholderTextColor={theme.tertiary}
            multiline
            textAlignVertical="top"
            style={[styles.notesInput, { color: theme.text, backgroundColor: theme.surface }]}
          />
          <Text style={[styles.fieldLabel, { color: theme.secondary }]}>{t('tasks.date')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
            {dateOptions.map((option) => <Pill
              key={option.key}
              theme={theme}
              label={option.label}
              selected={sameOptionalDay(option.date, draftDate)}
              onPress={() => setDraftDate(option.date)}
            />)}
            <Host matchContents style={styles.datePickerHost}>
              <DatePicker
                title={t('tasks.pickDate')}
                selection={draftDate ?? startOfDay(new Date())}
                displayedComponents={['date']}
                onDateChange={(date) => setDraftDate(startOfDay(date))}
                modifiers={[datePickerStyle('compact'), labelsHidden()]}
              />
            </Host>
          </ScrollView>
          {editing || supportsAddPriority ? <>
            <Text style={[styles.fieldLabel, { color: theme.secondary }]}>{t('tasks.priority')}</Text>
            <View style={styles.chips}>
              <Pill theme={theme} label={t('tasks.priorityNormal')} selected={draftPriority !== 'high'} onPress={() => setDraftPriority(null)} />
              <Pill theme={theme} label={t('tasks.priorityHigh')} selected={draftPriority === 'high'} onPress={() => setDraftPriority('high')} />
            </View>
          </> : null}
          <Text style={[styles.destination, { color: theme.secondary }]}>{draftDate ? t('tasks.scheduleDestination', { date: fullDate(draftDate) }) : t('tasks.inboxDestination')}</Text>
          <PrimaryButton theme={theme} label={editing ? t('tasks.saveChanges') : t('tasks.add')} onPress={saveTask} disabled={!draftTitle.trim()} />
        </ScrollView>
      </Sheet>
      <Sheet visible={aiVisible} onClose={() => setAIVisible(false)} theme={theme} snapPoints={['78%', '94%']}>
        <AIPlanner
          theme={theme}
          selectedDate={selectedDate}
          perform={perform}
          onClose={() => setAIVisible(false)}
        />
      </Sheet>
    </Screen>
  );
}

// A few lines about the day, written by the model and cached for the day by
// the host. It goes straight to the bridge: a failure here is the card's to
// show, not a toast over the whole app.
function DailyBrief({ theme, day }: { theme: TempoTheme; day: string }) {
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async (force: boolean) => {
    const request = ++latest.current;
    setLoading(true);
    setFailed(false);
    try {
      const brief = await tempoNative.perform('ai.brief', { force }, { timeoutMs: 90_000 }) as AIBrief;
      if (request !== latest.current) return;
      const next = brief.text?.trim() ?? '';
      setText(next);
      setFailed(!next);
    } catch {
      if (request === latest.current) setFailed(true);
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(false); }, [day, load]);

  const showText = !!text && !failed;
  return <View style={[styles.brief, { backgroundColor: theme.surface }]}>
    <View style={styles.briefHeader}>
      <NativeSymbol name="sparkles" color={theme.accent} size={13} containerSize={18} />
      <Text style={[styles.briefTitle, { color: theme.accent }]}>{t('tasks.brief')}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('tasks.briefRefresh')}
        accessibilityState={{ busy: loading }}
        disabled={loading}
        hitSlop={10}
        onPress={() => { void load(true); }}
        style={({ pressed }) => [styles.briefRefresh, pressed && styles.briefRefreshPressed]}
      >
        {loading ? <ActivityIndicator size="small" color={theme.tertiary} /> : <NativeSymbol name="arrow.clockwise" color={theme.tertiary} size={13} containerSize={22} />}
      </Pressable>
    </View>
    {showText
      ? <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded((current) => !current)}>
        <Text numberOfLines={expanded ? undefined : 4} style={[styles.briefText, { color: theme.text, opacity: loading ? .5 : 1 }]}>{text}</Text>
      </Pressable>
      : loading
        ? <Text style={[styles.briefText, { color: theme.secondary }]}>{t('tasks.briefLoading')}</Text>
        : <View style={styles.briefFailure}>
          <Text style={[styles.briefText, styles.briefFailureText, { color: theme.secondary }]}>{t('tasks.briefFailed')}</Text>
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => { void load(false); }}><Text style={[styles.briefRetry, { color: theme.accent }]}>{t('tasks.briefRetry')}</Text></Pressable>
        </View>}
  </View>;
}

function AIPlanner({ theme, selectedDate, perform, onClose }: {
  theme: TempoTheme;
  selectedDate: Date;
  perform: Perform;
  onClose: () => void;
}) {
  const [goal, setGoal] = useState('');
  const [plan, setPlan] = useState<AIPlan>();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');

  async function generate() {
    if (!goal.trim() || loading) return;
    setLoading(true);
    setError('');
    try {
      const next = await perform<AIPlan>('ai.plan', { goal: goal.trim() });
      setPlan(next);
      setSelected(new Set(next.suggestions.map((_, index) => index)));
    } catch {
      setError(t('tasks.aiUnavailable'));
    } finally {
      setLoading(false);
    }
  }

  async function apply() {
    if (!plan || selected.size === 0 || applying) return;
    setApplying(true);
    try {
      for (const [index, suggestion] of plan.suggestions.entries()) {
        if (!selected.has(index)) continue;
        const date = addDays(selectedDate, Math.max(0, Math.min(14, suggestion.dayOffset)));
        await perform('task.add', { title: suggestion.title, notes: '', forToday: true, scheduledAt: date.toISOString() });
      }
      onClose();
    } catch {
      setError(t('tasks.aiApplyFailed'));
    } finally {
      setApplying(false);
    }
  }

  function toggle(index: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index); else next.add(index);
      return next;
    });
  }

  return <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={styles.aiBody}>
    <Text style={[styles.sheetTitle, styles.aiTitle, { color: theme.text }]}>{t('tasks.aiTitle')}</Text>
    <Text style={[styles.aiDescription, { color: theme.secondary }]}>{t('tasks.aiDescription')}</Text>
    <TextInput
      value={goal}
      onChangeText={setGoal}
      placeholder={t('tasks.aiPlaceholder')}
      placeholderTextColor={theme.tertiary}
      multiline
      style={[styles.aiInput, { color: theme.text, backgroundColor: theme.surface }]}
    />
    <PrimaryButton theme={theme} label={t('tasks.aiGenerate')} onPress={generate} loading={loading} disabled={!goal.trim()} />
    {error ? <Text accessibilityRole="alert" style={[styles.aiError, { color: theme.danger }]}>{error}</Text> : null}
    {plan ? <>
      <Text style={[styles.aiSummary, { color: theme.secondary }]}>{plan.summary}</Text>
      <View style={[styles.aiSuggestions, { backgroundColor: theme.surface }]}>
        {plan.suggestions.map((suggestion, index) => <Pressable
          key={`${suggestion.title}-${suggestion.dayOffset}-${index}`}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: selected.has(index) }}
          onPress={() => toggle(index)}
          style={({ pressed }) => [styles.aiSuggestion, index > 0 && { borderTopColor: theme.separator, borderTopWidth: StyleSheet.hairlineWidth }, pressed && styles.aiSuggestionPressed]}
        >
          <NativeSymbol name={selected.has(index) ? 'checkmark.circle.fill' : 'circle'} color={selected.has(index) ? theme.accent : theme.tertiary} size={21} containerSize={28} />
          <View style={styles.aiSuggestionText}>
            <Text style={[styles.aiSuggestionTitle, { color: theme.text }]}>{suggestion.title}</Text>
            <Text style={[styles.aiSuggestionDate, { color: theme.secondary }]}>{suggestion.dayOffset === 0 ? t('tasks.today') : t('tasks.aiDaysLater', { count: suggestion.dayOffset })}</Text>
          </View>
        </Pressable>)}
      </View>
      <PrimaryButton theme={theme} label={t('tasks.aiAddSelected', { count: selected.size })} onPress={apply} loading={applying} disabled={selected.size === 0} />
    </> : null}
  </ScrollView>;
}

/**
 * The title band's date, with the calendar folded away inside it: tap to
 * drop the month down (the title then names the month) or fold it back. Its chevron turns with the
 * calendar, following a drag too. VoiceOver users page months with its
 * actions; everyone else swipes the open calendar sideways.
 */
function MonthTitle({ theme, selected, progress, expanded, onToggle, onSelect }: {
  theme: TempoTheme;
  selected: Date;
  progress: Animated.Value;
  expanded: boolean;
  onToggle: () => void;
  onSelect: (date: Date) => void;
}) {
  // Folded, the title names the chosen day: today, yesterday and tomorrow by
  // name, any other day by its date and weekday. Open, the month being shown.
  const relative = expanded ? undefined : relativeDayLabel(selected);
  const label = expanded
    ? formatDate(selected, { year: 'numeric', month: 'long' })
    : relative ?? formatDate(selected, { month: 'long', day: 'numeric', weekday: 'short' });
  const spoken = relative ? `${relative}, ${fullDate(selected)}` : label;
  const turn = progress.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={spoken}
    accessibilityHint={expanded ? t('tasks.collapseCalendar') : t('tasks.expandCalendar')}
    accessibilityState={{ expanded }}
    accessibilityActions={[
      { name: 'activate' },
      { name: 'previousMonth', label: t('tasks.previousMonth') },
      { name: 'nextMonth', label: t('tasks.nextMonth') },
    ]}
    onAccessibilityAction={({ nativeEvent }) => {
      if (nativeEvent.actionName === 'previousMonth') onSelect(shiftMonth(selected, -1));
      else if (nativeEvent.actionName === 'nextMonth') onSelect(shiftMonth(selected, 1));
      else onToggle();
    }}
    onPress={onToggle}
    hitSlop={6}
    style={({ pressed }) => [styles.monthTitleButton, pressed && { opacity: .55 }]}
  >
    <Text numberOfLines={1} style={[chromeTitleStyle, { color: theme.text }]}>{label}</Text>
    <Animated.View style={{ transform: [{ rotate: turn }] }}>
      <NativeSymbol name="chevron.down" color={theme.secondary} size={11} containerSize={16} />
    </Animated.View>
  </Pressable>;
}

function CalendarStrip({ theme, selected, onSelect, progress, expanded, onExpandedChange, mondayFirst, markedDays, showFestivals }: {
  theme: TempoTheme;
  selected: Date;
  onSelect: (date: Date) => void;
  progress: Animated.Value;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  mondayFirst: boolean;
  markedDays: ReadonlySet<string>;
  showFestivals: boolean;
}) {
  const gridStart = useMemo(
    () => startOfWeek(new Date(selected.getFullYear(), selected.getMonth(), 1), mondayFirst),
    [selected.getFullYear(), selected.getMonth(), mondayFirst],
  );
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  // Each cell holds the date plus one line for a festival label or task dot.
  const rowHeight = Math.max(44, Math.min(52, Math.floor((windowHeight * .5 - 108) / 6)));
  // The weekday row, the handle and the glass's padding around the rows of dates.
  const chrome = 44 + calendarPadding;
  // Only the weeks the month reaches into.
  const weeks = useMemo(() => {
    const first = new Date(selected.getFullYear(), selected.getMonth(), 1);
    const last = new Date(selected.getFullYear(), selected.getMonth() + 1, 0);
    return Math.ceil((Math.round((first.getTime() - gridStart.getTime()) / 86400000) + last.getDate()) / 7);
  }, [gridStart, selected.getFullYear(), selected.getMonth()]);
  const openHeight = chrome + rowHeight * weeks;
  const days = useMemo(() => Array.from({ length: weeks * 7 }, (_, index) => addDays(gridStart, index)), [gridStart, weeks]);
  const todayKey = dayKey(new Date());
  const festivals = useFestivals(gridStart, showFestivals);
  const dragStart = useRef(expanded ? 1 : 0);
  const liveProgress = useRef(expanded ? 1 : 0);
  useEffect(() => {
    const listener = progress.addListener(({ value }) => { liveProgress.current = value; });
    return () => progress.removeListener(listener);
  }, [progress]);
  // Pushing it up folds the calendar back into the title; sideways pages it
  // a month at a time.
  const slide = useRef(new Animated.Value(0)).current;
  const axis = useRef<'vertical' | 'horizontal'>('vertical');
  const page = useRef({ selected, onSelect });
  page.current = { selected, onSelect };
  const wantsDrag = (_: unknown, gesture: { dx: number; dy: number }) => {
    if (Math.abs(gesture.dy) > 4 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.08) { axis.current = 'vertical'; return true; }
    if (Math.abs(gesture.dx) > 8 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.2) { axis.current = 'horizontal'; return true; }
    return false;
  };
  const turnPage = (direction: 1 | -1) => {
    const { selected: current, onSelect: select } = page.current;
    const distance = windowWidth * .32;
    Animated.timing(slide, { toValue: -direction * distance, duration: 90, useNativeDriver: true }).start(() => {
      select(shiftMonth(current, direction));
      slide.setValue(direction * distance);
      Animated.spring(slide, { toValue: 0, useNativeDriver: true, stiffness: 260, damping: 26, mass: .7 }).start();
    });
  };
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: wantsDrag,
    onMoveShouldSetPanResponderCapture: wantsDrag,
    onPanResponderGrant: () => {
      if (axis.current === 'horizontal') {
        slide.stopAnimation();
        return;
      }
      progress.stopAnimation();
      dragStart.current = liveProgress.current;
    },
    onPanResponderMove: (_, gesture) => {
      if (axis.current === 'horizontal') slide.setValue(gesture.dx * .45);
      else progress.setValue(Math.max(0, Math.min(1, dragStart.current + gesture.dy / openHeight)));
    },
    onPanResponderRelease: (_, gesture) => {
      if (axis.current === 'horizontal') {
        if (gesture.dx < -48 || gesture.vx < -.35) turnPage(1);
        else if (gesture.dx > 48 || gesture.vx > .35) turnPage(-1);
        else Animated.spring(slide, { toValue: 0, useNativeDriver: true, stiffness: 260, damping: 26 }).start();
        return;
      }
      const position = Math.max(0, Math.min(1, dragStart.current + gesture.dy / openHeight));
      onExpandedChange(gesture.vy > .22 ? true : gesture.vy < -.22 ? false : position >= .5);
    },
    onPanResponderTerminationRequest: () => false,
    onPanResponderTerminate: (_, gesture) => {
      if (axis.current === 'horizontal') {
        Animated.spring(slide, { toValue: 0, useNativeDriver: true }).start();
        return;
      }
      const position = Math.max(0, Math.min(1, dragStart.current + gesture.dy / openHeight));
      onExpandedChange(position >= .5);
    },
  }), [onExpandedChange, progress, openHeight, windowWidth]);
  // It grows out of the title: scale and fade from its top edge, all on the
  // UI thread, so nothing is laid out again while it moves.
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [.92, 1], extrapolate: 'clamp' });
  const drop = progress.interpolate({ inputRange: [0, 1], outputRange: [-openHeight * .04 - 10, 0], extrapolate: 'clamp' });
  const fade = progress.interpolate({ inputRange: [0, .5, 1], outputRange: [0, .92, 1], extrapolate: 'clamp' });
  const choose = (date: Date) => {
    onSelect(date);
    onExpandedChange(false);
  };
  return (
    <Animated.View
      {...pan.panHandlers}
      pointerEvents={expanded ? 'auto' : 'none'}
      accessibilityElementsHidden={!expanded}
      importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
      style={[
        styles.calendar,
        !liquidGlass && [styles.calendarFallback, { backgroundColor: theme.surfaceElevated, borderColor: theme.separator }],
        { height: openHeight, opacity: fade, transform: [{ translateY: drop }, { scale }] },
      ]}
    >
      {liquidGlass ? <Host pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Spacer modifiers={[
          frame({ maxWidth: 100000, maxHeight: 100000 }),
          glassEffect({ glass: { variant: 'regular' }, shape: 'roundedRectangle', cornerRadius: radius.card }),
        ]} />
      </Host> : null}
      <View style={{ paddingTop: calendarPadding }}>
      <View style={styles.weekdayRow}>{weekdayLabels(mondayFirst).map((day, index) => <Text key={`${day}-${index}`} style={[styles.weekday, { color: theme.secondary }]}>{day}</Text>)}</View>
      <View style={styles.calendarGridViewport}>
        <Animated.View style={{ transform: [{ translateX: slide }] }}>
          {Array.from({ length: weeks }, (_, row) => row).map((row) => <View key={row} style={[styles.weekRow, { height: rowHeight }]}>{days.slice(row * 7, row * 7 + 7).map((date) => {
            const key = dayKey(date);
            return <DateCell
              key={key}
              date={date}
              selected={sameDay(date, selected)}
              isToday={key === todayKey}
              inCurrentMonth={date.getMonth() === selected.getMonth() && date.getFullYear() === selected.getFullYear()}
              marked={markedDays.has(key)}
              festival={festivals[key]}
              theme={theme}
              onPress={() => choose(date)}
            />;
          })}</View>)}
        </Animated.View>
      </View>
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={expanded ? t('tasks.collapseCalendar') : t('tasks.expandCalendar')}
        onAccessibilityTap={() => onExpandedChange(!expanded)}
        style={styles.calendarHandleTouch}
      >
        <Pressable onPress={() => onExpandedChange(!expanded)} hitSlop={8} style={styles.calendarHandleButton}><View style={[styles.calendarHandle, { backgroundColor: theme.tertiary }]} /></Pressable>
      </View>
      </View>
    </Animated.View>
  );
}
const calendarPadding = 8;

/** Festival labels for the 42-day grid, cached per grid so paging months is cheap. */
function useFestivals(gridStart: Date, enabled: boolean) {
  const cache = useRef(new Map<string, Record<string, string>>());
  const key = dayKey(gridStart);
  const [festivals, setFestivals] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!enabled) {
      setFestivals({});
      return undefined;
    }
    const cached = cache.current.get(key);
    if (cached) {
      setFestivals(cached);
      return undefined;
    }
    let active = true;
    // Called directly: a missing label must not raise the global error banner.
    tempoNative.perform('calendar.festivals', { from: key, days: 42 })
      .then((value) => {
        if (!active || !value || typeof value !== 'object') return;
        const labels = value as Record<string, string>;
        cache.current.set(key, labels);
        setFestivals(labels);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [key, enabled]);
  return festivals;
}

function DateCell({ date, selected, isToday, inCurrentMonth, marked, festival, theme, onPress }: {
  date: Date; selected: boolean; isToday: boolean; inCurrentMonth: boolean; marked: boolean; festival?: string; theme: TempoTheme; onPress: () => void;
}) {
  const label = [
    formatDate(date, { month: 'long', day: 'numeric', weekday: 'long' }),
    festival ? t('tasks.festival', { name: festival }) : undefined,
    marked ? t('tasks.hasTasks') : undefined,
  ].filter(Boolean).join(', ');
  const numberColor = selected ? theme.onAccent : isToday ? theme.accent : inCurrentMonth ? theme.text : theme.tertiary;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }} onPress={onPress} style={({ pressed }) => [styles.dateCell, pressed && { opacity: .55 }]}>
    <View style={[styles.dateDot, selected ? { backgroundColor: theme.accentFill } : isToday && { borderWidth: 1.5, borderColor: theme.accent }]}>
      <Text style={[styles.dateNumber, { color: numberColor, opacity: selected || inCurrentMonth ? 1 : .48 }]}>{date.getDate()}</Text>
    </View>
    <View style={styles.dateMeta}>
      {festival
        ? <Text numberOfLines={1} style={[styles.festival, { color: selected || isToday ? theme.accent : theme.secondary, opacity: inCurrentMonth ? 1 : .48 }]}>{festival}</Text>
        : marked ? <View style={[styles.taskMark, { backgroundColor: selected ? theme.accent : theme.tertiary }]} /> : null}
    </View>
  </Pressable>;
}

function TaskRow({ task, theme, done, first, last, showDate = true, overdue = false, onOpen, onToggle, swipeAnimatedValue }: {
  task: TempoTask; theme: TempoTheme; done: boolean; first: boolean; last: boolean; showDate?: boolean; overdue?: boolean;
  onOpen: () => void; onToggle: () => void; swipeAnimatedValue?: Animated.Value;
}) {
  const contentOpacity = swipeAnimatedValue?.interpolate({ inputRange: [-132, -76, 0, 76, 132], outputRange: [.9, .96, 1, .96, .9], extrapolate: 'clamp' }) ?? 1;
  const contentScale = swipeAnimatedValue?.interpolate({ inputRange: [-132, -76, 0, 76, 132], outputRange: [.985, .993, 1, .993, .985], extrapolate: 'clamp' }) ?? 1;
  const date = task.startAt ?? task.deadlineAt;
  return (
    <Animated.View style={[styles.taskRow, first && styles.groupTop, last && styles.groupBottom, { backgroundColor: theme.surface, opacity: contentOpacity, transform: [{ scale: contentScale }] }]}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done }}
        accessibilityLabel={`${done ? t('tasks.markOpen') : t('tasks.markComplete')}, ${task.title}`}
        onPress={onToggle}
        hitSlop={10}
        style={[styles.checkbox, { borderColor: done ? theme.success : theme.tertiary, backgroundColor: done ? theme.success : 'transparent' }]}
      >
        {done ? <NativeSymbol name="checkmark" color="#FFFFFF" size={11} containerSize={16} /> : null}
      </Pressable>
      <Pressable onPress={onOpen} style={({ pressed }) => [styles.taskMain, pressed && { opacity: .58 }]}>
        <View style={styles.taskText}>
          <View style={styles.titleLine}>
            {task.priority === 'high' ? <View style={[styles.priorityDot, { backgroundColor: done ? theme.tertiary : theme.danger }]} /> : null}
            <Text numberOfLines={1} style={[styles.taskTitle, { color: done ? theme.secondary : theme.text, textDecorationLine: done ? 'line-through' : 'none' }]}>{task.title}</Text>
          </View>
          {task.notes ? <Text numberOfLines={1} style={[styles.taskNotes, { color: theme.secondary }]}>{task.notes}</Text> : null}
        </View>
        {showDate && date ? <Text style={[styles.taskDate, { color: overdue ? theme.danger : theme.accent }]}>{relativeDayLabel(new Date(date)) ?? shortDate(new Date(date))}</Text> : null}
      </Pressable>
      {!last ? <View style={[styles.rowDivider, { backgroundColor: theme.separator }]} /> : null}
    </Animated.View>
  );
}

function TaskBehindRow({ theme, first, last, moveLabel, leftActionActivated = false, rightActionActivated = false, swipeAnimatedValue, onMove, onDelete }: {
  theme: TempoTheme;
  first: boolean;
  last: boolean;
  moveLabel: string;
  leftActionActivated?: boolean;
  rightActionActivated?: boolean;
  swipeAnimatedValue?: Animated.Value;
  onMove: () => void;
  onDelete: () => void;
}) {
  const moveScale = swipeAnimatedValue?.interpolate({ inputRange: [0, 14, 76, 132], outputRange: [.68, .78, 1, 1.08], extrapolate: 'clamp' }) ?? 1;
  const moveX = swipeAnimatedValue?.interpolate({ inputRange: [0, 10, 76, 132], outputRange: [-22, -16, 0, 0], extrapolate: 'clamp' }) ?? 0;
  const moveOpacity = swipeAnimatedValue?.interpolate({ inputRange: [0, 12, 76], outputRange: [0, .36, 1], extrapolate: 'clamp' }) ?? 0;
  const deleteScale = swipeAnimatedValue?.interpolate({ inputRange: [-132, -76, -14, 0], outputRange: [1.08, 1, .78, .68], extrapolate: 'clamp' }) ?? 1;
  const deleteX = swipeAnimatedValue?.interpolate({ inputRange: [-132, -76, -10, 0], outputRange: [0, 0, 16, 22], extrapolate: 'clamp' }) ?? 0;
  const deleteOpacity = swipeAnimatedValue?.interpolate({ inputRange: [-76, -12, 0], outputRange: [1, .36, 0], extrapolate: 'clamp' }) ?? 0;
  return <View style={[styles.behind, first && styles.groupTop, last && styles.groupBottom]}>
    <Animated.View style={[styles.actionBubble, { backgroundColor: leftActionActivated ? theme.accentFill : theme.surfaceMuted, borderColor: leftActionActivated ? theme.accentFill : theme.separator, opacity: moveOpacity, transform: [{ translateX: moveX }, { scale: moveScale }] }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('tasks.moveTo', { date: moveLabel })} onPress={onMove} style={({ pressed }) => [styles.actionPressable, pressed && styles.actionPressed]}>
        <NativeSymbol name="calendar" color={leftActionActivated ? theme.onAccent : theme.accent} size={14} containerSize={18} />
        <Text numberOfLines={1} style={[styles.actionLabel, { color: leftActionActivated ? theme.onAccent : theme.accent }]}>{moveLabel}</Text>
      </Pressable>
    </Animated.View>
    <Animated.View style={[styles.actionBubble, { backgroundColor: rightActionActivated ? theme.danger : theme.surfaceMuted, borderColor: rightActionActivated ? theme.danger : theme.separator, opacity: deleteOpacity, transform: [{ translateX: deleteX }, { scale: deleteScale }] }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('tasks.delete')} onPress={onDelete} style={({ pressed }) => [styles.actionPressable, pressed && styles.actionPressed]}>
        <NativeSymbol name="trash.fill" color={rightActionActivated ? '#FFFFFF' : theme.danger} size={14} containerSize={18} />
        <Text style={[styles.actionLabel, { color: rightActionActivated ? '#FFFFFF' : theme.danger }]}>{rightActionActivated ? t('tasks.releaseToDelete') : t('tasks.delete')}</Text>
      </Pressable>
    </Animated.View>
  </View>;
}

function UndoBanner({ task, theme, bottomInset, onUndo, onDismiss }: { task: TempoTask; theme: TempoTheme; bottomInset: number; onUndo: () => void; onDismiss: () => void }) {
  const progress = useRef(new Animated.Value(0)).current;
  const dragY = useRef(new Animated.Value(0)).current;
  const closing = useRef(false);
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function scheduleDismiss(delay = 3800) {
    if (dismissTimer.current) clearTimeout(dismissTimer.current);
    dismissTimer.current = setTimeout(() => close(), delay);
  }

  function close(completion?: () => void, dragged = false) {
    if (closing.current) return;
    closing.current = true;
    if (dismissTimer.current) clearTimeout(dismissTimer.current);
    Animated.parallel([
      Animated.timing(progress, { toValue: 0, duration: dragged ? 150 : 180, useNativeDriver: true }),
      Animated.timing(dragY, { toValue: dragged ? 92 : 0, duration: dragged ? 150 : 180, useNativeDriver: true }),
    ]).start(({ finished }) => {
      if (!finished) return;
      completion?.();
      onDismiss();
    });
  }

  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => gesture.dy > 4 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.15,
    onPanResponderGrant: () => {
      if (dismissTimer.current) clearTimeout(dismissTimer.current);
      dragY.stopAnimation();
    },
    onPanResponderMove: (_, gesture) => dragY.setValue(Math.max(0, gesture.dy)),
    onPanResponderRelease: (_, gesture) => {
      if (gesture.dy > 34 || gesture.vy > .5) {
        close(undefined, true);
        return;
      }
      Animated.spring(dragY, { toValue: 0, useNativeDriver: true, stiffness: 330, damping: 28, mass: .72 }).start();
      scheduleDismiss(2600);
    },
    onPanResponderTerminate: () => {
      Animated.spring(dragY, { toValue: 0, useNativeDriver: true, stiffness: 330, damping: 28, mass: .72 }).start();
      scheduleDismiss(2600);
    },
  }), [dragY]);

  useEffect(() => {
    Animated.spring(progress, { toValue: 1, useNativeDriver: true, stiffness: 250, damping: 24, mass: .72 }).start();
    scheduleDismiss();
    return () => {
      if (dismissTimer.current) clearTimeout(dismissTimer.current);
    };
  }, [progress]);

  return (
    <Animated.View {...pan.panHandlers} style={[styles.undoBanner, {
      bottom: 49 + bottomInset + 12,
      backgroundColor: theme.surfaceElevated,
      borderColor: theme.separator,
      opacity: progress,
      transform: [
        { translateY: Animated.add(progress.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }), dragY) },
        { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [.97, 1] }) },
      ],
    }]}>
      <View style={styles.undoText}>
        <Text style={[styles.undoTitle, { color: theme.text }]}>{t('tasks.deleted')}</Text>
        <Text numberOfLines={1} style={[styles.undoTask, { color: theme.secondary }]}>{task.title}</Text>
      </View>
      <Pressable onPress={() => close(onUndo)} style={({ pressed }) => [styles.undoButton, pressed && { opacity: .52 }]}>
        <Text style={[styles.undoButtonText, { color: theme.accent }]}>{t('tasks.undo')}</Text>
      </Pressable>
    </Animated.View>
  );
}

function EmptyState({ theme, route, searching, viewingToday, onNewTask }: {
  theme: TempoTheme;
  route: string;
  searching: boolean;
  viewingToday: boolean;
  onNewTask: () => void;
}) {
  const newTask = { title: t('tasks.newTask'), icon: 'plus' as const, onPress: onNewTask };
  const content = searching
    ? { symbol: 'magnifyingglass' as const, title: t('tasks.noMatches'), message: t('tasks.tryAnotherSearch') }
    : route !== 'today'
      ? { symbol: 'tray.fill' as const, title: t('tasks.inboxEmpty'), message: t('tasks.captureAnything'), action: newTask }
      : viewingToday
        ? { symbol: 'sun.max.fill' as const, title: t('tasks.noToday'), message: t('tasks.planToday'), action: newTask }
        : { symbol: 'calendar' as const, title: t('tasks.noDay'), message: t('tasks.planDay'), action: newTask };
  return <View style={styles.empty}><PageEmptyState theme={theme} {...content} /></View>;
}

function compareTasks(a: TempoTask, b: TempoTask, holding: ReadonlySet<string>) {
  const aDone = a.status === 'completed' && !holding.has(a.id);
  const bDone = b.status === 'completed' && !holding.has(b.id);
  if (aDone !== bDone) return aDone ? 1 : -1;
  // Most recently completed first, matching the native task screens.
  if (aDone) return (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt);
  const aOrder = a.order ?? Date.parse(a.createdAt);
  const bOrder = b.order ?? Date.parse(b.createdAt);
  return aOrder - bOrder || a.createdAt.localeCompare(b.createdAt);
}

/** Matches the native "tasks on a day" rule: a start or a deadline on that day. */
function isOnDay(task: TempoTask, date: Date) { return sameDay(task.startAt, date) || sameDay(task.deadlineAt, date); }
function isOverdue(task: TempoTask, todayStart: Date) {
  const dates = [task.startAt, task.deadlineAt].filter((value): value is string => !!value).map((value) => new Date(value));
  return dates.length > 0 && dates.every((date) => date < todayStart);
}
function sameDay(value: string | Date | null | undefined, compare: Date) { if (!value) return false; const date = typeof value === 'string' ? new Date(value) : value; return date.getFullYear() === compare.getFullYear() && date.getMonth() === compare.getMonth() && date.getDate() === compare.getDate(); }
function sameOptionalDay(a: Date | null, b: Date | null) { return a === null || b === null ? a === b : sameDay(a, b); }
function startOfDay(date: Date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()); }
function addDays(date: Date, count: number) { const result = new Date(date); result.setDate(result.getDate() + count); return result; }
function startOfWeek(date: Date, mondayFirst: boolean) { return addDays(startOfDay(date), -(mondayFirst ? (date.getDay() + 6) % 7 : date.getDay())); }
function shiftMonth(date: Date, amount: number) { const next = new Date(date.getFullYear(), date.getMonth() + amount, 1); next.setDate(Math.min(date.getDate(), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate())); return next; }
function dayKey(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
function dayOffset(date: Date) { return Math.round((startOfDay(date).getTime() - startOfDay(new Date()).getTime()) / 864e5); }
function relativeDayLabel(date: Date) {
  const offset = dayOffset(date);
  return offset === 0 ? t('tasks.today') : offset === 1 ? t('tasks.tomorrow') : offset === -1 ? t('tasks.yesterday') : undefined;
}
/** Chrome title: one date meaning only, with the month left to the list header. */
function fullDate(date: Date) { return formatDate(date, { month: 'long', day: 'numeric', weekday: 'long' }); }
function shortDate(date: Date) { return formatDate(date, { month: 'numeric', day: 'numeric' }); }

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Over the list, from the bottom of the title band down.
  calendarLayer: { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 20 },
  // Folded into the title until it's asked for, then a pane of Liquid Glass
  // (a plain elevated surface before iOS 26) that grows down out of it.
  calendar: { overflow: 'hidden', marginHorizontal: 8, marginTop: 2, paddingHorizontal: 4, borderRadius: radius.card },
  // Before Liquid Glass: a raised card with a hairline edge. The shadow needs
  // the clip off, so the card keeps its corners with the radius alone.
  calendarFallback: { overflow: 'visible', borderWidth: StyleSheet.hairlineWidth, shadowColor: '#000', shadowOpacity: .14, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } },
  calendarScrim: { backgroundColor: 'rgba(0,0,0,0.16)' },
  monthTitleButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 6 },
  weekdayRow: { height: 24, flexDirection: 'row', alignItems: 'center' },
  weekday: { flex: 1, textAlign: 'center', fontSize: 12, fontWeight: '500' },
  calendarGridViewport: { overflow: 'hidden' },
  weekRow: { flexDirection: 'row' },
  dateCell: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  dateDot: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  dateNumber: { fontSize: 15, fontWeight: '500', fontVariant: ['tabular-nums'] },
  dateMeta: { height: 11, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  festival: { fontSize: 9, lineHeight: 11, fontWeight: '500' },
  taskMark: { width: 4, height: 4, borderRadius: 2 },
  calendarHandleTouch: { height: 20, alignItems: 'center', justifyContent: 'center' },
  calendarHandleButton: { width: 104, height: 20, alignItems: 'center', justifyContent: 'center' },
  calendarHandle: { width: 34, height: 4, borderRadius: 2, opacity: .38 },
  listPanel: { flex: 1, marginTop: 10 },
  listContent: { paddingHorizontal: grouped.inset, paddingBottom: 18 },
  emptyContent: { flexGrow: 1, paddingHorizontal: grouped.inset },
  groupHeader: { minHeight: 36, paddingBottom: 8, flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 4, gap: 12 },
  groupHeaderSpaced: { marginTop: 16 },
  groupTitle: { flex: 1, fontSize: 20, lineHeight: 25, fontWeight: '700', letterSpacing: -.4 },
  groupCount: { minWidth: 26, textAlign: 'right', fontSize: 15, fontWeight: '500', fontVariant: ['tabular-nums'] },
  groupTop: { borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card },
  groupBottom: { borderBottomLeftRadius: radius.card, borderBottomRightRadius: radius.card },
  behind: { minHeight: grouped.rowHeight, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 6, overflow: 'hidden' },
  actionBubble: { width: 64, height: 44, borderRadius: radius.medium, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  actionPressable: { flex: 1, borderRadius: radius.medium, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  actionPressed: { opacity: .64, transform: [{ scale: .95 }] },
  actionLabel: { fontSize: 11, lineHeight: 15, fontWeight: '600', marginTop: 1 },
  taskRow: { minHeight: grouped.rowHeight, flexDirection: 'row', alignItems: 'center', paddingLeft: 15 },
  // 24pt plus a 10pt hit slop on each side meets the 44pt touch target.
  checkbox: { width: 24, height: 24, borderWidth: 1.6, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  taskMain: { minHeight: grouped.rowHeight, flex: 1, flexDirection: 'row', alignItems: 'center', paddingRight: 15, borderRadius: radius.small },
  taskText: { flex: 1, paddingVertical: 8 },
  titleLine: { flexDirection: 'row', alignItems: 'center' },
  priorityDot: { width: 6, height: 6, borderRadius: 3, marginRight: 7 },
  taskTitle: { flexShrink: 1, fontSize: 17, fontWeight: '400', lineHeight: 22, letterSpacing: -.2 },
  taskNotes: { fontSize: 13, lineHeight: 18, marginTop: 1 },
  taskDate: { fontSize: 13, lineHeight: 18, fontWeight: '500', fontVariant: ['tabular-nums'], marginLeft: 12 },
  rowDivider: { position: 'absolute', height: grouped.separator, left: 51, right: grouped.content, bottom: 0 },
  // Room for the floating tab bar, so the empty state reads as centered.
  empty: { flex: 1 },
  undoBanner: { position: 'absolute', left: 18, right: 18, zIndex: 20, minHeight: 58, borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, paddingLeft: 16, paddingRight: 8, flexDirection: 'row', alignItems: 'center', shadowColor: '#000000', shadowOpacity: .1, shadowRadius: 16, shadowOffset: { width: 0, height: 7 }, elevation: 5 },
  undoText: { flex: 1, minWidth: 0, paddingVertical: 9 },
  undoTitle: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  undoTask: { fontSize: 13, lineHeight: 18, marginTop: 1 },
  undoButton: { minWidth: 56, height: 42, borderRadius: radius.small, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, marginLeft: 8 },
  undoButtonText: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  sheetBody: { paddingTop: 18, paddingBottom: 32 },
  sheetTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -.4, paddingHorizontal: 24, marginBottom: 20 },
  titleField: { marginHorizontal: grouped.inset, height: 56, borderRadius: radius.card, flexDirection: 'row', alignItems: 'center' },
  titleInput: { flex: 1, height: 56, paddingHorizontal: 18, fontSize: 17 },
  titleInputWithAction: { paddingRight: 8 },
  parseButton: { width: 38, height: 38, borderRadius: 19, marginRight: 9, alignItems: 'center', justifyContent: 'center' },
  parseNote: { fontSize: 13, lineHeight: 18, marginHorizontal: 37, marginTop: 8 },
  brief: { borderRadius: radius.card, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 15, marginBottom: 6 },
  briefHeader: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 6 },
  briefTitle: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: '600' },
  briefRefresh: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', marginRight: -6 },
  briefRefreshPressed: { opacity: .5 },
  briefText: { fontSize: 15, lineHeight: 22 },
  briefFailure: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  briefFailureText: { flex: 1 },
  briefRetry: { fontSize: 15, lineHeight: 22, fontWeight: '600' },
  notesInput: { marginHorizontal: grouped.inset, minHeight: 104, borderRadius: radius.card, padding: 18, fontSize: 16, lineHeight: 22, marginTop: 12 },
  fieldLabel: { fontSize: 13, lineHeight: 18, fontWeight: '400', marginHorizontal: 37, marginTop: 20, marginBottom: 8 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20 },
  datePickerHost: { marginLeft: 4 },
  destination: { fontSize: 13, lineHeight: 18, marginHorizontal: 22, marginTop: 20, marginBottom: 20 },
  aiBody: { paddingTop: 18, paddingBottom: 44 },
  aiTitle: { paddingHorizontal: 0, marginHorizontal: 24, marginBottom: 5 },
  aiDescription: { fontSize: 14, lineHeight: 20, marginHorizontal: 24, marginBottom: 16 },
  aiInput: { minHeight: 96, borderRadius: radius.card, marginHorizontal: grouped.inset, paddingHorizontal: 16, paddingVertical: 14, fontSize: 16, lineHeight: 22, textAlignVertical: 'top', marginBottom: 12 },
  aiError: { fontSize: 13, lineHeight: 18, marginHorizontal: 24, marginTop: 10 },
  aiSummary: { fontSize: 14, lineHeight: 20, marginHorizontal: 24, marginTop: 20, marginBottom: 9 },
  aiSuggestions: { borderRadius: radius.card, overflow: 'hidden', marginHorizontal: grouped.inset, marginBottom: 14 },
  aiSuggestion: { minHeight: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 9 },
  aiSuggestionPressed: { opacity: .62 },
  aiSuggestionText: { flex: 1, marginLeft: 8 },
  aiSuggestionTitle: { fontSize: 16, lineHeight: 21, fontWeight: '500' },
  aiSuggestionDate: { fontSize: 13, lineHeight: 18, marginTop: 2 },
});
