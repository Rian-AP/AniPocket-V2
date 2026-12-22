import { memo, useCallback } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import { getBestPosterUrl, type YaniScheduleItem } from '@/api/yani';
import { MediaShelfCard } from '@/components/ui/media-shelf-card';
import { ShelfHeader } from '@/components/ui/shelf-header';
import { Layout } from '@/constants/theme';
import { formatUpcomingDate } from '@/utils/format-date';
import type { LibraryAnimeInput } from '@/utils/library-store';

type UpcomingEpisodesShelfProps = {
  items: YaniScheduleItem[];
  watchlistIds?: Record<number, boolean>;
  onToggleWatchlist?: (item: LibraryAnimeInput) => void;
  onPressItem?: (item: YaniScheduleItem) => void;
  onPressHeader?: () => void;
};

const ShelfSeparator = () => <View style={styles.separator} />;

function formatNextEpisodeSubtitle(aired: number, count: number): string {
  const nextEp = count > 0 ? Math.min(aired + 1, count) : aired + 1;
  if (count > 0) {
    return `${nextEp} из ${count} серий`;
  }
  return `${nextEp} серия`;
}

/**
 * Apple TV shelf for upcoming anime episode releases (`feed.schedule`).
 */
export const UpcomingEpisodesShelf = memo(function UpcomingEpisodesShelf({
  items,
  watchlistIds,
  onToggleWatchlist,
  onPressItem,
  onPressHeader,
}: UpcomingEpisodesShelfProps) {
  const renderItem = useCallback(
    ({ item }: { item: YaniScheduleItem }) => {
      const aired = item.episodes?.aired ?? 0;
      const count = item.episodes?.count ?? 0;
      const dateLabel = formatUpcomingDate(item.episodes?.next_date ?? 0);

      return (
        <MediaShelfCard
          animeId={item.anime_id}
          animeUrl={item.anime_url}
          posterUri={getBestPosterUrl(item.poster)}
          title={item.title}
          subtitle={formatNextEpisodeSubtitle(aired, count)}
          badgeIcon="clock.fill"
          badgeText={dateLabel}
          isInWatchlist={Boolean(watchlistIds?.[item.anime_id])}
          onToggleWatchlist={onToggleWatchlist}
          onPress={() => onPressItem?.(item)}
        />
      );
    },
    [onPressItem, onToggleWatchlist, watchlistIds],
  );

  const keyExtractor = useCallback((item: YaniScheduleItem) => `upcoming-${item.anime_id}`, []);
  const getItemLayout = useCallback(
    (_: ArrayLike<YaniScheduleItem> | null | undefined, index: number) => ({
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
        title="Ближайшие серии"
        subtitle="Расписание выхода новых серий"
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
    marginTop: Layout.shelfGap,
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
});
