import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSequence, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { AnimatedLegendList } from '@legendapp/list/reanimated';
import { DatePicker, Host } from '@expo/ui/swift-ui';
import { datePickerStyle, labelsHidden } from '@expo/ui/swift-ui/modifiers';

import { NativeSymbol } from '../components/NativeControls';
import { EmptyPage, NativeChromeGap, Pill, PrimaryButton, Screen, Sheet } from '../components/Primitives';
import { SwipeableRow, SwipeGroupProvider, useSwipeGroup } from '../components/SwipeableRow';
import { formatDate, t } from '../i18n';
import { tasksEmptyKind } from '../emptyStates';
import { tempoNative } from '../native/TempoNative';
import { listItemEntering, listItemExiting, listItemLayout, prefersReducedMotion, uiSpring, uiTiming, useReducedMotion } from '../motion';
import { addDays, compareTasks, dayKey, dayOffset, isOnDay, isOverdue, parseDayKey, sameDay, sameOptionalDay, startOfDay, startOfWeek } from '../taskDates';
import { grouped, radius, type TempoTheme } from '../theme';
import type { TaskPriority, TempoCommand, TempoSnapshot, TempoTask } from '../types';

type Perform = <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;

type Props = {
  route: 'inbox' | 'today'; theme: TempoTheme; tasks: TempoTask[];
  /** What the shell's tab bar (and timer above it) covers above the safe area. */
  bottomChrome: number;
  preferences?: TempoSnapshot['preferences'];
  capabilities: string[];
  /** Whether a model is set up; the AI features below also need host support. */
  aiConfigured: boolean;
  command?: TempoCommand; consumeCommand: (command: TempoCommand) => void;
  perform: Perform;
};

type SectionKey = 'main' | 'overdue' | 'completed';
type TaskSection = { key: SectionKey; title: string; data: TempoTask[] };
// The list is flat: each section is a header item followed by its rows.
type ListItem =
  | { type: 'header'; key: string; section: TaskSection; first: boolean }
  | { type: 'task'; key: string; task: TempoTask; section: SectionKey; first: boolean; last: boolean };

type AIPlanSuggestion = { title: string; dayOffset: number };
type AIPlan = { summary: string; suggestions: AIPlanSuggestion[] };
type AIParsedTask = { title?: string; dayOffset?: number; priority?: string; notes?: string };
type AIBrief = { text: string; cached: boolean };

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const ROW_HEIGHT_ESTIMATE = 53;

// A completed task stays in place briefly so the check registers before it sinks.
const COMPLETION_HOLD_MS = 650;

