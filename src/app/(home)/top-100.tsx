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

import { fetchTop100Anime, getBestPosterUrl, getCachedTop100, type YaniAnimeCard } from '@/api/yani';
import { TOP_CHART_ROW_HEIGHT, TopChartRow } from '@/components/top-chart-row';
import { EmptyState } from '@/components/ui/empty-state';
import { FadingScrollTitle } from '@/components/ui/fading-scroll-title';
import { ListSkeleton } from '@/components/ui/list-skeleton';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { readHomeSnapshot } from '@/utils/home-cache';
import { openAnimeDetail } from '@/utils/open-anime';

export default function Top100Screen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const [items, setItems] = useState<YaniAnimeCard[]>(() => {
    const cached = getCachedTop100();
    if (cached && cached.length > 0) return cached;
    return readHomeSnapshot()?.topAnime ?? [];
  });
  const [loading, setLoading] = useState(() => !getCachedTop100());
  const [error, setError] = useState<string | null>(null);
  const scrollY = useSharedValue(0);

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  const loadTop100 = useCallback(async (force = false) => {
    setError(null);
    setLoading(true);
    try {
      const data = await fetchTop100Anime(force);
      setItems(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить Топ-100');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (getCachedTop100()?.length) {
      setLoading(false);
      return;
    }
    void loadTop100(false);
  }, [loadTop100]);

  const handlePressItem = useCallback((selected: YaniAnimeCard) => {
    openAnimeDetail('home', {
      id: selected.anime_id,
      title: selected.title,
      poster: getBestPosterUrl(selected.poster),
    });
  }, []);

  const renderItem = useCallback(
    ({ item, index }: { item: YaniAnimeCard; index: number }) => (
      <TopChartRow
        item={item}
        rank={index + 1}
        onPress={handlePressItem}
      />
    ),
    [handlePressItem],
  );

  const keyExtractor = useCallback((item: YaniAnimeCard) => `top100-${item.anime_id}`, []);

  const getItemLayout = useCallback(
    (_: ArrayLike<YaniAnimeCard> | null | undefined, index: number) => ({
      length: TOP_CHART_ROW_HEIGHT,
      offset: TOP_CHART_ROW_HEIGHT * index,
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
        title="Топ-100 аниме"
        subtitle="Самые высокооценённые тайтлы"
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
          onAction={() => loadTop100(true)}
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
