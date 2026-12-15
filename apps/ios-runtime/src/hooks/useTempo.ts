import { useCallback, useEffect, useMemo, useState } from 'react';
import { useColorScheme } from 'react-native';

import { t } from '../i18n';
import { tempoNative } from '../native/TempoNative';
import { makeTheme, type TempoPaletteName } from '../theme';
import type { TempoCommand, TempoSnapshot } from '../types';

export function useTempo(routeOverride: TempoSnapshot['route'] | undefined, palette: TempoPaletteName) {
  const systemScheme = useColorScheme();
  const [snapshot, setSnapshot] = useState<TempoSnapshot>();
  // Commands wait in line: the shell can send two in one turn (a day and a
  // route, say), and each screen takes the first, then the next.
  const [commands, setCommands] = useState<readonly TempoCommand[]>([]);
  const [error, setError] = useState<string>();
  const [activeRoute, setActiveRoute] = useState<TempoSnapshot['route'] | undefined>(routeOverride);

  useEffect(() => {
    let active = true;
    let announced = false;
    const acceptSnapshot = (value: TempoSnapshot) => {
      if (!active) return;
      setSnapshot(value);
      // Ready once, with the first state. Every later state is an update, and
      // the shell answers "ready" by resending the route and the day.
      if (!announced) {
        announced = true;
        tempoNative.notifyReady();
      }
    };
    tempoNative.bootstrap().then(acceptSnapshot).catch((reason) => {
      if (active) setError(messageOf(reason));
    });
    const offState = tempoNative.subscribe(acceptSnapshot);
    const offTick = tempoNative.subscribeTicks((seconds) => {
      if (!active) return;
      setSnapshot((current) => (
        current && current.displayedRemainingSeconds !== seconds
          ? { ...current, displayedRemainingSeconds: seconds }
          : current
      ));
    });
    const offCommand = tempoNative.subscribeCommands((value) => {
      if (!active) return;
      if (value.type === 'navigate' && value.route) {
        setActiveRoute(value.route);
        return;
      }
      // A newer command of the same kind replaces one still waiting, so a
      // page nobody is reading can't pile them up.
      setCommands((queue) => [...queue.filter((queued) => queued.type !== value.type), value]);
    });
    return () => {
      active = false;
      offState();
      offTick();
      offCommand();
    };
  }, []);

  useEffect(() => {
    if (!error) return undefined;
    const timer = setTimeout(() => setError(undefined), 4800);
    return () => clearTimeout(timer);
  }, [error]);

  const perform = useCallback(async <T,>(action: string, payload: Record<string, unknown> = {}) => {
    try {
      setError(undefined);
      return await tempoNative.perform(action, payload) as T;
    } catch (reason) {
      const message = messageOf(reason);
      setError(message);
      throw new Error(message);
    }
  }, []);

  const command = commands[0];
  // App-wide commands skip the line: a screen-only command (the shell sends
  // `calendar` on launch) can sit at the front on a screen that never takes it,
  // and must not block the developer-tools gesture behind it.
  const globalCommand = commands.find((item) => item.type === 'openDeveloperTools');
  // Takes the given command off the line. Two listeners can see the same one
  // (the app and a screen), so it is removed by identity, never blindly.
  const consumeCommand = useCallback((handled: TempoCommand) => {
    setCommands((queue) => queue.includes(handled) ? queue.filter((item) => item !== handled) : queue);
  }, []);
  const route = activeRoute ?? snapshot?.route ?? 'today';
  const appearance = snapshot?.preferences?.appearance;
  const effectiveScheme = appearance === 'system'
    ? systemScheme
    : appearance ?? snapshot?.colorScheme ?? systemScheme;
  const theme = useMemo(
    () => makeTheme(effectiveScheme, palette),
    [effectiveScheme, palette],
  );

  return { snapshot, route, theme, command, globalCommand, consumeCommand, perform, error, clearError: () => setError(undefined) };
}

function messageOf(reason: unknown) {
  if (reason instanceof Error) return reason.message;
  return String(reason ?? t('error.operationFailed'));
}
