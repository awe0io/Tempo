import * as Updates from 'expo-updates';
import { useEffect, useRef, useState } from 'react';
import { Animated, ScrollView, StyleSheet, Text, View } from 'react-native';

import { FeatureHeader, type StatusTone } from '../components/FeatureHeader';
import { Divider, Row, Section } from '../components/Primitives';
import type { ForegroundOTAState } from '../hooks/useForegroundOTA';
import { t } from '../i18n';
import { durations, timeTo } from '../motion';
import { grouped, type TempoTheme } from '../theme';
import type { TempoSnapshot } from '../types';

type Props = { theme: TempoTheme; snapshot: TempoSnapshot; foregroundOTA: ForegroundOTAState };

export function DeveloperToolsContent({ theme, snapshot, foregroundOTA }: Props) {
  const update = Updates.useUpdates();
  const sync = snapshot.sync;
  const state = otaState(update, foregroundOTA);
  const tagline = [
    `v${snapshot.app?.version ?? t('common.notAvailable')}`,
    snapshot.app?.build ? `(${snapshot.app.build})` : undefined,
    Updates.isEmbeddedLaunch ? t('dev.embeddedSource') : t('dev.otaSource'),
  ].filter(Boolean).join(' · ');
  // The bar shows only while an update moves, or where one stopped.
  const showProgress = state.progress > 0 && (state.error || state.progress < 1);

  // No bounce at the top: a pull down there goes to the sheet, which then
  // follows the finger.
  return (
    <ScrollView style={styles.scroll} bounces={false} contentContainerStyle={styles.content}>
      <FeatureHeader
        theme={theme}
        title={t('app.developerTools')}
        tagline={tagline}
        status={state.title}
        tone={state.tone}
      />

      <Section theme={theme} title={t('dev.otaSection')}>
        {showProgress ? <>
          <OTAProgress theme={theme} progress={state.progress} error={state.error} />
          <Divider theme={theme} />
        </> : null}
        <Row theme={theme} title={t('dev.source')} detail={Updates.isEmbeddedLaunch ? t('dev.embeddedSource') : t('dev.otaSource')} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('dev.runtimeVersion')} detail={Updates.runtimeVersion ?? t('common.notAvailable')} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('dev.channel')} detail={Updates.channel ?? 'production'} />
      </Section>
      <Text style={[styles.footer, { color: state.error ? theme.danger : theme.secondary }]}>{state.error ? state.detail : `${state.detail} ${t('dev.checkFooter')}`}</Text>

      <Section theme={theme} title={t('dev.syncSection')}>
        <Row theme={theme} title={t('dev.status')} detail={syncLabel(sync?.phase, sync?.pendingChangeCount ?? 0)} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('dev.pendingUploads')} detail={`${sync?.pendingChangeCount ?? 0}`} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('dev.syncRevision')} detail={`${sync?.revision ?? 0}`} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('dev.autoSync')} detail={sync?.autoSync ? t('common.enabled') : t('common.disabled')} />
      </Section>

      <Section theme={theme} title={t('dev.dataSection')}>
        <Row theme={theme} title={t('dev.localRevision')} detail={`${snapshot.revision ?? 0}`} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('dev.taskCount')} detail={`${snapshot.tasks.length}`} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('dev.rssUnread')} detail={`${snapshot.rss?.unreadCount ?? 0}`} />
        <Divider theme={theme} />
        <Row theme={theme} title={t('dev.focusRecords')} detail={`${snapshot.pomodoro?.focusHistory.length ?? 0}`} />
      </Section>
      <Text style={[styles.footer, { color: theme.secondary }]}>{t('dev.privacyNote')}</Text>
    </ScrollView>
  );
}

function OTAProgress({ theme, progress, error }: { theme: TempoTheme; progress: number; error: boolean }) {
  const percent = snapProgress(progress);
  const target = Math.max(0, Math.min(100, progress * 100));
  const animated = useRef(new Animated.Value(target)).current;
  const [trackWidth, setTrackWidth] = useState(0);

  useEffect(() => {
    timeTo(animated, target, durations.emphasis).start();
  }, [animated, target]);

  // A full-width fill slid in from the left, on the UI thread; the track
  // clips it, so its rounded end stays round at any length.
  const offset = animated.interpolate({ inputRange: [0, 100], outputRange: [-trackWidth, 0], extrapolate: 'clamp' });
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={t('dev.progress')} accessibilityValue={{ min: 0, max: 100, now: percent }} style={styles.progress}>
      <View style={styles.progressHeader}>
        <Text style={[styles.progressLabel, { color: theme.text }]}>{t('dev.progress')}</Text>
        <Text style={[styles.progressPercent, { color: theme.secondary }]}>{percent}%</Text>
      </View>
      <View onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)} style={[styles.progressTrack, { backgroundColor: theme.surfaceMuted }]}>
        <Animated.View style={[styles.progressFill, { opacity: trackWidth ? 1 : 0, backgroundColor: error ? theme.danger : theme.accent, transform: [{ translateX: offset }] }]} />
      </View>
    </View>
  );
}