export function TasksScreen({ route, theme, bottomChrome, tasks, preferences, capabilities, aiConfigured, command, consumeCommand, perform }: Props) {
  const safeAreaInsets = useSafeAreaInsets();
  const supportsSelectionFeedback = capabilities.includes('feedback.selection');
  const nativeToggleFeedback = capabilities.includes('feedback.taskToggle');
  // Older hosts ignore priority on task.add; editing has always supported it.
  const supportsAddPriority = capabilities.includes('task.addPriority');
  // The shell draws Today's title and month and tells the page which day it
  // chose, through the calendar command.
  const nativeCalendar = route === 'today' && capabilities.includes('today.nativeCalendar');
  const weekStartsMonday = preferences?.weekStartsMonday ?? true;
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
  // Whether the shell's calendar is open over the list.
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [holding, setHolding] = useState<ReadonlySet<string>>(() => new Set());
  const holdTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const notesInput = useRef<TextInput>(null);
  // Bumped whenever the composer opens, so a slow AI reply can't fill in a different draft.
  const composerSession = useRef(0);
  // The title as typed right now, for checking a reply against after the await.
  const latestTitle = useRef(draftTitle);
  latestTitle.current = draftTitle;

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
      const next = parseDayKey(command.date);
      if (next) setSelectedDate((current) => sameDay(current, next) ? current : next);
      setCalendarOpen(command.active ?? false);
    }
    if (command) consumeCommand(command);
  }, [command, consumeCommand]);

  useEffect(() => {
    const timers = holdTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);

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

  const items = useMemo(() => {
    const result: ListItem[] = [];
    sections.forEach((section, sectionIndex) => {
      result.push({ type: 'header', key: `header-${section.key}`, section, first: sectionIndex === 0 });
      section.data.forEach((task, index) => result.push({
        type: 'task', key: task.id, task, section: section.key, first: index === 0, last: index === section.data.length - 1,
      }));
    });
    return result;
  }, [sections]);

  // Rows that just arrived (added, restored, moved here) fade in; rows that
  // only scrolled into view, or were there when the page opened, do not.
  const seenIDs = useRef<Set<string> | undefined>(undefined);
  const freshIDs = useMemo(() => {
    const ids = new Set(items.filter((item) => item.type === 'task').map((item) => item.key));
    const previous = seenIDs.current;
    seenIDs.current = ids;
    if (!previous) return new Set<string>();
    return new Set([...ids].filter((id) => !previous.has(id)));
  }, [items]);

  const swipeGroup = useSwipeGroup();
  // Rows read these besides their item, so the list re-renders them when they change.
  const listExtra = useMemo(() => ({ theme, freshIDs, supportsSelectionFeedback }), [theme, freshIDs, supportsSelectionFeedback]);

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

  // The list springs the row to its new place on its own.
  function release(id: string) {
    const timer = holdTimers.current.get(id);
    if (timer) clearTimeout(timer);
    holdTimers.current.delete(id);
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
      holdTimers.current.set(task.id, setTimeout(() => release(task.id), COMPLETION_HOLD_MS));
    }
    // Newer hosts give completion its own haptic; older ones only know selection.
    if (!nativeToggleFeedback && supportsSelectionFeedback) void perform('feedback.selection').catch(() => undefined);
    void perform('task.toggle', { id: task.id }).catch(() => release(task.id));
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

  // The open calendar covers the list, so VoiceOver skips the list.
  const listCovered = nativeCalendar && calendarOpen;
  // Today's title is the shell's; without it, the page names the day itself.
  const pageTitle = searchActive ? undefined
    : route === 'inbox' ? t('tasks.inbox')
    : nativeCalendar ? undefined
    : relativeDayLabel(selectedDate) ?? fullDate(selectedDate);
  // A brief of an empty day says nothing the empty state doesn't.
  const showBrief = briefEnabled && viewingToday && !normalizedQuery && sections.length > 0;
  const canParse = supportsAIParse && !editing;

  return (
    <Screen theme={theme}>
      <View style={styles.flex}>
        <NativeChromeGap title={pageTitle} theme={theme} />

        <View
          style={styles.listPanel}
          accessibilityElementsHidden={listCovered}
          importantForAccessibility={listCovered ? 'no-hide-descendants' : 'auto'}
        >
          <SwipeGroupProvider value={swipeGroup}>
            <AnimatedLegendList<ListItem>
              data={items}
              recycleItems={false}
              extraData={listExtra}
              estimatedItemSize={ROW_HEIGHT_ESTIMATE}
              getItemType={(item) => item.type}
              keyExtractor={(item) => item.key}
              itemLayoutAnimation={listItemLayout}
              style={styles.flex}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              onScrollBeginDrag={swipeGroup.closeAll}
              ListHeaderComponent={showBrief ? <DailyBrief theme={theme} day={todayKey} /> : null}
              // Built only for an empty list, so the scan below costs nothing otherwise.
              ListEmptyComponent={sections.length ? null : <View style={styles.empty}>
                <EmptyPage
                  theme={theme}
                  kind={tasksEmptyKind({
                    route,
                    searching: !!normalizedQuery,
                    dayOffset: route === 'today' ? dayOffset(selectedDate) : 0,
                    // Counted the way the list picks its tasks.
                    hiddenDone: showCompleted ? 0 : tasks.filter((task) => task.status === 'completed' && (route === 'inbox' ? !task.startAt : isOnDay(task, selectedDate))).length,
                  })}
                  query={query.trim()}
                  actions={{ newTask: () => openComposer(), showCompleted: () => setShowCompleted(true) }}
                />
              </View>}
              renderItem={({ item }) => {
                if (item.type === 'header') {
                  const { section } = item;
                  return <View accessibilityRole="header" style={[styles.groupHeader, !item.first && styles.groupHeaderSpaced]}>
                    <Text style={[styles.groupTitle, { color: section.key === 'overdue' ? theme.danger : theme.text }]}>{section.title}</Text>
                    <Text style={[styles.groupCount, { color: theme.secondary }]}>{section.data.length}</Text>
                  </View>;
                }
                const { task, section } = item;
                const target = moveTarget(section);
                const moveLabel = relativeDayLabel(target) ?? shortDate(target);
                return <Animated.View entering={freshIDs.has(task.id) ? listItemEntering : undefined} exiting={listItemExiting}>
                  {/* Keyed by section: a row moved to another section (an overdue
                      task swiped to today) starts closed instead of keeping
                      the fly-off it left with. */}
                  <SwipeableRow
                    key={section}
                    style={[item.first && styles.groupTop, item.last && styles.groupBottom]}
                    onActivate={() => { if (supportsSelectionFeedback) void perform('feedback.selection').catch(() => undefined); }}
                    onLeading={(close) => moveSwiped(task, section, close)}
                    onTrailing={() => { void remove(task); }}
                    renderBehind={(swipe) => <TaskBehindRow
                      theme={theme}
                      first={item.first}
                      last={item.last}
                      moveLabel={moveLabel}
                      translation={swipe.translation}
                      leadingActive={swipe.leadingActive}
                      trailingActive={swipe.trailingActive}
                      onMove={swipe.commitLeading}
                      onDelete={swipe.commitTrailing}
                    />}
                  >
                    <TaskRow
                      theme={theme}
                      task={task}
                      done={task.status === 'completed'}
                      first={item.first}
                      last={item.last}
                      showDate={route !== 'today' || section === 'overdue'}
                      overdue={section === 'overdue'}
                      moveLabel={moveLabel}
                      onOpen={() => openComposer(task)}
                      onToggle={() => toggle(task)}
                      onMove={() => moveSwiped(task, section, () => undefined)}
                      onDelete={() => { void remove(task); }}
                    />
                  </SwipeableRow>
                </Animated.View>;
              }}
              contentContainerStyle={[sections.length ? styles.listContent : styles.emptyContent, { paddingBottom: bottomChrome + safeAreaInsets.bottom + 24 }]}
            />
          </SwipeGroupProvider>
        </View>

        {undo ? <UndoBanner key={undo.id} task={undo} theme={theme} bottomInset={safeAreaInsets.bottom + bottomChrome} onUndo={() => perform('task.restore', { id: undo.id })} onDismiss={() => setUndo(undefined)} /> : null}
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

function TaskRow({ task, theme, done, first, last, showDate = true, overdue = false, moveLabel, onOpen, onToggle, onMove, onDelete }: {
  task: TempoTask; theme: TempoTheme; done: boolean; first: boolean; last: boolean; showDate?: boolean; overdue?: boolean;
  moveLabel: string; onOpen: () => void; onToggle: () => void; onMove: () => void; onDelete: () => void;
}) {
  const date = task.startAt ?? task.deadlineAt;
  // Checking a task off pops the check, the beat before the row sinks.
  const pop = useSharedValue(1);
  const wasDone = useRef(done);
  useEffect(() => {
    if (done && !wasDone.current && !prefersReducedMotion()) {
      pop.value = withSequence(withTiming(.76, { duration: 0 }), uiSpring(1, 'snappy', false));
    }
    wasDone.current = done;
  }, [done, pop]);
  const checkStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.value }] }));
  return (
    <View style={[styles.taskRow, first && styles.groupTop, last && styles.groupBottom, { backgroundColor: theme.surface }]}>
      <AnimatedPressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done }}
        accessibilityLabel={`${done ? t('tasks.markOpen') : t('tasks.markComplete')}, ${task.title}`}
        onPress={onToggle}
        hitSlop={10}
        style={[styles.checkbox, { borderColor: done ? theme.success : theme.tertiary, backgroundColor: done ? theme.success : 'transparent' }, checkStyle]}
      >
        {done ? <NativeSymbol name="checkmark" color="#FFFFFF" size={11} containerSize={16} /> : null}
      </AnimatedPressable>
      <Pressable
        onPress={onOpen}
        // The swipe actions, for VoiceOver's actions rotor.
        accessibilityActions={[
          { name: 'activate' },
          { name: 'move', label: t('tasks.moveTo', { date: moveLabel }) },
          { name: 'delete', label: t('tasks.delete') },
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === 'activate') onOpen();
          if (nativeEvent.actionName === 'move') onMove();
          if (nativeEvent.actionName === 'delete') onDelete();
        }}
        style={({ pressed }) => [styles.taskMain, pressed && { opacity: .58 }]}
      >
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
    </View>
  );
}

