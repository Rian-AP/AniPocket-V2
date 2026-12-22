import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  FadeIn,
  useAnimatedScrollHandler,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { loadHomeData } from '@/api/home-bootstrap';
import { prewarmContinueWatchingEntry } from '@/api/stream-extractor';
import {
  getBestPosterUrl,
  getSeasonCarouselTitle,
  type YaniAnimeCard,
  type YaniFeedCarouselItem,
  type YaniFeedNewVideo,
  type YaniScheduleItem,
} from '@/api/yani';
import { ContinueWatchingShelf } from '@/components/continue-watching-shelf';
import { HeroCarousel } from '@/components/hero-carousel';
import { RecentEpisodesShelf } from '@/components/recent-episodes-shelf';
import { TopChartShelf } from '@/components/top-chart-shelf';
import { EmptyState } from '@/components/ui/empty-state';
import { HomeSkeleton } from '@/components/ui/home-skeleton';
import { homeScrollY } from '@/components/ui/tab-header-title';
import { UpcomingEpisodesShelf } from '@/components/upcoming-episodes-shelf';
import { BottomTabInset, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  getSnapshotSignature,
  type HomeSnapshot,
  readHomeSnapshot,
} from '@/utils/home-cache';
import { useLibrary } from '@/utils/library-store';
import { isAppOffline, useNetworkStatus } from '@/utils/network-status';
import { openAnimeDetail } from '@/utils/open-anime';
import { getPlaybackPreferences } from '@/utils/playback-preferences';
import { useContinueWatching, type WatchHistoryEntry } from '@/utils/watch-history-store';

