import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { uiSpring, useReducedMotion } from '../motion';

// A list row that slides sideways to show an action on each side, like Mail.
// The finger, the snap and the fly-off all run on the UI thread; JS only hears
// about crossing the action threshold and about the action itself.
//
// Positive travel shows the leading (left) action, negative the trailing one.

/** Where the row rests open, how far commits the action, and the furthest it goes. */
const OPEN = 76;
const ACTIVATE = 112;
const MAX = 132;
/** Off the screen: where a committed row flies to before the action runs. */
const FLY = 460;
/** Share of OPEN to pass before a release opens a closed row, or closes an open one. */
const OPEN_SHARE = .38;
const CLOSE_SHARE = .42;
/** Seconds of release velocity added to where the finger let go. */
const VELOCITY_LOOKAHEAD = .06;

type Side = 'leading' | 'trailing';

/** Rows in one list close each other: one open at a time, all closed on scroll. */
type SwipeGroup = { opened: (close: () => void) => void; closed: (close: () => void) => void; closeAll: () => void };
const SwipeGroupContext = createContext<SwipeGroup | undefined>(undefined);

export function useSwipeGroup(): SwipeGroup {
  const current = useRef<(() => void) | undefined>(undefined);
  return useMemo(() => ({
    opened: (close) => {
      if (current.current && current.current !== close) current.current();
      current.current = close;
    },
    closed: (close) => { if (current.current === close) current.current = undefined; },
    closeAll: () => { const close = current.current; current.current = undefined; close?.(); },
  }), []);
}

export const SwipeGroupProvider = SwipeGroupContext.Provider;

export type SwipeBehindProps = {
  /** The row's travel, for actions that grow in as it opens. */
  translation: SharedValue<number>;
  /** Whether letting go now would commit that side's action. */
  leadingActive: boolean;
  trailingActive: boolean;
  /** Commits an action as a tap would: the row flies off, then the action runs. */
  commitLeading: () => void;
  commitTrailing: () => void;
};

export function SwipeableRow({ children, renderBehind, onLeading, onTrailing, onActivate, style }: {
  children: ReactNode;
  renderBehind: (props: SwipeBehindProps) => ReactNode;
  /** Runs after the row flies off to the right; call `close` if the row stays. */
  onLeading: (close: () => void) => void;
  /** Runs after the row flies off to the left. */
  onTrailing: (close: () => void) => void;
  /** The finger crossed into an action's commit zone. */
  onActivate?: (side: Side) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const group = useContext(SwipeGroupContext);
  const reduced = useReducedMotion();
  const translation = useSharedValue(0);
  const start = useSharedValue(0);
  // 1 leading, -1 trailing, 0 neither: which commit zone the finger is in.
  const zone = useSharedValue(0);
  const [active, setActive] = useState<0 | 1 | -1>(0);
  const [open, setOpen] = useState(false);

  const close = useCallback(() => {
    translation.value = uiSpring(0, 'standard', reduced);
    setOpen(false);
  }, [reduced, translation]);

  // The group holds this exact function, so keep it stable per row.
  const closeRef = useRef(close);
  closeRef.current = close;
  const groupClose = useCallback(() => closeRef.current(), []);
  useEffect(() => () => group?.closed(groupClose), [group, groupClose]);

  const settled = useCallback((isOpen: boolean) => {
    setOpen(isOpen);
    if (isOpen) group?.opened(groupClose);
    else group?.closed(groupClose);
  }, [group, groupClose]);

  const zoneChanged = useCallback((next: 0 | 1 | -1) => {
    setActive(next);
    if (next !== 0) onActivate?.(next === 1 ? 'leading' : 'trailing');
  }, [onActivate]);

  const committed = useCallback((side: Side) => {
    setActive(0);
    setOpen(false);
    group?.closed(groupClose);
    if (side === 'leading') onLeading(close); else onTrailing(close);
  }, [close, group, groupClose, onLeading, onTrailing]);

  const closeOthers = useCallback(() => group?.closeAll(), [group]);

  const fly = useCallback((side: Side) => {
    translation.value = withTiming(side === 'leading' ? FLY : -FLY, { duration: 180 }, (finished) => {
      if (finished) scheduleOnRN(committed, side);
    });
  }, [committed, translation]);

  const pan = useMemo(() => Gesture.Pan()
    // Sideways first: a vertical move fails the pan and the list scrolls.
    .activeOffsetX([-6, 6])
    .failOffsetY([-8, 8])
    .onBegin(() => {
      cancelAnimation(translation);
      start.value = translation.value;
    })
    .onStart(() => {
      if (start.value === 0) scheduleOnRN(closeOthers);
    })
    .onUpdate((event) => {
      const x = Math.max(-MAX, Math.min(MAX, start.value + event.translationX));
      translation.value = x;
      const next = x >= ACTIVATE ? 1 : x <= -ACTIVATE ? -1 : 0;
      if (next !== zone.value) {
        zone.value = next;
        scheduleOnRN(zoneChanged, next);
      }
    })
    .onEnd((event) => {
      const x = translation.value;
      if (zone.value !== 0) {
        const side: Side = zone.value === 1 ? 'leading' : 'trailing';
        translation.value = withTiming(side === 'leading' ? FLY : -FLY, { duration: 180 }, (finished) => {
          if (finished) scheduleOnRN(committed, side);
        });
        zone.value = 0;
        return;
      }
      const projected = x + event.velocityX * VELOCITY_LOOKAHEAD;
      const wasOpen = Math.abs(start.value) >= OPEN && Math.sign(start.value) === Math.sign(x);
      const keepOpen = wasOpen
        ? Math.abs(projected) > OPEN * (1 - CLOSE_SHARE) && Math.sign(projected) === Math.sign(x)
        : Math.abs(projected) > OPEN * OPEN_SHARE && Math.sign(projected) === Math.sign(x);
      const target = keepOpen ? Math.sign(x) * OPEN : 0;
      translation.value = uiSpring(target, 'standard', reduced, event.velocityX);
      scheduleOnRN(settled, target !== 0);
    })
    .onFinalize(() => {
      if (zone.value !== 0) {
        zone.value = 0;
        scheduleOnRN(zoneChanged, 0);
      }
    }), [closeOthers, committed, reduced, settled, start, translation, zone, zoneChanged]);

  const frontStyle = useAnimatedStyle(() => {
    const x = translation.value;
    const reach = Math.min(1, Math.abs(x) / MAX);
    return {
      transform: [{ translateX: x }, { scale: 1 - .015 * reach }],
      opacity: 1 - .1 * reach,
    };
  });

  return <View style={style}>
    <View style={StyleSheet.absoluteFill}>
      {renderBehind({
        translation,
        leadingActive: active === 1,
        trailingActive: active === -1,
        commitLeading: () => fly('leading'),
        commitTrailing: () => fly('trailing'),
      })}
    </View>
    <GestureDetector gesture={pan}>
      <Animated.View style={frontStyle}>
        {children}
        {/* An open row closes on a tap instead of passing it to the row. */}
        {open ? <Pressable
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          onPress={close}
          style={StyleSheet.absoluteFill}
        /> : null}
      </Animated.View>
    </GestureDetector>
  </View>;
}
