import { memo, useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { Layout, Radii } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type HomeSkeletonProps = {
  heroHeight: number;
};

const BOTTOM_SCRIM_GRADIENT =
  'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.45) 55%, #000000 100%)';

/**
 * Apple TV iOS loading skeleton matching exact Hero + Top-10 Shelf geometry (0 layout shift):
 * - Smooth breathing opacity pulse on pure #000000 cinema canvas (no spinner box)
 */
export const HomeSkeleton = memo(function HomeSkeleton({ heroHeight }: HomeSkeletonProps) {
  const theme = useTheme();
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

  const shimmerStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
  }));

  const surface = theme.backgroundElement;

  return (
    <View style={styles.root}>
      {/* Hero Skeleton */}
      <View style={[styles.hero, { height: heroHeight }]}>
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: '#141416' }, shimmerStyle]}
        />
        <View
          pointerEvents="none"
          style={[
            styles.bottomScrim,
            { height: Math.round(heroHeight * 0.54), backgroundImage: BOTTOM_SCRIM_GRADIENT },
          ]}
        />

        {/* Hero text & buttons ghost placeholders at exact Apple TV coordinates */}
        <Animated.View style={[styles.heroMeta, shimmerStyle]}>
          <View style={[styles.eyebrowBar, { backgroundColor: surface }]} />
          <View style={[styles.titleBar, { backgroundColor: surface }]} />
          <View style={[styles.ratingBar, { backgroundColor: surface }]} />
        </Animated.View>

        <Animated.View style={[styles.heroActions, shimmerStyle]}>
          <View style={[styles.watchPill, { backgroundColor: surface }]} />
          <View style={[styles.addCircle, { backgroundColor: surface }]} />
        </Animated.View>

        <View style={styles.dotsRow}>
          {Array.from({ length: 8 }).map((_, i) => (
            <View
              key={i}
              style={[
                styles.dot,
                i === 0 && styles.dotActive,
                { backgroundColor: surface },
              ]}
            />
          ))}
        </View>
      </View>

      {/* Top-10 Shelf Skeleton */}
      <Animated.View style={[styles.shelfSection, shimmerStyle]}>
        <View style={styles.shelfHeader}>
          <View style={[styles.shelfTitleBar, { backgroundColor: surface }]} />
          <View style={[styles.shelfSubBar, { backgroundColor: surface }]} />
        </View>

        <View style={styles.shelfRow}>
          {Array.from({ length: 3 }).map((_, idx) => (
            <View key={idx} style={styles.card}>
              <View
                style={[
                  styles.posterBox,
                  {
                    backgroundColor: surface,
                    borderColor: theme.posterBorder,
                  },
                ]}
              />
              <View style={styles.rankRow}>
                <View style={[styles.rankBar, { backgroundColor: surface }]} />
                <View style={styles.metaCol}>
                  <View style={[styles.cardTitleBar, { backgroundColor: surface }]} />
                  <View style={[styles.cardSubBar, { backgroundColor: surface }]} />
                </View>
              </View>
            </View>
          ))}
        </View>
      </Animated.View>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  hero: {
    width: '100%',
    overflow: 'hidden',
  },
  bottomScrim: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
  },
  heroMeta: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 120,
    alignItems: 'center',
    gap: 10,
  },
  eyebrowBar: {
    width: 148,
    height: 11,
    borderRadius: 6,
  },
  titleBar: {
    width: 248,
    height: 30,
    borderRadius: 10,
  },
  ratingBar: {
    width: 132,
    height: 14,
    borderRadius: 7,
  },
  heroActions: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 52,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  watchPill: {
    width: 210,
    height: 48,
    borderRadius: Radii.pill,
  },
  addCircle: {
    width: 48,
    height: 48,
    borderRadius: Radii.pill,
  },
  dotsRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 22,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 7,
  },
  dot: {
    width: 6.5,
    height: 6.5,
    borderRadius: 3.25,
  },
  dotActive: {
    width: 24,
  },
  shelfSection: {
    marginTop: 4,
    gap: 12,
  },
  shelfHeader: {
    paddingHorizontal: Layout.screenGutter,
    gap: 6,
  },
  shelfTitleBar: {
    width: 152,
    height: 22,
    borderRadius: 7,
  },
  shelfSubBar: {
    width: 204,
    height: 13,
    borderRadius: 6,
  },
  shelfRow: {
    flexDirection: 'row',
    paddingHorizontal: Layout.screenGutter,
    gap: Layout.cardGap,
    overflow: 'hidden',
  },
  card: {
    width: Layout.posterCardWidth,
    gap: 9,
  },
  posterBox: {
    width: Layout.posterCardWidth,
    height: Layout.posterCardHeight,
    borderRadius: Radii.card,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rankRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    height: 56,
  },
  rankBar: {
    width: 22,
    height: 32,
    borderRadius: 6,
  },
  metaCol: {
    flex: 1,
    height: 56,
    justifyContent: 'space-between',
    paddingTop: 2,
  },
  cardTitleBar: {
    width: '88%',
    height: 16,
    borderRadius: 5,
  },
  cardSubBar: {
    width: '62%',
    height: 12,
    borderRadius: 5,
  },
});
