import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, TextInput, View, type ViewToken } from 'react-native';
import { WebView } from 'react-native-webview';

import { NativeSymbol, type NativeSymbolName } from '../components/NativeControls';
import { EmptyPage, NativeChromeGap, Pill, PrimaryButton, Screen, Sheet } from '../components/Primitives';
import { relativeTime, t } from '../i18n';
import { rssEmptyKind } from '../emptyStates';
import { RSSManageSheet } from './RSSManage';
import { tempoNative } from '../native/TempoNative';
import { grouped, radius, type TempoTheme } from '../theme';
import type { RSSArticle, RSSFolder, RSSSubscription, TempoCommand } from '../types';

type Perform = <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;
type StatusFilter = 'all' | 'unread' | 'starred';
type Scope = { kind: 'feed' | 'folder'; id: string };

// The host summarizes at most this many articles per request, one at a time.
const LIST_SUMMARY_BATCH = 8;

export function RSSScreen({ theme, articles, subscriptions, folders, phase, listSummaries, aiConfigured, canManage, command, consumeCommand, perform }: {
  theme: TempoTheme; articles: RSSArticle[]; subscriptions: RSSSubscription[]; folders: RSSFolder[]; phase: string;
  /** Write a one-line AI summary for unread articles as they come into view. */
  listSummaries: boolean;
  /** Whether the reader offers AI summary and translation. */
  aiConfigured: boolean;
  /** Whether the shell can move and delete feeds and folders, and do OPML. */
  canManage: boolean;
  command?: TempoCommand; consumeCommand: (command: TempoCommand) => void; perform: Perform;
}) {
  const [query, setQuery] = useState('');
  const [searchActive, setSearchActive] = useState(false);
  const [status, setStatus] = useState<StatusFilter>('all');
  const [scope, setScope] = useState<Scope>();
  const [article, setArticle] = useState<RSSArticle>();
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState(false);
  const [url, setURL] = useState('');
  const [visibleIDs, setVisibleIDs] = useState<string[]>([]);
  const [summarizing, setSummarizing] = useState(false);
  // Asked once per screen visit: a failure is not retried on every scroll.
  const requestedSummaries = useRef(new Set<string>());
  // FlatList requires both to keep their identity for the list's lifetime.
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken<RSSArticle>[] }) => {
    setVisibleIDs(viewableItems.flatMap((token) => token.item ? [token.item.id] : []));
  }).current;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 60, minimumViewTime: 500 }).current;

  const scopedFeedIDs = useMemo(() => {
    if (!scope) return undefined;
    if (scope.kind === 'feed') return new Set([scope.id]);
    return new Set(subscriptions.filter((feed) => feed.folderID === scope.id).map((feed) => feed.id));
  }, [scope, subscriptions]);

  useEffect(() => {
    if (command?.type === 'search') {
      setQuery(command.query ?? '');
      setSearchActive(command.active ?? false);
    }
    if (command?.type === 'addFeed') setAdding(true);
    if (command?.type === 'manageFeeds' && canManage) setManaging(true);
    if (command?.type === 'refreshFeeds') void perform('rss.refresh');
    if (command?.type === 'markAllRead') {
      if (!scopedFeedIDs) void perform('rss.markAllRead');
      else for (const feedID of scopedFeedIDs) void perform('rss.markAllRead', { feedID });
    }
    if (command) consumeCommand(command);
  }, [command, consumeCommand]);

  const normalizedQuery = query.trim().toLowerCase();
  // The filters first, then the search, so an empty page can tell which emptied it.
  const filteredArticles = useMemo(() => articles
    .filter((item) => !scopedFeedIDs || scopedFeedIDs.has(item.feedID))
    .filter((item) => status === 'all' || (status === 'unread' ? !item.isRead : item.isStarred)), [articles, scopedFeedIDs, status]);
  const shown = useMemo(() => filteredArticles
    .filter((item) => !normalizedQuery || `${item.title} ${item.feedTitle} ${item.summary}`.toLowerCase().includes(normalizedQuery))
    .sort((a, b) => (b.publishedAt ?? b.fetchedAt).localeCompare(a.publishedAt ?? a.fetchedAt)), [filteredArticles, normalizedQuery]);
  const unreadCount = articles.filter((item) => !item.isRead).length;
  // The reader shows live flags from the snapshot, not the copy taken on open.
  const live = article ? articles.find((item) => item.id === article.id) : undefined;
  const readerArticle = article ? { ...article, isRead: live?.isRead ?? article.isRead, isStarred: live?.isStarred ?? article.isStarred } : undefined;

  // Only what the reader has stopped on gets summarized, so scrolling past a
  // long backlog does not spend a request on every article in it.
  useEffect(() => {
    if (!listSummaries || summarizing) return;
    const byID = new Map(articles.map((item) => [item.id, item]));
    const ids = visibleIDs.filter((id) => {
      const item = byID.get(id);
      // A title-only entry has nothing to summarize, and the sync server
      // rejects it, which would end the host's batch before the rest.
      return item && !item.isRead && !item.aiSummary && !!stripHTML(item.summary) && !requestedSummaries.current.has(id);
    }).slice(0, LIST_SUMMARY_BATCH);
    if (!ids.length) return;
    for (const id of ids) requestedSummaries.current.add(id);
    setSummarizing(true);
    // Each summary arrives with a snapshot; failures just leave the feed's own text.
    // The host writes them one after another, so a full batch can take a while.
    tempoNative.perform('rss.listSummaries', { ids }, { timeoutMs: 240_000 }).catch(() => undefined).finally(() => setSummarizing(false));
  }, [listSummaries, summarizing, visibleIDs, articles]);

  function selectScope(next: Scope) {
    setScope((current) => current?.kind === next.kind && current.id === next.id ? undefined : next);
  }

  return <Screen theme={theme}>
    <NativeChromeGap title={searchActive ? undefined : 'RSS'} theme={theme} />
    <FlatList
      style={styles.articleList}
      data={shown}
      keyExtractor={(item) => item.id}
      extraData={summarizing}
      onViewableItemsChanged={onViewableItemsChanged}
      viewabilityConfig={viewabilityConfig}
      refreshControl={<RefreshControl refreshing={phase === 'refreshing'} onRefresh={() => perform('rss.refresh')} tintColor={theme.accent} />}
      contentContainerStyle={shown.length ? styles.articles : styles.empty}
      // With no feeds there is nothing to count or filter yet.
      ListHeaderComponent={subscriptions.length || articles.length ? <View style={styles.headerControls}>
        <Pressable
          accessibilityRole={canManage ? 'button' : undefined}
          accessibilityHint={canManage ? t('rss.manage') : undefined}
          disabled={!canManage}
          onPress={() => setManaging(true)}
          style={({ pressed }) => [styles.statusRow, pressed && { opacity: .5 }]}
        >
          <Text numberOfLines={1} style={[styles.statusText, { color: theme.secondary }]}>{t('rss.sources', { count: subscriptions.length })}{folders.length ? ` · ${t('rss.folders', { count: folders.length })}` : ''}{unreadCount ? ` · ${t('rss.unread', { count: unreadCount })}` : ''}</Text>
          {phase === 'refreshing' ? <ActivityIndicator size="small" color={theme.accent} /> : canManage ? <NativeSymbol name="chevron.right" color={theme.tertiary} size={11} containerSize={16} /> : null}
        </Pressable>
        {/* The chips scroll from edge to edge of the screen, not of the list. */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroller} contentContainerStyle={styles.filters}>
          <FilterChip theme={theme} label={t('common.all')} selected={status === 'all' && !scope} onPress={() => { setStatus('all'); setScope(undefined); }} />
          <FilterChip theme={theme} label={t('rss.filterUnread')} selected={status === 'unread'} onPress={() => setStatus((current) => current === 'unread' ? 'all' : 'unread')} />
          <FilterChip theme={theme} label={t('rss.filterStarred')} selected={status === 'starred'} onPress={() => setStatus((current) => current === 'starred' ? 'all' : 'starred')} />
          {folders.length || subscriptions.length ? <View style={[styles.filterDivider, { backgroundColor: theme.separator }]} /> : null}
          {folders.map((folder) => <FilterChip key={`folder-${folder.id}`} theme={theme} icon="folder" label={folder.title} selected={scope?.kind === 'folder' && scope.id === folder.id} onPress={() => selectScope({ kind: 'folder', id: folder.id })} />)}
          {subscriptions.map((feed) => <FilterChip key={`feed-${feed.id}`} theme={theme} label={feed.title} selected={scope?.kind === 'feed' && scope.id === feed.id} onPress={() => selectScope({ kind: 'feed', id: feed.id })} />)}
        </ScrollView>
      </View> : null}
      ListEmptyComponent={<View style={styles.emptyState}>
        <EmptyPage
          theme={theme}
          kind={rssEmptyKind({ feeds: subscriptions.length, articles: articles.length, filtered: filteredArticles.length, searching: !!normalizedQuery })}
          query={query.trim()}
          actions={{
            addFeed: () => setAdding(true),
            refreshFeeds: () => perform('rss.refresh'),
            // Clears the filters and keeps the search.
            showAll: () => { setStatus('all'); setScope(undefined); },
          }}
        />
      </View>}
      renderItem={({ item, index }) => <ArticleRow theme={theme} article={item} summarizing={summarizing && !item.aiSummary && requestedSummaries.current.has(item.id)} first={index === 0} last={index === shown.length - 1} onPress={async () => { const full = await perform<RSSArticle>('rss.article', { id: item.id }); setArticle(full); }} />}
    />
    <Sheet visible={!!article} onClose={() => setArticle(undefined)} theme={theme} snapPoints={['92%']}>{readerArticle ? <Reader theme={theme} article={readerArticle} aiConfigured={aiConfigured} perform={perform} onClose={() => setArticle(undefined)} /> : null}</Sheet>
    {canManage ? <RSSManageSheet theme={theme} visible={managing} onClose={() => setManaging(false)} subscriptions={subscriptions} folders={folders} perform={perform} /> : null}
    <Sheet visible={adding} onClose={() => setAdding(false)} theme={theme} snapPoints={['48%', '82%']}><View style={styles.addBody}><Text style={[styles.sheetTitle, { color: theme.text }]}>{t('rss.addTitle')}</Text><TextInput autoCapitalize="none" keyboardType="url" value={url} onChangeText={setURL} placeholder="https://example.com/feed.xml" placeholderTextColor={theme.tertiary} style={[styles.urlInput, { color: theme.text, backgroundColor: theme.surfaceMuted }]} /><PrimaryButton theme={theme} label={t('rss.add')} disabled={!url.trim()} onPress={async () => { await perform('rss.add', { url: url.trim() }); setURL(''); setAdding(false); }} /></View></Sheet>
  </Screen>;
}

