import { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, Host, Image, Menu } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';

import { Divider, Row, Section, Sheet } from '../components/Primitives';
import { t } from '../i18n';
import { tempoNative } from '../native/TempoNative';
import { grouped, type TempoTheme } from '../theme';
import type { RSSFolder, RSSSubscription } from '../types';

type Perform = <T>(action: string, payload?: Record<string, unknown>) => Promise<T>;

/**
 * Feeds by folder, each with a menu to move or delete it; folders are added,
 * renamed and deleted here too, and the whole list goes in and out as OPML.
 * Opened from the RSS page's menu.
 */
export function RSSManageSheet({ theme, visible, onClose, subscriptions, folders, perform }: {
  theme: TempoTheme;
  visible: boolean;
  onClose: () => void;
  subscriptions: RSSSubscription[];
  folders: RSSFolder[];
  perform: Perform;
}) {
  // What the last import or export did, or why it failed: shown in place,
  // under the buttons that started it.
  const [note, setNote] = useState<{ text: string; failed: boolean }>();
  const folderIDs = new Set(folders.map((folder) => folder.id));
  // A feed whose folder was deleted on another device counts as loose.
  const loose = subscriptions.filter((feed) => !feed.folderID || !folderIDs.has(feed.folderID));

  function newFolder() {
    Alert.prompt(t('rss.newFolder'), undefined, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.done'), onPress: (title?: string) => { if (title?.trim()) void perform('rss.addFolder', { title: title.trim() }).catch(() => undefined); } },
    ], 'plain-text');
  }

  function renameFolder(folder: RSSFolder) {
    Alert.prompt(t('rss.renameFolder'), undefined, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.done'), onPress: (title?: string) => { if (title?.trim()) void perform('rss.renameFolder', { id: folder.id, title: title.trim() }).catch(() => undefined); } },
    ], 'plain-text', folder.title);
  }

  async function importOPML() {
    setNote(undefined);
    try {
      // The picker stays open as long as the user browses.
      const result = await tempoNative.perform('rss.importOPML', {}, { timeoutMs: 15 * 60_000 }) as { cancelled?: boolean; added?: number; skipped?: number };
      if (result.cancelled) return;
      setNote({ text: t('rss.imported', { added: result.added ?? 0, skipped: result.skipped ?? 0 }), failed: false });
    } catch (reason) {
      setNote({ text: reason instanceof Error ? reason.message : String(reason), failed: true });
    }
  }

  async function exportOPML() {
    setNote(undefined);
    try {
      await tempoNative.perform('rss.exportOPML');
    } catch (reason) {
      setNote({ text: reason instanceof Error ? reason.message : String(reason), failed: true });
    }
  }

  const feedRows = (feeds: RSSSubscription[]) => feeds.map((feed, index) => <View key={feed.id}>
    {index > 0 ? <Divider theme={theme} /> : null}
    <Row
      theme={theme}
      title={feed.title}
      detail={feed.lastError ?? hostOf(feed.feedURL)}
      right={<FeedMenu theme={theme} feed={feed} folders={folders} perform={perform} />}
    />
  </View>);

  return <Sheet visible={visible} onClose={onClose} theme={theme} snapPoints={['72%', '94%']}>
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.body}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{t('rss.manage')}</Text>
        <Host matchContents>
          <Button systemImage="folder.badge.plus" label={t('rss.newFolder')} onPress={newFolder} />
        </Host>
      </View>

      {folders.map((folder) => {
        const feeds = subscriptions.filter((feed) => feed.folderID === folder.id);
        return <View key={folder.id}>
          <View style={styles.folderHeader}>
            <Text numberOfLines={1} style={[styles.folderTitle, { color: theme.secondary }]}>{folder.title}</Text>
            <Host matchContents>
              <Menu label={<Image systemName="ellipsis.circle" size={18} color={theme.secondary} />} modifiers={[accessibilityLabel(t('rss.folderActions', { name: folder.title }))]}>
                <Button systemImage="pencil" label={t('rss.renameFolder')} onPress={() => renameFolder(folder)} />
                <Button systemImage="trash" role="destructive" label={t('rss.deleteFolder')} onPress={() => { void perform('rss.deleteFolder', { id: folder.id }).catch(() => undefined); }} />
              </Menu>
            </Host>
          </View>
          <Section theme={theme}>
            {feeds.length ? feedRows(feeds) : <Row theme={theme} title={t('rss.emptyFolder')} />}
          </Section>
        </View>;
      })}

      {loose.length ? <Section theme={theme} title={folders.length ? t('rss.noFolder') : undefined}>{feedRows(loose)}</Section> : null}

      <Section theme={theme} title="OPML">
        <Row theme={theme} title={t('rss.importOPML')} onPress={() => void importOPML()} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('rss.exportOPML')} onPress={subscriptions.length ? () => void exportOPML() : undefined} detail={subscriptions.length ? undefined : t('rss.nothingToExport')} />
      </Section>
      <Text style={[styles.footer, { color: note?.failed ? theme.danger : theme.secondary }]}>{note?.text ?? t('rss.opmlFooter')}</Text>
    </ScrollView>
  </Sheet>;
}

function FeedMenu({ theme, feed, folders, perform }: { theme: TempoTheme; feed: RSSSubscription; folders: RSSFolder[]; perform: Perform }) {
  const move = (folderID: string | null) => { void perform('rss.moveFeed', { id: feed.id, folderID }).catch(() => undefined); };
  return <Host matchContents>
    <Menu label={<Image systemName="ellipsis.circle" size={20} color={theme.secondary} />} modifiers={[accessibilityLabel(t('rss.feedActions', { name: feed.title }))]}>
      {folders.length ? <Menu label={t('rss.moveTo')} systemImage="folder">
        <Button systemImage={feed.folderID ? undefined : 'checkmark'} label={t('rss.noFolder')} onPress={() => move(null)} />
        {folders.map((folder) => <Button key={folder.id} systemImage={feed.folderID === folder.id ? 'checkmark' : undefined} label={folder.title} onPress={() => move(folder.id)} />)}
      </Menu> : null}
      <Button systemImage="trash" role="destructive" label={t('rss.deleteFeed')} onPress={() => { void perform('rss.deleteFeed', { id: feed.id }).catch(() => undefined); }} />
    </Menu>
  </Host>;
}

function hostOf(address: string) {
  const match = /^[a-z]+:\/\/([^/?#]+)/i.exec(address);
  return match?.[1] ?? address;
}

const styles = StyleSheet.create({
  body: { paddingTop: 8, paddingBottom: 40 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 24, marginBottom: 16, gap: 12 },
  title: { flex: 1, fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -.4 },
  folderHeader: { flexDirection: 'row', alignItems: 'center', marginHorizontal: grouped.inset + grouped.content, marginBottom: 4, gap: 8 },
  folderTitle: { flex: 1, fontSize: 13, lineHeight: 18 },
  footer: { fontSize: 13, lineHeight: 18, marginTop: -12, marginHorizontal: grouped.inset + grouped.content },
});
