import { Image } from 'expo-image';
import { Stack, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { applyAdultFilter } from '@/api/search-engine';
import {
  fetchAnimeByQuery,
  getBestPosterUrl,
  prefetchAnimePage,
  type YaniAnimeCard,
} from '@/api/yani';
import { ThemedText } from '@/components/themed-text';
import { AnimeCardContextMenu } from '@/components/ui/anime-card-context-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { FadingScrollTitle } from '@/components/ui/fading-scroll-title';
import { ListSkeleton } from '@/components/ui/list-skeleton';
import { PosterImage } from '@/components/ui/poster-image';
import { RatingBadge } from '@/components/ui/rating-badge';
import { findSearchCategory } from '@/constants/search-categories';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { type LibraryAnimeInput, useLibrary } from '@/utils/library-store';
import { openAnimeDetail } from '@/utils/open-anime';

const GRID_COLUMNS = 2;
const GRID_GAP = Layout.cardGap;
const CARD_META_HEIGHT = 56;
const PAIR_ROW_BOTTOM_GAP = 22;

type CategoryPairRow = {
  id: string;
  left: YaniAnimeCard;
  right?: YaniAnimeCard;
};

const CategoryPosterCard = memo(function CategoryPosterCard({
  item,
  cardWidth,
  cardHeight,
  isInWatchlist,
  onToggleWatchlist,
}: {
  item: YaniAnimeCard;
  cardWidth: number;
  cardHeight: number;
  isInWatchlist: boolean;
  onToggleWatchlist: (input: LibraryAnimeInput) => void;
}) {
  const primaryGenre = item.genres?.[0]?.title;
  const hasRating = (item.rating?.average ?? 0) > 0;
  const posterUri = getBestPosterUrl(item.poster);

  const handlePressIn = useCallback(() => {
    prefetchAnimePage(item.anime_id);
  }, [item.anime_id]);

  const handleOpen = useCallback(() => {
    openAnimeDetail('search', {
      id: item.anime_id,
      title: item.title,
      poster: posterUri,
    });
  }, [item.anime_id, item.title, posterUri]);

  const handleToggle = useCallback(() => {
    onToggleWatchlist({
      anime_id: item.anime_id,
      anime_url: item.anime_url,
      title: item.title,
      posterUri,
      genre: primaryGenre,
      year: item.year,
      rating: hasRating ? item.rating.average : undefined,
      typeName: item.type?.shortname || item.type?.name,
    });
  }, [
    hasRating,
    item.anime_id,
    item.anime_url,
    item.rating?.average,
    item.title,
    item.type?.name,
    item.type?.shortname,
    item.year,
    onToggleWatchlist,
    posterUri,
    primaryGenre,
  ]);

  return (
    <View style={[styles.card, { width: cardWidth }]}>
      <AnimeCardContextMenu
        animeId={item.anime_id}
        animeUrl={item.anime_url}
        title={item.title}
        posterUri={posterUri}
        width={cardWidth}
        height={cardHeight}
        isInWatchlist={isInWatchlist}
        onOpen={handleOpen}
        onToggleWatchlist={handleToggle}>
        <PosterImage uri={posterUri} width={cardWidth} height={cardHeight} transition={0} />
      </AnimeCardContextMenu>

      <Pressable
        onPressIn={handlePressIn}
        onPress={handleOpen}
        style={({ pressed }) => [styles.metaCol, pressed && styles.cardPressed]}>
        <ThemedText type="subheadline" numberOfLines={2} style={styles.cardTitle}>
          {item.title}
        </ThemedText>
        {(primaryGenre || hasRating) && (
          <View style={styles.subtitleRow}>
            {!!primaryGenre && (
              <ThemedText
                type="caption1"
                numberOfLines={1}
                themeColor="textSecondary"
                style={styles.genreText}>
                {primaryGenre}
              </ThemedText>
            )}
            {!!primaryGenre && hasRating && (
              <ThemedText type="caption1" themeColor="textSecondary">
                ·
              </ThemedText>
            )}
            <RatingBadge rating={item.rating?.average} size="sm" />
          </View>
        )}
      </Pressable>
    </View>
  );
});

const CategoryPairRowView = memo(function CategoryPairRowView({
  left,
  right,
  cardWidth,
  cardHeight,
  leftWatchlisted,
  rightWatchlisted,
  onToggleWatchlist,
}: {
  left: YaniAnimeCard;
  right?: YaniAnimeCard;
  cardWidth: number;
  cardHeight: number;
  leftWatchlisted: boolean;
  rightWatchlisted: boolean;
  onToggleWatchlist: (input: LibraryAnimeInput) => void;
}) {
  return (
    <View style={styles.pairRow}>
      <CategoryPosterCard
        item={left}
        cardWidth={cardWidth}
        cardHeight={cardHeight}
        isInWatchlist={leftWatchlisted}
        onToggleWatchlist={onToggleWatchlist}
      />
      {right ? (
        <CategoryPosterCard
          item={right}
          cardWidth={cardWidth}
          cardHeight={cardHeight}
          isInWatchlist={rightWatchlisted}
          onToggleWatchlist={onToggleWatchlist}
        />
      ) : (
        <View style={{ width: cardWidth }} />
      )}
    </View>
  );
});

export default function SearchCategoryScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const params = useLocalSearchParams<{ id?: string; title?: string }>();
  const { watchlistIds, toggleWatchlist } = useLibrary();

  const category = findSearchCategory(params.id);
  const screenTitle = category?.title ?? params.title ?? 'Категория';

  const [items, setItems] = useState<YaniAnimeCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const scrollY = useSharedValue(0);

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  const cardWidth = Math.floor(
    (screenWidth - Layout.screenGutter * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS,
  );
  const cardHeight = Math.round(cardWidth * 1.5);
  const pairHeight = cardHeight + 8 + CARD_META_HEIGHT + PAIR_ROW_BOTTOM_GAP;

  useEffect(() => {
    if (!category) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    void fetchAnimeByQuery(category.queryParams, 24, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        const filtered = applyAdultFilter(data);
        setItems(filtered);
        setLoading(false);
        const topPosters = filtered
          .slice(0, 10)
          .map((x) => getBestPosterUrl(x.poster))
          .filter(Boolean);
        if (topPosters.length > 0) {
          void Image.prefetch(topPosters, 'memory-disk').catch(() => {});
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Не удалось загрузить подборку');
        setLoading(false);
      });

    return () => controller.abort();
  }, [category]);

  const rows = useMemo<CategoryPairRow[]>(() => {
    const out: CategoryPairRow[] = [];
    for (let i = 0; i < items.length; i += 2) {
      const left = items[i];
      const right = items[i + 1];
      out.push({
        id: `${left.anime_id}-${right?.anime_id ?? 'end'}`,
        left,
        right,
      });
    }
    return out;
  }, [items]);

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const prefetchedRef = useRef(new Set<string>());
  const viewabilityConfigRef = useRef({ itemVisiblePercentThreshold: 10 });
  const handleViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
      if (!viewableItems.length) return;
      let maxIdx = 0;
      for (const v of viewableItems) {
        if (typeof v.index === 'number' && v.index > maxIdx) maxIdx = v.index;
      }
      const list = rowsRef.current;
      const urls: string[] = [];
      for (let i = maxIdx + 1; i <= Math.min(list.length - 1, maxIdx + 6); i++) {
        const row = list[i];
        if (!row) continue;
        for (const card of [row.left, row.right]) {
          if (!card) continue;
          const uri = getBestPosterUrl(card.poster);
          if (uri && !prefetchedRef.current.has(uri)) {
            prefetchedRef.current.add(uri);
            urls.push(uri);
          }
        }
      }
      if (urls.length > 0) {
        void Image.prefetch(urls, 'memory-disk').catch(() => {});
      }
    },
  ).current;

  const keyExtractor = useCallback((row: CategoryPairRow) => row.id, []);

  const getItemLayout = useCallback(
    (_: ArrayLike<CategoryPairRow> | null | undefined, index: number) => ({
      length: pairHeight,
      offset: pairHeight * index,
      index,
    }),
    [pairHeight],
  );

  const renderRow = useCallback(
    ({ item }: { item: CategoryPairRow }) => (
      <CategoryPairRowView
        left={item.left}
        right={item.right}
        cardWidth={cardWidth}
        cardHeight={cardHeight}
        leftWatchlisted={Boolean(watchlistIds[item.left.anime_id])}
        rightWatchlisted={Boolean(item.right && watchlistIds[item.right.anime_id])}
        onToggleWatchlist={toggleWatchlist}
      />
    ),
    [cardHeight, cardWidth, toggleWatchlist, watchlistIds],
  );

  const listHeader = useMemo(
    () => <FadingScrollTitle title={screenTitle} scrollY={scrollY} />,
    [screenTitle, scrollY],
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />
      <Stack.Screen options={{ title: '' }} />

      {loading ? (
        <View style={[styles.content, { paddingTop: insets.top + 54 }]}>
          <FadingScrollTitle title={screenTitle} scrollY={scrollY} />
          <ListSkeleton variant="grid" inline />
        </View>
      ) : error ? (
        <EmptyState
          title="Ошибка загрузки"
          description={error}
          systemImage="wifi.exclamationmark"
        />
      ) : items.length === 0 ? (
        <EmptyState
          title="Пока пусто"
          description="В этой категории не нашлось доступных тайтлов."
        />
      ) : (
        <Animated.FlatList
          data={rows}
          keyExtractor={keyExtractor}
          getItemLayout={getItemLayout}
          renderItem={renderRow}
          ListHeaderComponent={listHeader}
          onScroll={onVerticalScroll}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          viewabilityConfig={viewabilityConfigRef.current}
          onViewableItemsChanged={handleViewableItemsChanged}
          initialNumToRender={4}
          maxToRenderPerBatch={2}
          updateCellsBatchingPeriod={16}
          windowSize={9}
          contentContainerStyle={[
            styles.content,
            {
              paddingTop: insets.top + 54,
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
  content: {
    flexGrow: 1,
    paddingHorizontal: Layout.screenGutter,
  },
  pairRow: {
    flexDirection: 'row',
    gap: GRID_GAP,
    marginBottom: PAIR_ROW_BOTTOM_GAP,
  },
  card: {
    gap: 8,
  },
  cardPressed: {
    opacity: 0.78,
  },
  metaCol: {
    height: CARD_META_HEIGHT,
    gap: 3,
  },
  cardTitle: {
    fontWeight: '600',
    lineHeight: 18,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  genreText: {
    flexShrink: 1,
  },
});
