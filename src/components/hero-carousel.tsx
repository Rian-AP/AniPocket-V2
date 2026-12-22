import { Image } from 'expo-image';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { getBestPosterUrl, type YaniFeedCarouselItem } from '@/api/yani';
import { ApplePageControl } from '@/components/apple-page-control';
import { HeroActionButtons } from '@/components/hero-action-buttons';
import { ThemedText } from '@/components/themed-text';
import { RatingBadge } from '@/components/ui/rating-badge';
import type { LibraryAnimeInput } from '@/utils/library-store';
import { smoothstep, wrapSlideDistance } from '@/utils/animation';

const OVERSCROLL_BUFFER = 1000;
const AUTO_ADVANCE_MS = 6500;

const TOP_SCRIM_GRADIENT =
  'linear-gradient(180deg, rgba(0,0,0,0.52) 0%, rgba(0,0,0,0.18) 55%, rgba(0,0,0,0) 100%)';

const BOTTOM_SCRIM_GRADIENT =
  'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.18) 28%, rgba(0,0,0,0.68) 64%, rgba(0,0,0,0.95) 86%, #000000 100%)';

type HeroCarouselProps = {
  items: YaniFeedCarouselItem[];
  seasonTitle: string;
  screenWidth: number;
  heroHeight: number;
  topInset: number;
  scrollY: SharedValue<number>;
  watchlistIds: Record<number, boolean>;
  onToggleWatchlist: (item: LibraryAnimeInput) => void;
  onPressWatch?: (item: YaniFeedCarouselItem) => void;
};

type SlideArtworkProps = {
  item: YaniFeedCarouselItem;
  index: number;
  count: number;
  screenWidth: number;
  scrollX: SharedValue<number>;
};

const CrossDissolveArtwork = memo(function CrossDissolveArtwork({
  item,
  index,
  count,
  screenWidth,
  scrollX,
}: SlideArtworkProps) {
  const posterUri = getBestPosterUrl(item.poster);

  const layerStyle = useAnimatedStyle(() => {
    const p = count > 1 ? scrollX.value / screenWidth - 1 : 0;

    if (p >= index + 1) {
      return { opacity: 0 };
    }
    if (index === 0) {
      const opacity =
        p < 0 ? smoothstep(interpolate(p, [-1, 0], [0, 1], Extrapolation.CLAMP)) : 1;
      return { opacity };
    }
    const opacity = smoothstep(interpolate(p, [index - 1, index], [0, 1], Extrapolation.CLAMP));
    return { opacity };
  });

  return (
    <Animated.View style={[StyleSheet.absoluteFill, layerStyle]}>
      <Image
        source={posterUri ? { uri: posterUri } : undefined}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        contentPosition="top"
        priority={index < 2 ? 'high' : 'normal'}
        recyclingKey={`hero-${item.anime_id}`}
        cachePolicy="memory-disk"
      />
    </Animated.View>
  );
});

type WrapCloneArtworkProps = {
  item: YaniFeedCarouselItem;
  count: number;
  screenWidth: number;
  scrollX: SharedValue<number>;
};

const PrevWrapArtwork = memo(function PrevWrapArtwork({
  item,
  count,
  screenWidth,
  scrollX,
}: WrapCloneArtworkProps) {
  const posterUri = getBestPosterUrl(item.poster);

  const layerStyle = useAnimatedStyle(() => {
    const p = count > 1 ? scrollX.value / screenWidth - 1 : 0;
    return { opacity: p < 0 ? 1 : 0 };
  });

  return (
    <Animated.View style={[StyleSheet.absoluteFill, layerStyle]}>
      <Image
        source={posterUri ? { uri: posterUri } : undefined}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        contentPosition="top"
        recyclingKey={`hero-prev-${item.anime_id}`}
        cachePolicy="memory-disk"
      />
    </Animated.View>
  );
});

const NextWrapArtwork = memo(function NextWrapArtwork({
  item,
  count,
  screenWidth,
  scrollX,
}: WrapCloneArtworkProps) {
  const posterUri = getBestPosterUrl(item.poster);

  const layerStyle = useAnimatedStyle(() => {
    const p = count > 1 ? scrollX.value / screenWidth - 1 : 0;
    const opacity = smoothstep(interpolate(p, [count - 1, count], [0, 1], Extrapolation.CLAMP));
    return { opacity };
  });

  return (
    <Animated.View style={[StyleSheet.absoluteFill, layerStyle]}>
      <Image
        source={posterUri ? { uri: posterUri } : undefined}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        contentPosition="top"
        recyclingKey={`hero-next-${item.anime_id}`}
        cachePolicy="memory-disk"
      />
    </Animated.View>
  );
});

