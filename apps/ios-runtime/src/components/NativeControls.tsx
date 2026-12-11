import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Platform } from 'react-native';
import { Button, ContentUnavailableView, HStack, Host, Image, Label, Picker, Text, VStack } from '@expo/ui/swift-ui';
import {
  Animation, accessibilityLabel, animation, buttonBorderShape, buttonStyle, controlSize, font, frame, labelsHidden, pickerStyle, tag, tint,
} from '@expo/ui/swift-ui/modifiers';

import { t } from '../i18n';
import { useReducedMotion } from '../motion';

type TimerDirection = 'countdown' | 'countUp';
type TimerStatus = 'idle' | 'running' | 'paused';

// The glass button styles exist from iOS 26; before it the bordered styles
// keep a visible shape (the system's fallback would be a bare text button).
export const liquidGlass = Platform.OS === 'ios' && Number.parseInt(String(Platform.Version), 10) >= 26;
export type NativeSymbolName = NonNullable<ComponentProps<typeof Image>['systemName']>;

export function NativeSymbol({ name, color, size = 25, containerSize = 40 }: {
  name: NativeSymbolName;
  color: string;
  size?: number;
  containerSize?: number;
}) {
  return (
    <Host style={{ width: containerSize, height: containerSize }} useViewportSizeMeasurement>
      <Image systemName={name} size={size} color={color} />
    </Host>
  );
}

/**
 * The system's pop-up button: the current value with up-and-down chevrons,
 * opening a menu of the choices with a checkmark on the chosen one.
 */
export function NativeMenuPicker<T extends string | number>({ value, options, label, title, color, onChange }: {
  value: T;
  options: readonly T[];
  label: (option: T) => string;
  /** What is being chosen, for VoiceOver. */
  title: string;
  color: string;
  onChange: (value: T) => unknown;
}) {
  const [selection, setSelection] = useState(value);
  const pending = useRef<T | undefined>(undefined);

  useEffect(() => {
    if (pending.current !== undefined) {
      if (pending.current === value) pending.current = undefined;
      else return;
    }
    setSelection(value);
  }, [value]);

  return (
    <Host matchContents>
      <Picker<T>
        label={title}
        selection={selection}
        onSelectionChange={(next) => {
          if (!options.includes(next)) return;
          pending.current = next;
          setSelection(next);
          const result = onChange(next);
          if (result && typeof (result as Promise<unknown>).catch === 'function') {
            void (result as Promise<unknown>).catch(() => {
              pending.current = undefined;
              setSelection(value);
            });
          }
        }}
        modifiers={[pickerStyle('menu'), labelsHidden(), tint(color)]}
      >
        {options.map((option) => <Text key={String(option)} modifiers={[tag(option)]}>{label(option)}</Text>)}
      </Picker>
    </Host>
  );
}

export function NativeTimerDirectionControl({ value, onChange }: {
  value: TimerDirection;
  onChange: (value: TimerDirection) => void | Promise<unknown>;
}) {
  const [selection, setSelection] = useState(value);
  const pending = useRef<TimerDirection | undefined>(undefined);

  useEffect(() => {
    if (pending.current) {
      if (pending.current === value) pending.current = undefined;
      else return;
    }
    setSelection(value);
  }, [value]);

  return (
    <Host style={{ width: 196, height: 48 }} useViewportSizeMeasurement>
      <Picker
        selection={selection}
        onSelectionChange={(selection) => {
          if (selection !== 'countdown' && selection !== 'countUp') return;
          pending.current = selection;
          setSelection(selection);
          const result = onChange(selection);
          if (result && typeof (result as Promise<unknown>).catch === 'function') {
            void (result as Promise<unknown>).catch(() => {
              pending.current = undefined;
              setSelection(value);
            });
          }
        }}
        modifiers={[pickerStyle('segmented'), frame({ maxWidth: 1000 })]}
      >
        <Text modifiers={[tag('countdown')]}>{t('focus.pomodoroTimer')}</Text>
        <Text modifiers={[tag('countUp')]}>{t('focus.stopwatch')}</Text>
      </Picker>
    </Host>
  );
}

/**
 * The timer's start, pause and stop buttons, drawn by the system: Liquid Glass
 * on iOS 26, bordered buttons before it. Both sit in one SwiftUI stack, so the
 * stop button slides in and the main button narrows in one animation.
 */
export function NativeTimerControls({ status, startLabel, accent, neutral, width, onToggle, onStop }: {
  status: TimerStatus;
  /** What "start" begins: a focus session or a break. */
  startLabel: string;
  accent: string;
  neutral: string;
  width: number;
  onToggle: () => void;
  onStop: () => void;
}) {
  const idle = status === 'idle';
  const running = status === 'running';
  // Under Reduce Motion the buttons ease into place without the spring.
  const reduceMotion = useReducedMotion();
  return (
    <Host style={{ width, height: 72 }}>
      <HStack
        spacing={14}
        modifiers={[frame({ maxWidth: 1000, maxHeight: 1000 }), animation(reduceMotion ? Animation.easeInOut({ duration: .2 }) : Animation.snappy(), idle ? 0 : running ? 1 : 2)]}
      >
        {idle ? null : (
          <Button
            onPress={onStop}
            modifiers={[
              buttonStyle(liquidGlass ? 'glass' : 'bordered'),
              buttonBorderShape('circle'),
              controlSize('extraLarge'),
              tint(neutral),
              accessibilityLabel(t('focus.stopTimer')),
            ]}
          >
            <Image systemName="stop.fill" size={18} modifiers={[frame({ width: 24, height: 24 })]} />
          </Button>
        )}
        <Button
          onPress={onToggle}
          modifiers={[
            buttonStyle(liquidGlass ? 'glassProminent' : 'borderedProminent'),
            buttonBorderShape('capsule'),
            controlSize('extraLarge'),
            tint(accent),
          ]}
        >
          <Label
            title={idle ? startLabel : running ? t('focus.pause') : t('focus.resume')}
            systemImage={running ? 'pause.fill' : 'play.fill'}
            modifiers={[font({ size: 17, weight: 'semibold' }), frame({ width: idle ? 216 : 164, height: 24 })]}
          />
        </Button>
      </HStack>
    </Host>
  );
}

/**
 * An empty page drawn by the system: SwiftUI's ContentUnavailableView, the
 * same view Notes and Reminders show for an empty list (a large gray symbol,
 * a bold title, a secondary line), with at most one system button under it
 * for the next step. The host takes the content's own height, so the button
 * sits right under the text.
 */
export function NativeEmptyPage({ symbol, title, message, action, accent }: {
  symbol?: NativeSymbolName;
  title: string;
  message?: string;
  action?: { title: string; icon?: NativeSymbolName; onPress: () => unknown };
  accent: string;
}) {
  return (
    <Host matchContents={{ vertical: true }} style={{ width: '100%' }}>
      <VStack spacing={4}>
        <ContentUnavailableView title={title} systemImage={symbol} description={message} />
        {action ? (
          <Button
            // A failure is reported by whatever the action called; don't leave it unhandled here.
            onPress={() => { Promise.resolve().then(action.onPress).catch(() => undefined); }}
            modifiers={[
              buttonStyle(liquidGlass ? 'glass' : 'bordered'),
              buttonBorderShape('capsule'),
              // A size down from the page's own buttons, as under system empty views.
              controlSize('regular'),
              tint(accent),
            ]}
          >
            <Label title={action.title} systemImage={action.icon} modifiers={[font({ size: 15, weight: 'semibold' })]} />
          </Button>
        ) : null}
      </VStack>
    </Host>
  );
}
