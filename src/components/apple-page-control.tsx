import { memo, useCallback, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { smoothstep, wrapSlideDistance } from '@/utils/animation';

const DOT_SIZE = 6.5;
const ACTIVE_PILL_WIDTH = 24;
const DOT_GAP = 7;
const HORIZONTAL_PADDING = 14;

type ApplePageControlProps = {
  count: number;
  activeIndex: number;
  screenWidth: number;
  scrollX: SharedValue<number>;
  timerProgress: SharedValue<number>;
  onSelectIndex: (index: number, animated?: boolean) => void;
  onScrubStart?: () => void;
  onScrubEnd?: (index: number) => void;
};

type PageDotProps = {
  index: number;
  count: number;
  activeIndex: number;
  screenWidth: number;
  scrollX: SharedValue<number>;
  timerProgress: SharedValue<number>;
  isScrubbing: boolean;
};

function getEdgeScaleForPosition(index: number, pos: number, count: number): number {
  'worklet';
  if (count <= 5) return 1;
  const d = Math.abs(pos - index);
  return interpolate(d, [0, 1.8, 3.2, 5.2], [1, 1, 0.84, 0.68], Extrapolation.CLAMP);
}

const PageDot = memo(function PageDot({
  index,
  count,
  activeIndex,
  screenWidth,
  scrollX,
  timerProgress,
  isScrubbing,
}: PageDotProps) {
  const trackStyle = useAnimatedStyle(() => {
    const p = count > 1 ? scrollX.value / screenWidth - 1 : 0;
    const pillDist = wrapSlideDistance(p, index, count);

    const pillFactor = smoothstep(1 - Math.min(pillDist, 1));
    const width = DOT_SIZE + (ACTIVE_PILL_WIDTH - DOT_SIZE) * pillFactor;

    let edgeScale = 1;
    if (count > 5) {
      if (p > count - 1) {
        const wrapT = smoothstep(p - (count - 1));
        const fromScale = getEdgeScaleForPosition(index, count - 1, count);
        const toScale = getEdgeScaleForPosition(index, 0, count);
        edgeScale = fromScale + (toScale - fromScale) * wrapT;
      } else if (p < 0) {
        const wrapT = smoothstep(-p);
        const fromScale = getEdgeScaleForPosition(index, 0, count);
        const toScale = getEdgeScaleForPosition(index, count - 1, count);
        edgeScale = fromScale + (toScale - fromScale) * wrapT;
      } else {
        edgeScale = getEdgeScaleForPosition(index, p, count);
      }
    }

    return {
      width,
      transform: [{ scale: edgeScale }],
    };
  });

  const fillStyle = useAnimatedStyle(() => {
    if (index !== activeIndex) {
      return { width: 0, opacity: 0 };
    }
    if (isScrubbing) {
      return { width: ACTIVE_PILL_WIDTH, opacity: 1 };
    }
    const p = count > 1 ? scrollX.value / screenWidth - 1 : 0;
    const pillDist = wrapSlideDistance(p, index, count);
    const opacity = smoothstep(interpolate(pillDist, [0, 0.5], [1, 0], Extrapolation.CLAMP));
    return {
      width: ACTIVE_PILL_WIDTH * timerProgress.value,
      opacity,
    };
  });

  return (
    <Animated.View style={[styles.dotTrack, trackStyle]}>
      <Animated.View style={[styles.dotFill, fillStyle]} />
    </Animated.View>
  );
});

/**
 * Apple TV iOS UIPageControl + UIPageControlTimerProgress replica:
 * - Active capsule with live left-to-right white progress fill
 * - Smooth edge-dot perspective tapering across wrap boundaries
 * - Tap left/right or specific dot to jump slides
 * - Press & drag horizontally across the dots to scrub through slides with a glass pill highlight
 */
export const ApplePageControl = memo(function ApplePageControl({
  count,
  activeIndex,
  screenWidth,
  scrollX,
  timerProgress,
  onSelectIndex,
  onScrubStart,
  onScrubEnd,
}: ApplePageControlProps) {
  const [isScrubbing, setIsScrubbing] = useState(false);
  const pillWidth = useSharedValue(0);
  const scrubHighlight = useSharedValue(0);
  const lastScrubIndex = useSharedValue(activeIndex);

  const handleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      pillWidth.value = e.nativeEvent.layout.width;
    },
    [pillWidth],
  );

  const emitSelect = useCallback(
    (idx: number, animated: boolean) => {
      onSelectIndex(idx, animated);
    },
    [onSelectIndex],
  );

  const emitScrubStart = useCallback(() => {
    setIsScrubbing(true);
    onScrubStart?.();
  }, [onScrubStart]);

  const emitScrubEnd = useCallback(
    (idx: number) => {
      setIsScrubbing(false);
      onScrubEnd?.(idx);
    },
    [onScrubEnd],
  );

  const tapGesture = Gesture.Tap().onEnd((event) => {
    const w = pillWidth.value;
    if (w <= 0 || count <= 1) return;
    const innerWidth = Math.max(1, w - HORIZONTAL_PADDING * 2);
    const ratio = Math.min(Math.max((event.x - HORIZONTAL_PADDING) / innerWidth, 0), 0.9999);
    const targetIdx = Math.floor(ratio * count);
    if (targetIdx !== activeIndex) {
      runOnJS(emitSelect)(targetIdx, true);
    } else {
      const next =
        event.x >= w / 2
          ? Math.min(count - 1, activeIndex + 1)
          : Math.max(0, activeIndex - 1);
      if (next !== activeIndex) {
        runOnJS(emitSelect)(next, true);
      }
    }
  });

  const scrubGesture = Gesture.Pan()
    .activeOffsetX([-6, 6])
    .onStart((event) => {
      scrubHighlight.value = withTiming(1, { duration: 150 });
      lastScrubIndex.value = activeIndex;
      runOnJS(emitScrubStart)();

      const w = pillWidth.value;
      if (w > 0 && count > 1) {
        const innerWidth = Math.max(1, w - HORIZONTAL_PADDING * 2);
        const ratio = Math.min(Math.max((event.x - HORIZONTAL_PADDING) / innerWidth, 0), 0.9999);
        const idx = Math.floor(ratio * count);
        if (idx !== lastScrubIndex.value) {
          lastScrubIndex.value = idx;
          runOnJS(emitSelect)(idx, true);
        }
      }
    })
    .onUpdate((event) => {
      const w = pillWidth.value;
      if (w <= 0 || count <= 1) return;
      const innerWidth = Math.max(1, w - HORIZONTAL_PADDING * 2);
      const ratio = Math.min(Math.max((event.x - HORIZONTAL_PADDING) / innerWidth, 0), 0.9999);
      const idx = Math.floor(ratio * count);
      if (idx !== lastScrubIndex.value) {
        lastScrubIndex.value = idx;
        runOnJS(emitSelect)(idx, true);
      }
    })
    .onFinalize(() => {
      scrubHighlight.value = withTiming(0, { duration: 200 });
      runOnJS(emitScrubEnd)(lastScrubIndex.value);
    });

  const gesture = Gesture.Race(scrubGesture, tapGesture);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: scrubHighlight.value,
    transform: [{ scale: interpolate(scrubHighlight.value, [0, 1], [0.94, 1]) }],
  }));

  if (count <= 1) return null;

  return (
    <View style={styles.wrapper} pointerEvents="box-none">
      <GestureDetector gesture={gesture}>
        <View style={styles.touchPill} onLayout={handleLayout}>
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, styles.scrubBackdrop, backdropStyle]}
          />
          <View style={styles.dotsRow} pointerEvents="none">
            {Array.from({ length: count }).map((_, idx) => (
              <PageDot
                key={idx}
                index={idx}
                count={count}
                activeIndex={activeIndex}
                screenWidth={screenWidth}
                scrollX={scrollX}
                timerProgress={timerProgress}
                isScrubbing={isScrubbing}
              />
            ))}
          </View>
        </View>
      </GestureDetector>
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  touchPill: {
    paddingHorizontal: HORIZONTAL_PADDING,
    paddingVertical: 10,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrubBackdrop: {
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: DOT_GAP,
  },
  dotTrack: {
    height: DOT_SIZE,
    borderRadius: DOT_SIZE / 2,
    backgroundColor: 'rgba(255, 255, 255, 0.30)',
    overflow: 'hidden',
  },
  dotFill: {
    height: '100%',
    borderRadius: DOT_SIZE / 2,
    backgroundColor: '#FFFFFF',
  },
});