type HeroTextOverlayProps = {
  item: YaniFeedCarouselItem;
  index: number;
  count: number;
  screenWidth: number;
  seasonTitle: string;
  scrollX: SharedValue<number>;
};

const HeroTextOverlay = memo(function HeroTextOverlay({
  item,
  index,
  count,
  screenWidth,
  seasonTitle,
  scrollX,
}: HeroTextOverlayProps) {
  const textFadeStyle = useAnimatedStyle(() => {
    const p = count > 1 ? scrollX.value / screenWidth - 1 : 0;
    const distance = wrapSlideDistance(p, index, count);
    const opacity = smoothstep(interpolate(distance, [0, 0.42], [1, 0], Extrapolation.CLAMP));
    return { opacity };
  });

  return (
    <Animated.View pointerEvents="none" style={[styles.heroTextBlock, textFadeStyle]}>
      <ThemedText type="caption1" style={styles.heroEyebrow}>
        {seasonTitle.toUpperCase()}
      </ThemedText>

      <ThemedText type="largeTitle" numberOfLines={2} style={styles.heroTitle}>
        {item.title}
      </ThemedText>

      <RatingBadge rating={item.rating?.average} votes={item.rating?.counters} size="md" />
    </Animated.View>
  );
});

/**
 * Full-bleed Apple TV iOS 27 Hero Carousel:
 * - Bidirectional infinite cross-dissolve (first <-> last)
 * - 120fps pure-GPU pull-down stretch & downward parallax
 * - Zero-jitter stationary text & CTA fade in lockstep
 * - 6.5s auto-advance timer synced with interactive ApplePageControl
 */