function snapProgress(progress: number) {
  if (progress >= 1) return 100;
  return Math.max(0, Math.min(95, Math.floor(progress * 20) * 5));
}

function otaState(update: ReturnType<typeof Updates.useUpdates>, foregroundOTA: ForegroundOTAState) {
  if (!Updates.isEnabled) return { progress: 0, title: t('dev.otaUnavailable'), detail: t('dev.otaUnavailableDetail'), error: true, tone: 'danger' as StatusTone };
  if (foregroundOTA.stage === 'error') return { progress: foregroundOTA.progress, title: t('dev.downloadFailed'), detail: foregroundOTA.error ?? t('error.operationFailed'), error: true, tone: 'danger' as StatusTone };
  if (foregroundOTA.stage === 'pending' || update.isUpdatePending) return { progress: .95, title: t('dev.readyToRestart'), detail: t('dev.readyToRestartDetail'), error: false, tone: 'warning' as StatusTone };
  if (foregroundOTA.stage === 'downloading' || update.isDownloading) {
    const progress = foregroundOTA.stage === 'downloading' ? foregroundOTA.progress : .22 + Math.max(0, Math.min(1, update.downloadProgress ?? 0)) * .68;
    return { progress, title: t('dev.downloading'), detail: t('dev.downloadingDetail'), error: false, tone: 'accent' as StatusTone };
  }
  if (foregroundOTA.stage === 'available' || update.isUpdateAvailable) return { progress: .2, title: t('dev.updatePublished'), detail: t('dev.updatePublishedDetail'), error: false, tone: 'accent' as StatusTone };
  if (foregroundOTA.stage === 'checking' || update.isChecking || update.isStartupProcedureRunning) return { progress: Math.max(.08, foregroundOTA.progress), title: t('dev.checkingUpdate'), detail: t('dev.checkingUpdateDetail'), error: false, tone: 'accent' as StatusTone };
  if (foregroundOTA.stage === 'current') return { progress: 1, title: t('dev.updateComplete'), detail: t('dev.updateCompleteDetail'), error: false, tone: 'success' as StatusTone };
  if (update.checkError) return { progress: .08, title: t('dev.checkFailed'), detail: update.checkError.message, error: true, tone: 'danger' as StatusTone };
  if (update.downloadError) return { progress: .18, title: t('dev.downloadFailed'), detail: update.downloadError.message, error: true, tone: 'danger' as StatusTone };
  if (update.isRestarting) return { progress: .98, title: t('dev.restarting'), detail: t('dev.restartingDetail'), error: false, tone: 'accent' as StatusTone };
  return { progress: 0, title: t('dev.readyToCheck'), detail: t('dev.readyToCheckDetail'), error: false, tone: 'neutral' as StatusTone };
}

function syncLabel(phase?: string, pending = 0) {
  if (pending) return t('sync.pending', { count: pending });
  if (phase === 'syncing' || phase === '正在同步') return t('sync.syncing');
  if (phase === 'error' || phase === '同步异常') return t('sync.error');
  if (!phase || phase === '已实时同步') return t('sync.current');
  return phase;
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingTop: 4, paddingBottom: 48 },
  footer: { fontSize: 13, lineHeight: 18, marginHorizontal: grouped.inset + grouped.content, marginTop: -12, marginBottom: 24 },
  progress: { paddingHorizontal: grouped.content, paddingTop: 14, paddingBottom: 16 },
  progressHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  progressLabel: { flex: 1, fontSize: 17, lineHeight: 22 },
  progressPercent: { fontSize: 17, lineHeight: 22, fontVariant: ['tabular-nums'] },
  progressTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  progressFill: { width: '100%', height: 6, borderRadius: 3 },
});
