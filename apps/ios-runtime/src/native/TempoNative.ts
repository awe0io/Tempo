import * as Brownfield from 'expo-brownfield';
import { Platform } from 'react-native';

import { t } from '../i18n';
import { DEFAULT_TIMEOUT_MS, defaultTimeoutFor } from './timeouts';
import type { TempoCommand, TempoSnapshot } from '../types';

type NativeMessage = {
  type?: string;
  requestId?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
  snapshot?: TempoSnapshot;
  command?: TempoCommand;
  displayedRemainingSeconds?: number;
};

type PendingRequest = {
  resolve(value: unknown): void;
  reject(reason: Error): void;
  timeout: ReturnType<typeof setTimeout>;
};

const pendingRequests = new Map<string, PendingRequest>();
const snapshotListeners = new Set<(snapshot: TempoSnapshot) => void>();
const commandListeners = new Set<(command: TempoCommand) => void>();
const tickListeners = new Set<(remainingSeconds: number) => void>();
let nextRequestSequence = 0;

Brownfield.addMessageListener((message: NativeMessage) => {
  if (message.type === 'tempo.response' && message.requestId) {
    const pending = pendingRequests.get(message.requestId);
    if (!pending) return;
    clearTimeout(pending.timeout);
    pendingRequests.delete(message.requestId);
    if (message.ok === false) {
      pending.reject(new Error(message.error || t('error.nativeOperationFailed')));
    } else {
      pending.resolve(message.result);
    }
    return;
  }

  if (message.type === 'tempo.snapshot' && message.snapshot) {
    snapshotListeners.forEach((listener) => listener(message.snapshot!));
    return;
  }

  // The running timer's countdown, sent alone each second instead of a full
  // snapshot (the shell only does this after "snapshot.tick" in tempo.ready).
  if (message.type === 'tempo.tick' && typeof message.displayedRemainingSeconds === 'number') {
    const seconds = message.displayedRemainingSeconds;
    tickListeners.forEach((listener) => listener(seconds));
    return;
  }

  if (message.type === 'tempo.command' && message.command) {
    commandListeners.forEach((listener) => listener(message.command!));
  }
});


function request<T>(message: Record<string, unknown>, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  const requestId = `tempo-${Date.now()}-${nextRequestSequence++}`;
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error(t('error.nativeTimeout')));
    }, timeoutMs);
    pendingRequests.set(requestId, {
      resolve: resolve as (value: unknown) => void,
      reject,
      timeout,
    });
    Brownfield.sendMessage({ ...message, requestId });
  });
}

export const tempoNative = {
  isEmbedded: Platform.OS === 'ios',

  notifyReady() {
    // What this bundle can hand to the shell; an older shell ignores it.
    Brownfield.sendMessage({ type: 'tempo.ready', features: ['today.nativeCalendar', 'snapshot.tick'] });
  },

  setNavigationDepth(depth: number) {
    Brownfield.sendMessage({ type: 'tempo.navigation-depth', depth });
  },

  setNavigationProgress(progress: number) {
    Brownfield.sendMessage({ type: 'tempo.navigation-progress', progress });
  },

  setToolChromeProgress(route: 'focus' | 'rss', progress: number) {
    Brownfield.sendMessage({ type: 'tempo.navigation-progress', scope: 'toolChrome', route, progress });
  },

  bootstrap(): Promise<TempoSnapshot> {
    return request<TempoSnapshot>({ type: 'tempo.bootstrap' });
  },

  perform(action: string, payload: Record<string, unknown> = {}, options: { timeoutMs?: number } = {}) {
    return request<unknown>({ type: 'tempo.perform', action, payload }, options.timeoutMs ?? defaultTimeoutFor(action));
  },

  subscribe(listener: (snapshot: TempoSnapshot) => void) {
    snapshotListeners.add(listener);
    return () => snapshotListeners.delete(listener);
  },

  subscribeTicks(listener: (remainingSeconds: number) => void) {
    tickListeners.add(listener);
    return () => tickListeners.delete(listener);
  },

  subscribeCommands(listener: (command: TempoCommand) => void) {
    commandListeners.add(listener);
    return () => commandListeners.delete(listener);
  },
};