function FilterChip({ theme, label, selected, icon, onPress }: { theme: TempoTheme; label: string; selected: boolean; icon?: NativeSymbolName; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={({ pressed }) => [styles.filter, { backgroundColor: selected ? theme.accentSoft : theme.surface }, pressed && styles.filterPressed]}>
    {icon ? <NativeSymbol name={icon} color={selected ? theme.accent : theme.secondary} size={12} containerSize={16} /> : null}
    <Text numberOfLines={1} style={[styles.filterText, { color: selected ? theme.accent : theme.secondary }]}>{label}</Text>
  </Pressable>;
}

function ArticleRow({ theme, article, summarizing, first, last, onPress }: { theme: TempoTheme; article: RSSArticle; summarizing: boolean; first: boolean; last: boolean; onPress: () => void }) {
  const aiSummary = article.aiSummary?.trim();
  return <Pressable onPress={onPress} style={({ pressed }) => [styles.article, first && styles.articleFirst, last && styles.articleLast, { backgroundColor: pressed ? theme.surfaceMuted : theme.surface }]}>
    <View style={styles.articleMeta}>
      <View style={styles.feedLine}>
        {!article.isRead ? <View style={[styles.unreadDot, { backgroundColor: theme.accent }]} /> : null}
        <Text style={[styles.feed, { color: theme.secondary }]}>{article.feedTitle}</Text>
      </View>
      <View style={styles.dateLine}>
        {article.isStarred ? <NativeSymbol name="star.fill" color={theme.warning} size={10} containerSize={14} /> : null}
        <Text style={[styles.date, { color: theme.tertiary }]}>{relativeTime(article.publishedAt ?? article.fetchedAt)}</Text>
      </View>
    </View>
    <Text numberOfLines={2} style={[styles.articleTitle, { color: theme.text, fontWeight: article.isRead ? '500' : '600' }]}>{article.title}</Text>
    {aiSummary
      ? <View accessible accessibilityLabel={`${t('rss.aiSummaryLabel')}: ${aiSummary}`} style={styles.aiSummaryLine}>
        <View style={styles.aiSummaryMark}><NativeSymbol name="sparkles" color={theme.accent} size={11} containerSize={14} /></View>
        <Text numberOfLines={2} style={[styles.summary, styles.aiSummaryText, { color: theme.secondary }]}>{aiSummary}</Text>
      </View>
      : <View style={styles.aiSummaryLine}>
        {summarizing ? <View style={styles.aiSummaryMark}><NativeSymbol name="sparkles" color={theme.tertiary} size={11} containerSize={14} /></View> : null}
        <Text numberOfLines={2} style={[styles.summary, styles.aiSummaryText, { color: theme.secondary, opacity: summarizing ? .55 : 1 }]}>{stripHTML(article.summary)}</Text>
      </View>}
    {!last ? <View style={[styles.articleDivider, { backgroundColor: theme.separator }]} /> : null}
  </Pressable>;
}

function ReaderIcon({ theme, symbol, label, active = false, onPress }: { theme: TempoTheme; symbol: NativeSymbolName; label: string; active?: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active }} onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.readerIcon, pressed && { opacity: .5 }]}>
    <NativeSymbol name={symbol} color={active ? theme.accent : theme.secondary} size={17} containerSize={24} />
  </Pressable>;
}

