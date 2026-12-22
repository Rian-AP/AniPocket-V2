import { memo, useCallback } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import { getBestPosterUrl, type YaniFeedNewVideo } from '@/api/yani';
import { MediaShelfCard } from '@/components/ui/media-shelf-card';
import { ShelfHeader } from '@/components/ui/shelf-header';
import { Layout } from '@/constants/theme';
import { formatDubLabel, formatEpisodeBadge } from '@/utils/format-date';
import type { LibraryAnimeInput } from '@/utils/library-store';

type RecentEpisodesShelfProps = {
  items: YaniFeedNewVideo[];
  watchlistIds?: Record<number, boolean>;
  onToggleWatchlist?: (item: LibraryAnimeInput) => void;
  onPressItem?: (item: YaniFeedNewVideo) => void;
  onPressHeader?: () => void;
};

const ShelfSeparator = () => <View style={styles.separator} />;

/**
 * Apple TV shelf for recently added episodes & dubs (`feed.new_videos`).
 */
export const RecentEpisodesShelf = memo(function RecentEpisodesShelf({
  items,
  watchlistIds,
  onToggleWatchlist,
  onPressItem,
  onPressHeader,
}: RecentEpisodesShelfProps) {
  const renderItem = useCallback(
    ({ item }: { item: YaniFeedNewVideo }) => {
      const dub = formatDubLabel(item.dub_title);
      const badge = formatEpisodeBadge(item.ep_title);

      return (
        <MediaShelfCard
          animeId={item.anime_id}
          animeUrl={item.anime_url}
          posterUri={getBestPosterUrl(item.poster)}
          title={item.title}
          subtitle={dub || item.player_title}
          badgeIcon="play.fill"
          badgeText={badge}
          isInWatchlist={Boolean(watchlistIds?.[item.anime_id])}
          onToggleWatchlist={onToggleWatchlist}
          onPress={() => onPressItem?.(item)}
        />
      );
    },
    [onPressItem, onToggleWatchlist, watchlistIds],
  );

  const keyExtractor = useCallback((item: YaniFeedNewVideo) => `recent-${item.video_id}`, []);
  const getItemLayout = useCallback(
    (_: ArrayLike<YaniFeedNewVideo> | null | undefined, index: number) => ({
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
        title="Последнее добавленное"
        subtitle="Свежие серии и озвучки"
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