export default function HomeScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();

  // Exact Apple TV iOS 27 hero height (~80% of viewport height)
  const heroHeight = Math.round(Math.min(Math.max(screenHeight * 0.8, 600), 740));

  // Synchronous stale-while-revalidate snapshot from iOS NSUserDefaults (~0ms repeat opens)
  const initialSnapshotRef = useRef<HomeSnapshot | null | undefined>(undefined);
  if (initialSnapshotRef.current === undefined) {
    initialSnapshotRef.current = readHomeSnapshot();
  }
  const startedFromCache = initialSnapshotRef.current !== null;

  const [snapshot, setSnapshot] = useState<HomeSnapshot | null>(initialSnapshotRef.current);
  const [error, setError] = useState<string | null>(null);
  const network = useNetworkStatus();
  const { watchlistIds, toggleWatchlist } = useLibrary();
  const { items: continueItems, dismissAnime, removeEntry } = useContinueWatching(15);

  const signatureRef = useRef<string>(
    initialSnapshotRef.current ? getSnapshotSignature(initialSnapshotRef.current) : '',
  );
  const abortRef = useRef<AbortController | null>(null);

  const loadFeed = useCallback(async (force = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (isAppOffline() && !force) {
      if (!signatureRef.current) {
        setError('Нет подключения к интернету. Скачанные серии доступны во вкладке «Загрузки».');
      }
      return;
    }

    setError(null);
    try {
      const fresh = await loadHomeData({
        signal: controller.signal,
        hasCachedSnapshot: Boolean(signatureRef.current),
        force,
      });
      if (controller.signal.aborted) return;

      const nextSig = getSnapshotSignature(fresh);
      if (nextSig !== signatureRef.current) {
        signatureRef.current = nextSig;
        setSnapshot(fresh);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (!signatureRef.current) {
        setError(err instanceof Error ? err.message : 'Не удалось загрузить ленту');
      }
    }
  }, []);

  useEffect(() => {
    void loadFeed(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [loadFeed]);

  const ready = snapshot !== null;

  // Silently pre-fetch detail for top 3 Continue Watching anime + pre-resolve #1 resume stream
  // so tapping Continue Watching on Home opens fullscreen in ~0ms.
  useEffect(() => {
    if (!ready || continueItems.length === 0 || network.isOffline) return;
    const timer = setTimeout(() => {
      const globalQuality = getPlaybackPreferences().globalQuality;
      continueItems.slice(0, 3).forEach((entry, idx) => {
        prewarmContinueWatchingEntry({
          animeId: entry.animeId,
          videoId: entry.videoId,
          episodeNumber: entry.episodeNumber,
          watched: entry.watched,
          preferredQuality: globalQuality,
          resolveStream: idx === 0,
        });
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [continueItems, network.isOffline, ready]);
  const heroItems = snapshot?.heroItems ?? [];
  const topAnime = snapshot?.topAnime ?? [];
  const upcomingEpisodes = snapshot?.upcomingEpisodes ?? [];
  const recentVideos = snapshot?.recentVideos ?? [];

  const seasonTitle = useMemo(
    () => getSeasonCarouselTitle(snapshot?.season),
    [snapshot?.season],
  );

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      homeScrollY.value = event.contentOffset.y;
    },
  });

  const handlePressHeroWatch = useCallback((item: YaniFeedCarouselItem) => {
    openAnimeDetail('home', {
      id: item.anime_id,
      title: item.title,
      poster: getBestPosterUrl(item.poster),
    });
  }, []);

  const handlePressContinuePlay = useCallback((entry: WatchHistoryEntry) => {
    openAnimeDetail('home', {
      id: entry.animeId,
      title: entry.animeTitle,
      poster: entry.posterUri,
      autoplayVideoId: entry.watched ? undefined : entry.videoId || undefined,
      autoplayEpisode: entry.watched ? 'next' : entry.episodeNumber,
    });
  }, []);

  const handleOpenContinueAnime = useCallback((entry: WatchHistoryEntry) => {
    openAnimeDetail('home', {
      id: entry.animeId,
      title: entry.animeTitle,
      poster: entry.posterUri,
    });
  }, []);

  const handleRemoveContinueEpisode = useCallback(
    (entry: WatchHistoryEntry) => removeEntry(entry.key),
    [removeEntry],
  );

  const handleDismissContinueAnime = useCallback(
    (entry: WatchHistoryEntry) => dismissAnime(entry.animeId),
    [dismissAnime],
  );

  const handleOpenHistory = useCallback(() => router.push('/history'), []);
  const handleOpenTop100 = useCallback(() => router.push('/top-100'), []);
  const handleOpenUpcoming = useCallback(() => router.push('/upcoming'), []);
  const handleOpenRecent = useCallback(() => router.push('/recent'), []);

  const handlePressTopItem = useCallback((item: YaniAnimeCard) => {
    openAnimeDetail('home', {
      id: item.anime_id,
      title: item.title,
      poster: getBestPosterUrl(item.poster),
    });
  }, []);

  const handlePressUpcomingItem = useCallback((item: YaniScheduleItem) => {
    openAnimeDetail('home', {
      id: item.anime_id,
      title: item.title,
      poster: getBestPosterUrl(item.poster),
    });
  }, []);

  const handlePressRecentItem = useCallback((item: YaniFeedNewVideo) => {
    openAnimeDetail('home', {
      id: item.anime_id,
      title: item.title,
      poster: getBestPosterUrl(item.poster),
    });
  }, []);

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />

      {network.isOffline ? (
        <EmptyState
          title={network.manualOfflineMode && network.isConnected ? 'Оффлайн-режим' : 'Нет подключения'}
          description="Без интернета доступны только скачанные серии во вкладке «Загрузки» и настройки."
          systemImage={network.manualOfflineMode && network.isConnected ? 'airplane' : 'wifi.slash'}
          actionLabel="Открыть загрузки"
          onAction={() => router.navigate('/downloads')}
        />
      ) : !ready && error ? (
        <EmptyState
          title="Не удалось загрузить"
          description={error}
          systemImage="wifi.exclamationmark"
          actionLabel="Повторить"
          onAction={() => loadFeed(true)}
        />
      ) : !ready ? (
        <HomeSkeleton heroHeight={heroHeight} />
      ) : (
        <Animated.ScrollView
          entering={startedFromCache ? undefined : FadeIn.duration(220)}
          onScroll={onVerticalScroll}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={{
            paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          }}>
          <HeroCarousel
            items={heroItems}
            seasonTitle={seasonTitle}
            screenWidth={screenWidth}
            heroHeight={heroHeight}
            topInset={insets.top}
            scrollY={homeScrollY}
            watchlistIds={watchlistIds}
            onToggleWatchlist={toggleWatchlist}
            onPressWatch={handlePressHeroWatch}
          />

          <ContinueWatchingShelf
            items={continueItems}
            onPressPlay={handlePressContinuePlay}
            onOpenAnime={handleOpenContinueAnime}
            onRemoveEpisode={handleRemoveContinueEpisode}
            onDismiss={handleDismissContinueAnime}
            onPressHeader={handleOpenHistory}
          />

          <TopChartShelf
            items={topAnime}
            watchlistIds={watchlistIds}
            onToggleWatchlist={toggleWatchlist}
            onPressItem={handlePressTopItem}
            onPressHeader={handleOpenTop100}
          />
          <UpcomingEpisodesShelf
            items={upcomingEpisodes}
            watchlistIds={watchlistIds}
            onToggleWatchlist={toggleWatchlist}
            onPressItem={handlePressUpcomingItem}
            onPressHeader={handleOpenUpcoming}
          />
          <RecentEpisodesShelf
            items={recentVideos}
            watchlistIds={watchlistIds}
            onToggleWatchlist={toggleWatchlist}
            onPressItem={handlePressRecentItem}
            onPressHeader={handleOpenRecent}
          />
        </Animated.ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
