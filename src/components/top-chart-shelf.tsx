import { memo, useCallback } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { getBestPosterUrl, prefetchAnimePage, type YaniAnimeCard } from '@/api/yani';
import { ThemedText } from '@/components/themed-text';
import { AnimeCardContextMenu } from '@/components/ui/anime-card-context-menu';
import { PosterImage } from '@/components/ui/poster-image';
import { RatingBadge } from '@/components/ui/rating-badge';
import { ShelfHeader } from '@/components/ui/shelf-header';
import { Layout } from '@/constants/theme';
import type { LibraryAnimeInput } from '@/utils/library-store';

type TopChartShelfProps = {
  items: YaniAnimeCard[];
  watchlistIds?: Record<number, boolean>;
  onToggleWatchlist?: (item: LibraryAnimeInput) => void;
  onPressItem?: (item: YaniAnimeCard) => void;
  onPressHeader?: () => void;
};

const ShelfSeparator = () => <View style={styles.separator} />;

/**
 * Apple TV iOS Top-10 Charts shelf using unified PosterImage, ShelfHeader, and RatingBadge.
 */
export const TopChartShelf = memo(function TopChartShelf({
  items,
  watchlistIds,
  onToggleWatchlist,
  onPressItem,
  onPressHeader,
}: TopChartShelfProps) {
  const renderItem = useCallback(
    ({ item, index }: { item: YaniAnimeCard; index: number }) => {
      const rank = index + 1;
      const primaryGenre = item.genres?.[0]?.title;
      const hasRating = (item.rating?.average ?? 0) > 0;
      const posterUri = getBestPosterUrl(item.poster);
      const previewSubtitle = [
        primaryGenre,
        hasRating ? `★ ${item.rating.average.toFixed(1)}` : undefined,
      ]
        .filter(Boolean)
        .join(' · ');

      return (
        <View style={styles.card}>
          <AnimeCardContextMenu
            animeId={item.anime_id}
            animeUrl={item.anime_url}
            title={item.title}
            subtitle={previewSubtitle}
            posterUri={posterUri}
            isInWatchlist={Boolean(watchlistIds?.[item.anime_id])}
            onOpen={() => onPressItem?.(item)}
            onToggleWatchlist={() =>
              onToggleWatchlist?.({
                anime_id: item.anime_id,
                anime_url: item.anime_url,
                title: item.title,
                posterUri,
                genre: primaryGenre,
                year: item.year,
                rating: hasRating ? item.rating.average : undefined,
                typeName: item.type?.shortname || item.type?.name,
              })
            }>
            <PosterImage
              uri={posterUri}
              width={Layout.posterCardWidth}
              height={Layout.posterCardHeight}
            />
          </AnimeCardContextMenu>

          <Pressable
            onPressIn={() => prefetchAnimePage(item.anime_id)}
            onPress={() => onPressItem?.(item)}
            style={({ pressed }) => [styles.rankRow, pressed && styles.cardPressed]}>
            <ThemedText
              tabularNums
              style={[styles.rankNumber, rank >= 10 && styles.rankNumberDouble]}>
              {rank}
            </ThemedText>

            <View style={styles.metaCol}>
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
            </View>
          </Pressable>
        </View>
      );
    },
    [onPressItem, onToggleWatchlist, watchlistIds],
  );

  const keyExtractor = useCallback((item: YaniAnimeCard) => `top-${item.anime_id}`, []);
  const getItemLayout = useCallback(
    (_: ArrayLike<YaniAnimeCard> | null | undefined, index: number) => ({
      length: Layout.posterCardWidth + Layout.cardGap,
      offset: (Layout.posterCardWidth + Layout.cardGap) * index,
      index,
    }),
    [],
  );

  if (!items.length) return null;

  return (
    <View style={styles.section}>
      <ShelfHeader
        title="Топ-100 аниме"
        subtitle="Самые высокооценённые тайтлы"
        onPress={onPressHeader}
      />

      <FlatList
        data={items}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        horizontal
        initialNumToRender={4}
        maxToRenderPerBatch={3}
        updateCellsBatchingPeriod={16}
        windowSize={5}
        showsHorizontalScrollIndicator={false}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        ItemSeparatorComponent={ShelfSeparator}
        renderItem={renderItem}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  section: {
    marginTop: 4,
    gap: 12,
  },
  list: {
    overflow: 'visible',
  },
  listContent: {
    paddingHorizontal: Layout.screenGutter,
  },
  separator: {
    width: Layout.cardGap,
  },
  card: {
    width: Layout.posterCardWidth,
    gap: 9,
  },
  cardPressed: {
    opacity: 0.78,
  },
  rankRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  rankNumber: {
    fontSize: 34,
    lineHeight: 36,
    fontWeight: '800',
    letterSpacing: -1,
    color: 'rgba(255, 255, 255, 0.92)',
    minWidth: 22,
  },
  rankNumberDouble: {
    letterSpacing: -2,
    minWidth: 36,
  },
  metaCol: {
    flex: 1,
    gap: 3,
    paddingTop: 1,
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
