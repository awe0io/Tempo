import type { NativeSymbolName } from './components/NativeControls';
import type { TranslationKey } from './i18n';

/**
 * Every empty page in one table: which one a list shows, and what it says.
 * Each has a gray system symbol, a title saying what is empty, a line on
 * what to do next and, only when that next step is one tap, an action the
 * screen wires to a button. Search titles name what was searched for.
 */
export type EmptyAction = 'newTask' | 'showCompleted' | 'addFeed' | 'refreshFeeds' | 'showAll';

export type EmptyContent = {
  symbol: NativeSymbolName;
  title: TranslationKey;
  message: TranslationKey;
  action?: EmptyAction;
};

export const emptyStates = {
  search: { symbol: 'magnifyingglass', title: 'empty.searchTitle', message: 'empty.searchMessage' },
  inbox: { symbol: 'tray.fill', title: 'empty.inboxTitle', message: 'empty.inboxMessage', action: 'newTask' },
  inboxDone: { symbol: 'checkmark.circle.fill', title: 'empty.inboxDoneTitle', message: 'empty.doneMessage', action: 'showCompleted' },
  today: { symbol: 'sun.max.fill', title: 'empty.todayTitle', message: 'empty.todayMessage', action: 'newTask' },
  upcoming: { symbol: 'calendar', title: 'empty.dayTitle', message: 'empty.dayMessage', action: 'newTask' },
  past: { symbol: 'calendar', title: 'empty.pastTitle', message: 'empty.pastMessage' },
  // Everything on the day, or in the inbox, is done, and done tasks are hidden.
  done: { symbol: 'checkmark.circle.fill', title: 'empty.doneTitle', message: 'empty.doneMessage', action: 'showCompleted' },
  doneToday: { symbol: 'checkmark.circle.fill', title: 'empty.doneTodayTitle', message: 'empty.doneMessage', action: 'showCompleted' },
  noFeeds: { symbol: 'dot.radiowaves.up.forward', title: 'empty.noFeedsTitle', message: 'empty.noFeedsMessage', action: 'addFeed' },
  noArticles: { symbol: 'newspaper.fill', title: 'empty.noArticlesTitle', message: 'empty.noArticlesMessage', action: 'refreshFeeds' },
  filtered: { symbol: 'line.3.horizontal.decrease.circle.fill', title: 'empty.filteredTitle', message: 'empty.filteredMessage', action: 'showAll' },
} as const satisfies Record<string, EmptyContent>;

export type EmptyKind = keyof typeof emptyStates;

/** What each action's button says. */
export const emptyActions = {
  newTask: { title: 'tasks.newTask', icon: 'plus' },
  showCompleted: { title: 'empty.showCompleted', icon: 'checkmark.circle' },
  addFeed: { title: 'rss.add', icon: 'plus' },
  refreshFeeds: { title: 'empty.refresh', icon: 'arrow.clockwise' },
  showAll: { title: 'empty.showAll' },
} as const satisfies Record<EmptyAction, { title: TranslationKey; icon?: NativeSymbolName }>;

/**
 * A task list with nothing in it. `dayOffset` is the shown day against
 * today (0 today, negative before); `hiddenDone` counts the finished tasks
 * the list would show (the day's, or the inbox's) left out because done
 * tasks are hidden.
 */
export function tasksEmptyKind({ route, searching, dayOffset, hiddenDone }: {
  route: 'inbox' | 'today';
  searching: boolean;
  dayOffset: number;
  hiddenDone: number;
}): EmptyKind {
  if (searching) return 'search';
  if (hiddenDone > 0) return route === 'inbox' ? 'inboxDone' : dayOffset === 0 ? 'doneToday' : 'done';
  if (route === 'inbox') return 'inbox';
  if (dayOffset === 0) return 'today';
  return dayOffset > 0 ? 'upcoming' : 'past';
}

/**
 * The article list with nothing in it. `filtered` counts the articles left
 * by the filters (feed, folder, unread, starred) before any search, so a
 * filter that empties the list is not blamed on the search.
 */
export function rssEmptyKind({ feeds, articles, filtered, searching }: {
  feeds: number;
  articles: number;
  filtered: number;
  searching: boolean;
}): EmptyKind {
  if (articles === 0) return feeds > 0 ? 'noArticles' : 'noFeeds';
  if (filtered === 0) return 'filtered';
  return searching ? 'search' : 'filtered';
}
