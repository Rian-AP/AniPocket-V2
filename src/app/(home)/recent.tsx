import { Image } from 'expo-image';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  fetchFeed,
  getBestPosterUrl,
  prefetchAnimePage,
  type YaniFeedNewVideo,
} from '@/api/yani';
import { EmptyState } from '@/components/ui/empty-state';
import { FadingScrollTitle } from '@/components/ui/fading-scroll-title';
import { MEDIA_LIST_ROW_HEIGHT, MediaListRow } from '@/components/ui/media-list-row';
import { ListSkeleton } from '@/components/ui/list-skeleton';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  formatDubLabel,
  formatEpisodeBadge,
  formatRecentDate,
} from '@/utils/format-date';
import { readHomeSnapshot } from '@/utils/home-cache';
import { openAnimeDetail } from '@/utils/open-anime';

function deduplicateByEpisodeAndDub(videos: YaniFeedNewVideo[]): YaniFeedNewVideo[] {
  const seen = new Set<string>();
  const unique: YaniFeedNewVideo[] = [];

  for (const video of videos) {
    const key = `${video.anime_id}:${video.ep_title}:${video.dub_title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(video);
  }
  return unique;
}

export default function RecentEpisodesScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const [items, setItems] = useState<YaniFeedNewVideo[]>(
    () => readHomeSnapshot()?.recentVideos ?? [],
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const scrollY = useSharedValue(0);

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  const loadRecent = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const feed = await fetchFeed();
      setItems(deduplicateByEpisodeAndDub(feed.new_videos ?? []));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить обновления');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRecent();
  }, [loadRecent]);

  const renderItem = useCallback(
    ({ item }: { item: YaniFeedNewVideo }) => {
      const ep = formatEpisodeBadge(item.ep_title);
      const dub = formatDubLabel(item.dub_title);
      const primaryMeta = [ep, dub].filter(Boolean).join(' · ');

      const posterUri = getBestPosterUrl(item.poster);

      return (
        <MediaListRow
          posterUri={posterUri}
          title={item.title}
          primaryMetaIcon="play.fill"
          primaryMeta={primaryMeta}
          secondaryMeta={formatRecentDate(item.date)}
          onPressIn={() => prefetchAnimePage(item.anime_id)}
          onPress={() =>
            openAnimeDetail('home', {
              id: item.anime_id,
              title: item.title,
              poster: posterUri,
            })
          }
        />
      );
    },
    [],
  );

  const keyExtractor = useCallback((item: YaniFeedNewVideo) => `recent-row-${item.video_id}`, []);

  const getItemLayout = useCallback(
    (_: ArrayLike<YaniFeedNewVideo> | null | undefined, index: number) => ({
      length: MEDIA_LIST_ROW_HEIGHT,
      offset: MEDIA_LIST_ROW_HEIGHT * index,
      index,
    }),
    [],
  );

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const prefetchedRef = useRef(new Set<string>());
  const viewabilityConfigRef = useRef({ itemVisiblePercentThreshold: 10 });
  const handleViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
      if (!viewableItems.length) return;
      let maxIdx = 0;
      for (const v of viewableItems) {
        if (typeof v.index === 'number' && v.index > maxIdx) maxIdx = v.index;
      }
      const list = itemsRef.current;
      const urls: string[] = [];
      for (let i = maxIdx + 1; i <= Math.min(list.length - 1, maxIdx + 10); i++) {
        const uri = getBestPosterUrl(list[i]?.poster);
        if (uri && !prefetchedRef.current.has(uri)) {
          prefetchedRef.current.add(uri);
          urls.push(uri);
        }
      }
      if (urls.length > 0) {
        void Image.prefetch(urls, 'memory-disk').catch(() => {});
      }
    },
  ).current;

  const listHeader = useMemo(
    () => (
      <FadingScrollTitle
        title="Последнее добавленное"
        subtitle="Свежие серии и озвучки"
        scrollY={scrollY}
      />
    ),
    [scrollY],
  );

  const listFooter = useMemo(
    () =>
      loading && items.length > 0 ? (
        <View style={styles.footerSpinner}>
          <NativeSpinner />
        </View>
      ) : undefined,
    [items.length, loading],
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />
      <Stack.Screen options={{ title: '', headerLargeTitleEnabled: false }} />

      {items.length === 0 && loading ? (
        <ListSkeleton variant="rows" />
      ) : items.length === 0 && error ? (
        <EmptyState
          title="Не удалось загрузить"
          description={error}
          systemImage="wifi.exclamationmark"
          actionLabel="Повторить"
          onAction={loadRecent}
        />
      ) : (
        <Animated.FlatList
          data={items}
          keyExtractor={keyExtractor}
          getItemLayout={getItemLayout}
          renderItem={renderItem}
          ListHeaderComponent={listHeader}
          ListFooterComponent={listFooter}
          onScroll={onVerticalScroll}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          viewabilityConfig={viewabilityConfigRef.current}
          onViewableItemsChanged={handleViewableItemsChanged}
          initialNumToRender={8}
          maxToRenderPerBatch={4}
          updateCellsBatchingPeriod={16}
          windowSize={9}
          contentContainerStyle={[
            styles.listContent,
            {
              paddingTop: insets.top + 52,
              paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
            },
          ]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  centerWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listContent: {
    paddingHorizontal: Layout.screenGutter,
  },
  headerBlock: {
    gap: 4,
    marginBottom: 14,
  },
  footerSpinner: {
    paddingVertical: 24,
    alignItems: 'center',
  },
});