function TaskBehindRow({ theme, first, last, moveLabel, leadingActive, trailingActive, translation, onMove, onDelete }: {
  theme: TempoTheme;
  first: boolean;
  last: boolean;
  moveLabel: string;
  leadingActive: boolean;
  trailingActive: boolean;
  translation: SharedValue<number>;
  onMove: () => void;
  onDelete: () => void;
}) {
  // Each action grows in from its edge as the row slides away from it.
  const moveStyle = useAnimatedStyle(() => {
    const x = translation.value;
    return {
      opacity: interpolate(x, [0, 12, 76], [0, .36, 1], 'clamp'),
      transform: [
        { translateX: interpolate(x, [0, 10, 76, 132], [-22, -16, 0, 0], 'clamp') },
        { scale: interpolate(x, [0, 14, 76, 132], [.68, .78, 1, 1.08], 'clamp') },
      ],
    };
  });
  const deleteStyle = useAnimatedStyle(() => {
    const x = translation.value;
    return {
      opacity: interpolate(x, [-76, -12, 0], [1, .36, 0], 'clamp'),
      transform: [
        { translateX: interpolate(x, [-132, -76, -10, 0], [0, 0, 16, 22], 'clamp') },
        { scale: interpolate(x, [-132, -76, -14, 0], [1.08, 1, .78, .68], 'clamp') },
      ],
    };
  });
  return <View style={[styles.behind, first && styles.groupTop, last && styles.groupBottom]}>
    <Animated.View style={[styles.actionBubble, { backgroundColor: leadingActive ? theme.accentFill : theme.surfaceMuted, borderColor: leadingActive ? theme.accentFill : theme.separator }, moveStyle]}>
      <Pressable accessible={false} onPress={onMove} style={({ pressed }) => [styles.actionPressable, pressed && styles.actionPressed]}>
        <NativeSymbol name="calendar" color={leadingActive ? theme.onAccent : theme.accent} size={14} containerSize={18} />
        <Text numberOfLines={1} style={[styles.actionLabel, { color: leadingActive ? theme.onAccent : theme.accent }]}>{moveLabel}</Text>
      </Pressable>
    </Animated.View>
    <Animated.View style={[styles.actionBubble, { backgroundColor: trailingActive ? theme.danger : theme.surfaceMuted, borderColor: trailingActive ? theme.danger : theme.separator }, deleteStyle]}>
      <Pressable accessible={false} onPress={onDelete} style={({ pressed }) => [styles.actionPressable, pressed && styles.actionPressed]}>
        <NativeSymbol name="trash.fill" color={trailingActive ? '#FFFFFF' : theme.danger} size={14} containerSize={18} />
        <Text style={[styles.actionLabel, { color: trailingActive ? '#FFFFFF' : theme.danger }]}>{trailingActive ? t('tasks.releaseToDelete') : t('tasks.delete')}</Text>
      </Pressable>
    </Animated.View>
  </View>;
}