function Reader({ theme, article, aiConfigured, perform, onClose }: { theme: TempoTheme; article: RSSArticle; aiConfigured: boolean; perform: Perform; onClose: () => void }) {
  const web = useRef<WebView>(null); const [loading, setLoading] = useState(false); const [summary, setSummary] = useState('');
  // The page is any site a feed links to. Only the extraction we injected for
  // the latest tap may start a (paid) translation, and only once.
  const translationNonce = useRef<string | undefined>(undefined);
  async function translate() { const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`; translationNonce.current = nonce; setLoading(true); web.current?.injectJavaScript(extractScript(nonce)); }
  async function message(event: { nativeEvent: { data: string } }) {
    let data: { type?: string; nonce?: string; segments?: unknown };
    try { data = JSON.parse(event.nativeEvent.data); } catch { return; }
    if (data.type !== 'tempoTranslate' || !translationNonce.current || data.nonce !== translationNonce.current) return;
    translationNonce.current = undefined;
    const segments = Array.isArray(data.segments) ? data.segments.filter((value): value is string => typeof value === 'string').slice(0, 120) : [];
    try { if (!segments.length) return; const translated = await perform<string[]>('rss.translate', { segments }); web.current?.injectJavaScript(`window.__tempoApply(${JSON.stringify(translated)});true;`); } finally { setLoading(false); }
  }
  async function summarize() { setLoading(true); try { setSummary(await perform<string>('rss.summarize', { id: article.id })); } finally { setLoading(false); } }
  const appearanceScript = readerAppearanceScript(theme);
  // The sheet closes by pulling it down, like a system sheet, so the header
  // carries only the article's own actions. VoiceOver closes it with the
  // escape gesture.
  return <View style={styles.reader} accessibilityViewIsModal onAccessibilityEscape={onClose}>
    <View style={styles.readerHeader}>
      <View style={styles.flex} />
      <ReaderIcon theme={theme} symbol={article.isStarred ? 'star.fill' : 'star'} label={article.isStarred ? t('rss.unstar') : t('rss.star')} active={article.isStarred} onPress={() => void perform('rss.toggleStar', { id: article.id }).catch(() => undefined)} />
      <ReaderIcon theme={theme} symbol={article.isRead ? 'envelope.badge' : 'envelope.open'} label={article.isRead ? t('rss.markUnread') : t('rss.markRead')} onPress={() => void perform('rss.toggleRead', { id: article.id }).catch(() => undefined)} />
      {article.link ? <ReaderIcon theme={theme} symbol="safari" label={t('rss.openInSafari')} onPress={() => void perform('url.open', { url: article.link }).catch(() => undefined)} /> : null}
      {article.link ? <ReaderIcon theme={theme} symbol="square.and.arrow.up" label={t('rss.share')} onPress={() => void Share.share({ url: article.link, message: article.title }).catch(() => undefined)} /> : null}
    </View>
    {aiConfigured ? <View style={styles.readerActions}>
      <Pill theme={theme} label={`✦ ${t('rss.aiSummary')}`} onPress={() => void summarize()} />
      <Pill theme={theme} label={`✦ ${t('rss.translate')}`} onPress={() => void translate()} />
      {loading ? <ActivityIndicator color={theme.accent} /> : null}
    </View> : null}
    {summary ? <View style={[styles.summaryBox, { backgroundColor: theme.surface }]}><Text style={[styles.summaryText, { color: theme.text }]}>{summary}</Text></View> : null}
    <WebView key={theme.dark ? 'dark' : 'light'} ref={web} source={article.link ? { uri: article.link } : { html: article.content ?? article.summary }} onMessage={message} injectedJavaScriptBeforeContentLoaded={appearanceScript} injectedJavaScript={appearanceScript} sharedCookiesEnabled allowsBackForwardNavigationGestures style={{ backgroundColor: theme.background }} />
  </View>;
}
function readerAppearanceScript(theme: TempoTheme) {
  const mode = theme.dark ? 'dark' : 'light';
  return `(function(){var s=document.getElementById('tempo-reader-style')||document.createElement('style');s.id='tempo-reader-style';s.textContent=${JSON.stringify(`:root{color-scheme:${mode}}html,body{background:${theme.background}!important;color:${theme.text}!important}header,nav,footer,aside,.sidebar,.newsletter,.cookie,.social-share{display:none!important}body{max-width:760px;margin:auto;padding:20px;font:18px/1.75 -apple-system,BlinkMacSystemFont,sans-serif}main,article,.post,.entry-content,.article-content{background:transparent!important;color:${theme.text}!important}p,li,blockquote,h1,h2,h3,h4,h5,h6{color:inherit!important}a{color:${theme.accent}!important}img{max-width:100%;height:auto}`)};document.head.appendChild(s);document.documentElement.style.background=${JSON.stringify(theme.background)};document.body.style.background=${JSON.stringify(theme.background)};window.__tempoApply=function(v){var n=[].slice.call(document.querySelectorAll('article p,article li,main p,main li'));n.forEach(function(x,i){if(v[i])x.textContent=v[i]})}})();true;`;
}
function extractScript(nonce: string) {
  return `(function(){var n=[].slice.call(document.querySelectorAll('article p,article li,main p,main li')).filter(function(x){return x.innerText.trim().length>2});window.ReactNativeWebView.postMessage(JSON.stringify({type:'tempoTranslate',nonce:${JSON.stringify(nonce)},segments:n.map(function(x){return x.innerText.trim()}).slice(0,120)}))})();true;`;
}
function stripHTML(value: string) { return value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
const styles = StyleSheet.create({
  flex: { flex: 1 },
  headerControls: { paddingTop: 14 },
  statusRow: { minHeight: 28, paddingHorizontal: 4, flexDirection: 'row', alignItems: 'center' },
  statusText: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18 },
  filterScroller: { marginHorizontal: -grouped.inset },
  filters: { paddingTop: 8, paddingBottom: 16, paddingHorizontal: grouped.inset, gap: 8, alignItems: 'center' },
  filter: { height: 32, borderRadius: radius.pill, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, maxWidth: 180 },
  filterText: { fontSize: 14, lineHeight: 18, fontWeight: '600', flexShrink: 1 },
  filterPressed: { opacity: .7, transform: [{ scale: .94 }] },
  filterDivider: { width: StyleSheet.hairlineWidth, height: 18, marginHorizontal: 2 },
  // Full width, so the filter chips can scroll to the screen's edges; the
  // cards keep the grouped inset through the content padding.
  articleList: { flex: 1 },
  articles: { paddingHorizontal: grouped.inset, paddingBottom: 106 },
  article: { paddingHorizontal: grouped.content, paddingVertical: 15 },
  articleFirst: { borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card },
  articleLast: { borderBottomLeftRadius: radius.card, borderBottomRightRadius: radius.card },
  articleDivider: { position: 'absolute', height: grouped.separator, left: grouped.content, right: grouped.content, bottom: 0 },
  articleMeta: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 5 },
  feedLine: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  dateLine: { flexDirection: 'row', alignItems: 'center', marginLeft: 12, gap: 2 },
  unreadDot: { width: 6, height: 6, borderRadius: 3, marginRight: 7 },
  feed: { fontSize: 13, lineHeight: 18, fontWeight: '500', flexShrink: 1 },
  date: { fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'] },
  articleTitle: { fontSize: 17, lineHeight: 22, letterSpacing: -.2 },
  summary: { fontSize: 15, lineHeight: 20, marginTop: 4 },
  aiSummaryLine: { flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 },
  aiSummaryMark: { marginTop: 3, marginRight: 4 },
  aiSummaryText: { flex: 1, marginTop: 0 },
  // The same bottom room as the task lists, so empty pages line up.
  empty: { flexGrow: 1, paddingHorizontal: grouped.inset, paddingBottom: 106 },
  emptyState: { flex: 1, minHeight: 360 },
  addBody: { flex: 1, paddingTop: 12 },
  sheetTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -.4, paddingHorizontal: 24, marginBottom: 20 },
  urlInput: { marginHorizontal: grouped.inset, borderRadius: radius.card, height: 56, paddingHorizontal: 18, marginBottom: 18, fontSize: 17 },
  reader: { flex: 1, paddingTop: 8 },
  readerHeader: { height: 48, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center' },
  readerIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  readerActions: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, marginBottom: 12 },
  summaryBox: { marginHorizontal: grouped.inset, borderRadius: radius.card, padding: 18, marginBottom: 12 },
  summaryText: { fontSize: 15, lineHeight: 22 },
});
