import { memo, useEffect } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Layout } from '@/constants/theme';

type ListSkeletonProps = {
  /** `cards` = wide cards (history), `rows` = poster + text rows, `grid` = 2-column posters. */
  variant: 'cards' | 'rows' | 'grid';
  /** Render in normal flow without its own title bar / safe-area padding (for lists with a header). */
  inline?: boolean;
};

const SURFACE = '#141416';
const GRID_GAP = 14;

/**
 * Same breathing-pulse skeleton as the Home screen loader (no spinner), shaped like the list
 * it is standing in for so nothing shifts when real content arrives.
 */
export const ListSkeleton = memo(function ListSkeleton({ variant, inline }: ListSkeletonProps) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const pulse = useSharedValue(0.45);

  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(0.85, { duration: 850, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.45, { duration: 850, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
  }, [pulse]);

  const pulseStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));

  const contentWidth = width - Layout.screenGutter * 2;
  const gridCard = Math.floor((contentWidth - GRID_GAP) / 2);

  return (
    <View
      pointerEvents="none"
      style={inline ? styles.inline : [styles.root, { paddingTop: insets.top + 58 }]}>
      <Animated.View style={pulseStyle}>
        {inline ? null : <View style={[styles.titleBar, { width: contentWidth * 0.55 }]} />}

        {variant === 'cards'
          ? [0, 1, 2, 3].map((i) => (
              <View key={i} style={[styles.card, { width: contentWidth }]} />
            ))
          : null}

        {variant === 'rows'
          ? [0, 1, 2, 3, 4, 5].map((i) => (
              <View key={i} style={styles.row}>
                <View style={styles.rowPoster} />
                <View style={styles.rowText}>
                  <View style={[styles.line, { width: '70%' }]} />
                  <View style={[styles.line, { width: '45%', height: 12 }]} />
                </View>
              </View>
            ))
          : null}

        {variant === 'grid' ? (
          <View style={styles.grid}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <View key={i} style={{ width: gridCard }}>
                <View style={[styles.gridPoster, { width: gridCard, height: gridCard * 1.45 }]} />
                <View style={[styles.line, { width: '70%', marginTop: 10 }]} />
              </View>
            ))}
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    paddingHorizontal: Layout.screenGutter,
  },
  inline: {
    paddingTop: 8,
  },
  titleBar: {
    height: 30,
    borderRadius: 8,
    backgroundColor: SURFACE,
    marginBottom: 22,
  },
  card: {
    height: 150,
    borderRadius: 22,
    backgroundColor: SURFACE,
    marginBottom: 14,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 18,
  },
  rowPoster: {
    width: 72,
    height: 104,
    borderRadius: 12,
    backgroundColor: SURFACE,
  },
  rowText: {
    flex: 1,
    gap: 10,
  },
  line: {
    height: 16,
    borderRadius: 6,
    backgroundColor: SURFACE,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: GRID_GAP,
  },
  gridPoster: {
    borderRadius: 16,
    backgroundColor: SURFACE,
  },
});