function UndoBanner({ task, theme, bottomInset, onUndo, onDismiss }: { task: TempoTask; theme: TempoTheme; bottomInset: number; onUndo: () => void; onDismiss: () => void }) {
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  const dragY = useSharedValue(0);
  const closing = useRef(false);
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const finish = useCallback((completion?: () => void) => {
    completion?.();
    onDismiss();
  }, [onDismiss]);

  function scheduleDismiss(delay = 3800) {
    if (dismissTimer.current) clearTimeout(dismissTimer.current);
    dismissTimer.current = setTimeout(() => close(), delay);
  }

  function close(completion?: () => void, dragged = false) {
    if (closing.current) return;
    closing.current = true;
    if (dismissTimer.current) clearTimeout(dismissTimer.current);
    dragY.value = uiTiming(dragged ? 92 : 0, dragged ? 150 : 180, reduced);
    progress.value = withTiming(0, { duration: dragged ? 150 : 180 }, (finished) => {
      if (finished) scheduleOnRN(finish, completion);
    });
  }

  // Held in refs so the gesture, built once, always reaches the current closures.
  const closeRef = useRef(close);
  closeRef.current = close;
  const scheduleRef = useRef(scheduleDismiss);
  scheduleRef.current = scheduleDismiss;
  const pause = useCallback(() => { if (dismissTimer.current) clearTimeout(dismissTimer.current); }, []);
  const dismissDragged = useCallback(() => closeRef.current(undefined, true), []);
  const resume = useCallback(() => scheduleRef.current(2600), []);

  const pan = useMemo(() => Gesture.Pan()
    // Downward only: the banner sits in the way of nothing else vertical.
    .activeOffsetY(4)
    .failOffsetX([-20, 20])
    .onStart(() => { scheduleOnRN(pause); })
    .onUpdate((event) => { dragY.value = Math.max(0, event.translationY); })
    .onEnd((event) => {
      if (event.translationY > 34 || event.velocityY > 500) {
        scheduleOnRN(dismissDragged);
        return;
      }
      dragY.value = uiSpring(0, 'standard', reduced, event.velocityY);
      scheduleOnRN(resume);
    }), [dismissDragged, dragY, pause, reduced, resume]);

  useEffect(() => {
    progress.value = uiSpring(1, 'standard', reduced);
    scheduleDismiss();
    return () => {
      if (dismissTimer.current) clearTimeout(dismissTimer.current);
    };
  }, [progress]);

  const bannerStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: interpolate(progress.value, [0, 1], [14, 0]) + dragY.value },
      { scale: interpolate(progress.value, [0, 1], [.97, 1]) },
    ],
  }));

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.undoBanner, {
        bottom: bottomInset + 12,
        backgroundColor: theme.surfaceElevated,
        borderColor: theme.separator,
      }, bannerStyle]}>
        <View style={styles.undoText}>
          <Text style={[styles.undoTitle, { color: theme.text }]}>{t('tasks.deleted')}</Text>
          <Text numberOfLines={1} style={[styles.undoTask, { color: theme.secondary }]}>{task.title}</Text>
        </View>
        <Pressable onPress={() => close(onUndo)} style={({ pressed }) => [styles.undoButton, pressed && { opacity: .52 }]}>
          <Text style={[styles.undoButtonText, { color: theme.accent }]}>{t('tasks.undo')}</Text>
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
}

function relativeDayLabel(date: Date) {
  const offset = dayOffset(date);
  return offset === 0 ? t('tasks.today') : offset === 1 ? t('tasks.tomorrow') : offset === -1 ? t('tasks.yesterday') : undefined;
}
/** Chrome title: one date meaning only, with the month left to the list header. */
function fullDate(date: Date) { return formatDate(date, { month: 'long', day: 'numeric', weekday: 'long' }); }
function shortDate(date: Date) { return formatDate(date, { month: 'numeric', day: 'numeric' }); }

const styles = StyleSheet.create({
  flex: { flex: 1 },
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