export const HeroCarousel = memo(function HeroCarousel({
  items,
  seasonTitle,
  screenWidth,
  heroHeight,
  topInset,
  scrollY,
  watchlistIds,
  onToggleWatchlist,
  onPressWatch,
}: HeroCarouselProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [displayIndex, setDisplayIndex] = useState(0);
  const [isDraggingHero, setIsDraggingHero] = useState(false);
  const [isAppActive, setIsAppActive] = useState(true);

  const horizontalScrollRef = useRef<Animated.ScrollView>(null);
  const scrollX = useSharedValue(screenWidth);
  const timerProgress = useSharedValue(0);

  // Swap Hero CTA state ("+" / "✓") right at the 50% scroll midpoint while heroActionsFadeStyle opacity is 0
  useAnimatedReaction(
    () => {
      const n = items.length;
      if (n <= 1 || screenWidth <= 0) return 0;
      const p = scrollX.value / screenWidth - 1;
      return ((Math.round(p) % n) + n) % n;
    },
    (nextIdx, prevIdx) => {
      if (nextIdx !== prevIdx) {
        runOnJS(setDisplayIndex)(nextIdx);
      }
    },
    [items.length, screenWidth],
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setIsAppActive(state === 'active');
    });
    return () => sub.remove();
  }, []);

  // Align to virtual page 1 (= real slide 0) once items load or width changes
  useEffect(() => {
    if (items.length > 1) {
      const clampedIdx = Math.min(activeIndex, items.length - 1);
      const targetX = (clampedIdx + 1) * screenWidth;
      scrollX.value = targetX;
      horizontalScrollRef.current?.scrollTo({ x: targetX, animated: false });
      if (clampedIdx !== activeIndex) {
        setActiveIndex(clampedIdx);
      }
      setDisplayIndex(clampedIdx);
    } else {
      scrollX.value = 0;
      setActiveIndex(0);
      setDisplayIndex(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length, screenWidth]);

  // 6.5s Apple TV auto-advance timer with direct forward wrap last -> first
  useEffect(() => {
    if (items.length <= 1 || isDraggingHero || !isAppActive) {
      cancelAnimation(timerProgress);
      return;
    }

    timerProgress.value = 0;
    timerProgress.value = withTiming(1, {
      duration: AUTO_ADVANCE_MS,
      easing: Easing.linear,
    });

    let wrapResetTimeout: ReturnType<typeof setTimeout> | null = null;
    const timeoutId = setTimeout(() => {
      const isLast = activeIndex >= items.length - 1;
      if (isLast) {
        horizontalScrollRef.current?.scrollTo({
          x: (items.length + 1) * screenWidth,
          animated: true,
        });
        wrapResetTimeout = setTimeout(() => {
          horizontalScrollRef.current?.scrollTo({ x: screenWidth, animated: false });
          scrollX.value = screenWidth;
          setActiveIndex(0);
        }, 400);
      } else {
        const nextIndex = activeIndex + 1;
        horizontalScrollRef.current?.scrollTo({
          x: (nextIndex + 1) * screenWidth,
          animated: true,
        });
        setActiveIndex(nextIndex);
      }
    }, AUTO_ADVANCE_MS);

    return () => {
      clearTimeout(timeoutId);
      if (wrapResetTimeout) clearTimeout(wrapResetTimeout);
      cancelAnimation(timerProgress);
    };
  }, [activeIndex, items.length, isDraggingHero, isAppActive, screenWidth, scrollX, timerProgress]);

  const onHorizontalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollX.value = event.contentOffset.x;
    },
  });

  const handleHorizontalBeginDrag = useCallback(() => {
    setIsDraggingHero(true);
  }, []);

  const settleHorizontalPage = useCallback(
    (offsetX: number) => {
      const n = items.length;
      if (n <= 1) {
        setActiveIndex(0);
        setIsDraggingHero(false);
        return;
      }
      const rawPage = Math.round(offsetX / screenWidth);
      if (rawPage <= 0) {
        const targetX = n * screenWidth;
        horizontalScrollRef.current?.scrollTo({ x: targetX, animated: false });
        scrollX.value = targetX;
        setActiveIndex(n - 1);
      } else if (rawPage >= n + 1) {
        horizontalScrollRef.current?.scrollTo({ x: screenWidth, animated: false });
        scrollX.value = screenWidth;
        setActiveIndex(0);
      } else {
        setActiveIndex(rawPage - 1);
      }
      setIsDraggingHero(false);
    },
    [items.length, screenWidth, scrollX],
  );

  const handleHorizontalEndDrag = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const offsetX = event.nativeEvent.contentOffset.x;
      const vx = event.nativeEvent.velocity?.x ?? 0;
      const maxOffset = (items.length + 1) * screenWidth;
      const stuckAtEdge =
        (offsetX <= 0.5 && vx <= 0) || (offsetX >= maxOffset - 0.5 && vx >= 0);

      if (Math.abs(vx) < 0.05 || stuckAtEdge) {
        settleHorizontalPage(offsetX);
      }
    },
    [items.length, screenWidth, settleHorizontalPage],
  );

  const handleHorizontalMomentumEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      settleHorizontalPage(event.nativeEvent.contentOffset.x);
    },
    [settleHorizontalPage],
  );

  const handleSelectPageIndex = useCallback(
    (index: number, animated = true) => {
      if (index < 0 || index >= items.length) return;
      const targetX = (items.length > 1 ? index + 1 : index) * screenWidth;
      horizontalScrollRef.current?.scrollTo({ x: targetX, animated });
      setActiveIndex(index);
    },
    [items.length, screenWidth],
  );

  const handlePageScrubStart = useCallback(() => {
    setIsDraggingHero(true);
  }, []);

  const handlePageScrubEnd = useCallback(
    (index: number) => {
      if (index >= 0 && index < items.length) {
        setActiveIndex(index);
      }
      setIsDraggingHero(false);
    },
    [items.length],
  );

  const deckParallaxStyle = useAnimatedStyle(() => {
    if (scrollY.value < 0) {
      const pull = Math.min(-scrollY.value, OVERSCROLL_BUFFER);
      const scale = 1 + pull / heroHeight;
      return {
        transform: [{ translateY: -pull / 2 }, { scale }],
      };
    }
    const parallaxY = Math.min(scrollY.value * 0.25, heroHeight * 0.45);
    return {
      transform: [{ translateY: parallaxY }, { scale: 1 }],
    };
  });

  const topScrimStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: scrollY.value < 0 ? scrollY.value : 0 }],
  }));

  const heroActionsFadeStyle = useAnimatedStyle(() => {
    const p = items.length > 1 ? scrollX.value / screenWidth - 1 : 0;
    const distance = Math.abs(p - Math.round(p));
    const opacity = smoothstep(interpolate(distance, [0, 0.42], [1, 0], Extrapolation.CLAMP));
    return { opacity };
  });

  const currentItem = items[displayIndex] ?? items[activeIndex] ?? items[0];
  if (!items.length) return null;

  return (
    <View style={[styles.heroContainer, { height: heroHeight }]}>
      <View
        pointerEvents="none"
        style={[
          styles.heroArtClip,
          { top: -OVERSCROLL_BUFFER, height: heroHeight + OVERSCROLL_BUFFER },
        ]}>
        <Animated.View
          style={[
            styles.heroArtInner,
            { top: OVERSCROLL_BUFFER, height: heroHeight },
            deckParallaxStyle,
          ]}>
          {items.length > 1 && (
            <PrevWrapArtwork
              item={items[items.length - 1]}
              count={items.length}
              screenWidth={screenWidth}
              scrollX={scrollX}
            />
          )}
          {items.map((item, idx) => (
            <CrossDissolveArtwork
              key={item.anime_id}
              item={item}
              index={idx}
              count={items.length}
              screenWidth={screenWidth}
              scrollX={scrollX}
            />
          ))}
          {items.length > 1 && (
            <NextWrapArtwork
              item={items[0]}
              count={items.length}
              screenWidth={screenWidth}
              scrollX={scrollX}
            />
          )}
        </Animated.View>
      </View>

      <Animated.View
        pointerEvents="none"
        style={[
          styles.topScrim,
          { height: topInset + 104, backgroundImage: TOP_SCRIM_GRADIENT },
          topScrimStyle,
        ]}
      />

      <View
        pointerEvents="none"
        style={[
          styles.bottomScrim,
          { height: Math.round(heroHeight * 0.54), backgroundImage: BOTTOM_SCRIM_GRADIENT },
        ]}
      />

      <Animated.ScrollView
        ref={horizontalScrollRef}
        horizontal
        pagingEnabled
        directionalLockEnabled
        bounces={false}
        showsHorizontalScrollIndicator={false}
        contentOffset={{ x: items.length > 1 ? screenWidth : 0, y: 0 }}
        onScroll={onHorizontalScroll}
        onScrollBeginDrag={handleHorizontalBeginDrag}
        onScrollEndDrag={handleHorizontalEndDrag}
        onMomentumScrollEnd={handleHorizontalMomentumEnd}
        scrollEventThrottle={16}
        style={StyleSheet.absoluteFill}
        contentContainerStyle={{
          width: screenWidth * (items.length > 1 ? items.length + 2 : items.length),
          height: heroHeight,
        }}
      />

      <View pointerEvents="none" style={styles.heroTextContainer}>
        {items.map((item, idx) => (
          <HeroTextOverlay
            key={item.anime_id}
            item={item}
            index={idx}
            count={items.length}
            screenWidth={screenWidth}
            seasonTitle={seasonTitle}
            scrollX={scrollX}
          />
        ))}
      </View>

      {currentItem && (
        <Animated.View
          pointerEvents="box-none"
          style={[styles.heroActionsContainer, heroActionsFadeStyle]}>
          <HeroActionButtons
            animeId={currentItem.anime_id}
            isInWatchlist={!!watchlistIds[currentItem.anime_id]}
            onPressWatch={() => onPressWatch?.(currentItem)}
            onToggleWatchlist={() =>
              onToggleWatchlist({
                anime_id: currentItem.anime_id,
                anime_url: currentItem.anime_url,
                title: currentItem.title,
                posterUri: getBestPosterUrl(currentItem.poster),
                rating: currentItem.rating?.average,
              })
            }
          />
        </Animated.View>
      )}

      {items.length > 1 && (
        <View pointerEvents="box-none" style={styles.paginationRow}>
          <ApplePageControl
            count={items.length}
            activeIndex={activeIndex}
            screenWidth={screenWidth}
            scrollX={scrollX}
            timerProgress={timerProgress}
            onSelectIndex={handleSelectPageIndex}
            onScrubStart={handlePageScrubStart}
            onScrubEnd={handlePageScrubEnd}
          />
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  heroContainer: {
    width: '100%',
    overflow: 'visible',
  },
  heroArtClip: {
    position: 'absolute',
    left: 0,
    right: 0,
    overflow: 'hidden',
  },
  heroArtInner: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  topScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  bottomScrim: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
  },
  heroTextContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 118,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  heroTextBlock: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 8,
  },
  heroEyebrow: {
    color: 'rgba(255, 255, 255, 0.78)',
    fontWeight: '600',
    letterSpacing: 1.1,
    textAlign: 'center',
  },
  heroTitle: {
    color: '#FFFFFF',
    textAlign: 'center',
    lineHeight: 37,
    textShadowColor: 'rgba(0, 0, 0, 0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 10,
  },
  heroActionsContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 52,
    alignItems: 'center',
  },
  paginationRow: {
    position: 'absolute',
    bottom: 12,
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
