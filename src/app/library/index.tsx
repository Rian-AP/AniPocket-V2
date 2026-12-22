import { Image } from 'expo-image';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, { useAnimatedScrollHandler } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { prefetchAnimePage } from '@/api/yani';
import { ThemedText } from '@/components/themed-text';
import { AnimeCardContextMenu } from '@/components/ui/anime-card-context-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { ListSkeleton } from '@/components/ui/list-skeleton';
import { PosterImage } from '@/components/ui/poster-image';
import { RatingBadge } from '@/components/ui/rating-badge';
import { libraryScrollY } from '@/components/ui/tab-header-title';
import { TabPageContainer } from '@/components/ui/tab-page-container';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  type LibraryAnimeItem,
  type LibraryFilter,
  useLibrary,
  YUMMY_LIST_BY_ID,
  YUMMY_LISTS,
  type YummyListId,
} from '@/utils/library-store';
import { useNetworkStatus } from '@/utils/network-status';
import { openAnimeDetail } from '@/utils/open-anime';

const GRID_GAP = 14;
const HEADER_HEIGHT = 68; // marginTop 30 + lineHeight 26 + marginBottom 12
const HEADER_FIRST_HEIGHT = 54; // marginTop 16 + lineHeight 26 + marginBottom 12
const CARD_META_HEIGHT = 56; // fixed 2-line title + genre/rating row for exact O(1) getItemLayout
const PAIR_ROW_BOTTOM_GAP = 22;
const BADGE_SCRIM_GRADIENT =
  'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.62) 100%)';

type FilterChipDef = {
  id: LibraryFilter;
  label: string;
  count: number;
};

type LibraryListRow =
  | {
      type: 'header';
      id: string;
      title: string;
      count: number;
      filterId: LibraryFilter;
      isFirst: boolean;
    }
  | {
      type: 'pair';
      id: string;
      left: LibraryAnimeItem;
      right?: LibraryAnimeItem;
      showStatusBadge: boolean;
    };

type LibraryCardProps = {
  item: LibraryAnimeItem;
  cardWidth: number;
  cardHeight: number;
  showStatusBadge: boolean;
  onSelectList: (item: LibraryAnimeItem, listId: YummyListId) => void;
  onToggleFav: (item: LibraryAnimeItem) => void;
  onRemove: (animeId: number) => void;
};

const LibraryPosterCard = memo(function LibraryPosterCard({
  item,
  cardWidth,
  cardHeight,
  showStatusBadge,
  onSelectList,
  onToggleFav,
  onRemove,
}: LibraryCardProps) {
  const listMeta = item.listId !== null ? YUMMY_LIST_BY_ID[item.listId] : null;
  const previewSubtitle = [
    listMeta?.title,
    item.genre,
    item.year ? String(item.year) : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  const handlePressIn = useCallback(() => {
    prefetchAnimePage(item.anime_id);
  }, [item.anime_id]);

  const handleOpen = useCallback(() => {
    openAnimeDetail('library', {
      id: item.anime_id,
      title: item.title,
      poster: item.posterUri,
    });
  }, [item.anime_id, item.posterUri, item.title]);

  const handleSelectList = useCallback(
    (listId: YummyListId) => {
      onSelectList(item, listId);
    },
    [item, onSelectList],
  );

  const handleToggleFav = useCallback(() => {
    onToggleFav(item);
  }, [item, onToggleFav]);

  const handleRemove = useCallback(() => {
    onRemove(item.anime_id);
  }, [item.anime_id, onRemove]);

  return (
    <View style={[{ width: cardWidth }, styles.card]}>
      <AnimeCardContextMenu
        animeId={item.anime_id}
        animeUrl={item.anime_url}
        title={item.title}
        subtitle={previewSubtitle}
        posterUri={item.posterUri}
        width={cardWidth}
        height={cardHeight}
        isInWatchlist
        currentListId={item.listId}
        isFav={item.isFav}
        onOpen={handleOpen}
        onSelectList={handleSelectList}
        onToggleFav={handleToggleFav}
        onRemoveFromLibrary={handleRemove}>
        <PosterImage uri={item.posterUri} width={cardWidth} height={cardHeight} transition={0}>
          {item.isFav && (
            <View pointerEvents="none" style={styles.favBadge}>
              <SymbolView name="heart.fill" size={12} tintColor="#FF375F" />
            </View>
          )}
          {showStatusBadge && listMeta && (
            <>
              <View
                pointerEvents="none"
                style={[styles.bottomScrim, { backgroundImage: BADGE_SCRIM_GRADIENT }]}
              />
              <View pointerEvents="none" style={styles.statusBadge}>
                <ThemedText
                  type="caption2"
                  numberOfLines={1}
                  style={styles.statusBadgeText}>
                  {listMeta.shortTitle}
                </ThemedText>
              </View>
            </>
          )}
        </PosterImage>
      </AnimeCardContextMenu>

      <Pressable
        onPressIn={handlePressIn}
        onPress={handleOpen}
        style={({ pressed }) => [styles.metaCol, pressed && styles.cardPressed]}>
        <ThemedText type="subheadline" numberOfLines={2} style={styles.cardTitle}>
          {item.title}
        </ThemedText>
        {(item.genre || item.rating) && (
          <View style={styles.subtitleRow}>
            {!!item.genre && (
              <ThemedText
                type="caption1"
                numberOfLines={1}
                themeColor="textSecondary"
                style={styles.genreText}>
                {item.genre}
              </ThemedText>
            )}
            {!!item.genre && !!item.rating && (
              <ThemedText type="caption1" themeColor="textSecondary">
                ·
              </ThemedText>
            )}
            <RatingBadge rating={item.rating} size="sm" />
          </View>
        )}
      </Pressable>
    </View>
  );
});

const LibrarySectionHeader = memo(function LibrarySectionHeader({
  title,
  count,
  filterId,
  isFirst,
  onSelectFilter,
}: {
  title: string;
  count: number;
  filterId: LibraryFilter;
  isFirst: boolean;
  onSelectFilter: (filterId: LibraryFilter) => void;
}) {
  const handlePress = useCallback(() => {
    onSelectFilter(filterId);
  }, [filterId, onSelectFilter]);

  return (
    <Pressable
      onPress={handlePress}
      style={({ pressed }) => [
        styles.sectionHeader,
        isFirst && styles.sectionHeaderFirst,
        pressed && styles.sectionHeaderPressed,
      ]}>
      <View style={styles.sectionHeaderLeft}>
        <ThemedText style={styles.sectionTitle}>{title}</ThemedText>
        <ThemedText type="subheadline" tabularNums style={styles.sectionCount}>
          {count}
        </ThemedText>
      </View>
      <SymbolView
        name="chevron.right"
        size={13}
        weight="semibold"
        tintColor="rgba(235, 235, 245, 0.45)"
      />
    </Pressable>
  );
});

const LibraryPairRow = memo(function LibraryPairRow({
  left,
  right,
  cardWidth,
  cardHeight,
  showStatusBadge,
  onSelectList,
  onToggleFav,
  onRemove,
}: {
  left: LibraryAnimeItem;
  right?: LibraryAnimeItem;
  cardWidth: number;
  cardHeight: number;
  showStatusBadge: boolean;
  onSelectList: (item: LibraryAnimeItem, listId: YummyListId) => void;
  onToggleFav: (item: LibraryAnimeItem) => void;
  onRemove: (animeId: number) => void;
}) {
  return (
    <View style={styles.pairRow}>
      <LibraryPosterCard
        item={left}
        cardWidth={cardWidth}
        cardHeight={cardHeight}
        showStatusBadge={showStatusBadge}
        onSelectList={onSelectList}
        onToggleFav={onToggleFav}
        onRemove={onRemove}
      />
      {right ? (
        <LibraryPosterCard
          item={right}
          cardWidth={cardWidth}
          cardHeight={cardHeight}
          showStatusBadge={showStatusBadge}
          onSelectList={onSelectList}
          onToggleFav={onToggleFav}
          onRemove={onRemove}
        />
      ) : (
        <View style={{ width: cardWidth }} />
      )}
    </View>
  );
});

function appendPairs(
  out: LibraryListRow[],
  prefix: string,
  list: LibraryAnimeItem[],
  showStatusBadge: boolean,
): void {
  for (let i = 0; i < list.length; i += 2) {
    const left = list[i];
    const right = list[i + 1];
    out.push({
      type: 'pair',
      id: `${prefix}-${left.anime_id}-${right?.anime_id ?? 'end'}`,
      left,
      right,
      showStatusBadge,
    });
  }
}

export default function LibraryScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const network = useNetworkStatus();

  const {
    items,
    syncing,
    syncedOnce,
    setListStatus,
    toggleFav,
    removeItem,
  } = useLibrary();

  const [activeFilter, setActiveFilter] = useState<LibraryFilter>('all');
  const listRef = useRef<FlatList<LibraryListRow>>(null);

  const handleChangeFilter = useCallback((nextFilter: LibraryFilter) => {
    startTransition(() => {
      setActiveFilter(nextFilter);
    });
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  const cardWidth = Math.floor((screenWidth - Layout.screenGutter * 2 - GRID_GAP) / 2);
  const cardHeight = Math.round(cardWidth * 1.5);

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      libraryScrollY.value = event.contentOffset.y;
    },
  });

  useEffect(() => {
    if (items.length === 0) {
      libraryScrollY.value = 0;
    }
  }, [items.length]);

  const filterChips = useMemo<FilterChipDef[]>(() => {
    const counts: Record<number, number> = {};
    let favCount = 0;
    for (const item of items) {
      if (item.listId !== null) {
        counts[item.listId] = (counts[item.listId] ?? 0) + 1;
      }
      if (item.isFav) favCount += 1;
    }

    const chips: FilterChipDef[] = [{ id: 'all', label: 'Все', count: items.length }];
    for (const list of YUMMY_LISTS) {
      const count = counts[list.id] ?? 0;
      if (count > 0 || activeFilter === list.id) {
        chips.push({ id: list.id, label: list.title, count });
      }
    }
    if (favCount > 0 || activeFilter === 'fav') {
      chips.push({ id: 'fav', label: 'Избранное', count: favCount });
    }
    return chips;
  }, [items, activeFilter]);

  /**
   * Virtualized row model:
   * - In "Все" mode: strictly grouped by YUMMY_LISTS priority order
   *   (Смотрю -> В планах -> Просмотрено -> Отложено -> Брошено -> Избранное без списка)
   *   so categories are never mixed together.
   * - In single-category mode: clean 2-column grid for that category only.
   */
  const listRows = useMemo<LibraryListRow[]>(() => {
    if (items.length === 0) return [];

    if (activeFilter !== 'all') {
      const filtered =
        activeFilter === 'fav'
          ? items.filter((x) => x.isFav)
          : items.filter((x) => x.listId === activeFilter);
      const rows: LibraryListRow[] = [];
      appendPairs(rows, `f-${String(activeFilter)}`, filtered, activeFilter === 'fav');
      return rows;
    }

    const byList = new Map<YummyListId, LibraryAnimeItem[]>();
    const favOnly: LibraryAnimeItem[] = [];
    for (const item of items) {
      if (item.listId !== null) {
        const bucket = byList.get(item.listId);
        if (bucket) {
          bucket.push(item);
        } else {
          byList.set(item.listId, [item]);
        }
      } else if (item.isFav) {
        favOnly.push(item);
      }
    }

    const rows: LibraryListRow[] = [];
    let sectionIndex = 0;

    for (const listMeta of YUMMY_LISTS) {
      const bucket = byList.get(listMeta.id);
      if (!bucket || bucket.length === 0) continue;
      rows.push({
        type: 'header',
        id: `hdr-${listMeta.id}`,
        title: listMeta.title,
        count: bucket.length,
        filterId: listMeta.id,
        isFirst: sectionIndex === 0,
      });
      appendPairs(rows, `sec-${listMeta.id}`, bucket, false);
      sectionIndex += 1;
    }

    if (favOnly.length > 0) {
      rows.push({
        type: 'header',
        id: 'hdr-fav',
        title: 'Избранное',
        count: favOnly.length,
        filterId: 'fav',
        isFirst: sectionIndex === 0,
      });
      appendPairs(rows, 'sec-fav', favOnly, false);
    }

    return rows;
  }, [activeFilter, items]);

  // If the current filter becomes empty while other items exist, gracefully return to "Все"
  useEffect(() => {
    if (activeFilter !== 'all' && items.length > 0 && listRows.length === 0) {
      setActiveFilter('all');
    }
  }, [activeFilter, items.length, listRows.length]);

  const handleSelectList = useCallback(
    (item: LibraryAnimeItem, listId: YummyListId) => {
      setListStatus(item, listId);
    },
    [setListStatus],
  );

  const handleToggleFav = useCallback(
    (item: LibraryAnimeItem) => {
      toggleFav(item);
    },
    [toggleFav],
  );

  const renderRow = useCallback(
    ({ item }: { item: LibraryListRow }) => {
      if (item.type === 'header') {
        return (
          <LibrarySectionHeader
            title={item.title}
            count={item.count}
            filterId={item.filterId}
            isFirst={item.isFirst}
            onSelectFilter={handleChangeFilter}
          />
        );
      }

      return (
        <LibraryPairRow
          left={item.left}
          right={item.right}
          cardWidth={cardWidth}
          cardHeight={cardHeight}
          showStatusBadge={item.showStatusBadge}
          onSelectList={handleSelectList}
          onToggleFav={handleToggleFav}
          onRemove={removeItem}
        />
      );
    },
    [cardHeight, cardWidth, handleChangeFilter, handleSelectList, handleToggleFav, removeItem],
  );

  const keyExtractor = useCallback((row: LibraryListRow) => row.id, []);

  // Precomputed exact pixel heights & offsets so FlatList skips all dynamic main-thread measurement
  const rowLayouts = useMemo(() => {
    const pairHeight = cardHeight + 8 + CARD_META_HEIGHT + PAIR_ROW_BOTTOM_GAP;
    const lengths: number[] = new Array(listRows.length);
    const offsets: number[] = new Array(listRows.length);
    let offset = 0;
    for (let i = 0; i < listRows.length; i++) {
      const row = listRows[i];
      const len =
        row.type === 'header'
          ? row.isFirst
            ? HEADER_FIRST_HEIGHT
            : HEADER_HEIGHT
          : pairHeight;
      lengths[i] = len;
      offsets[i] = offset;
      offset += len;
    }
    return { lengths, offsets };
  }, [cardHeight, listRows]);

  const getItemLayout = useCallback(
    (_: ArrayLike<LibraryListRow> | null | undefined, index: number) => ({
      length: rowLayouts.lengths[index] ?? cardHeight + 8 + CARD_META_HEIGHT + PAIR_ROW_BOTTOM_GAP,
      offset: rowLayouts.offsets[index] ?? 0,
      index,
    }),
    [cardHeight, rowLayouts],
  );

  // Lookahead poster prefetcher: warms the next 4 rows (~8 posters) into disk/RAM cache ahead of scroll
  const listRowsRef = useRef(listRows);
  listRowsRef.current = listRows;
  const prefetchedPostersRef = useRef(new Set<string>());
  const viewabilityConfigRef = useRef({ itemVisiblePercentThreshold: 10 });
  // Eagerly warm the top 12 visible posters whenever the active list/filter changes
  useEffect(() => {
    if (listRows.length === 0) return;
    const initialUrls: string[] = [];
    for (const row of listRows) {
      if (row.type !== 'pair') continue;
      for (const poster of [row.left.posterUri, row.right?.posterUri]) {
        if (poster && !prefetchedPostersRef.current.has(poster)) {
          prefetchedPostersRef.current.add(poster);
          initialUrls.push(poster);
        }
      }
      if (initialUrls.length >= 12) break;
    }
    if (initialUrls.length > 0) {
      void Image.prefetch(initialUrls, 'memory-disk').catch(() => {});
    }
  }, [listRows]);

  const handleViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
      if (!viewableItems.length) return;
      let maxIdx = 0;
      for (const v of viewableItems) {
        if (typeof v.index === 'number' && v.index > maxIdx) {
          maxIdx = v.index;
        }
      }
      const rows = listRowsRef.current;
      const toPrefetch: string[] = [];
      for (let i = maxIdx + 1; i <= Math.min(rows.length - 1, maxIdx + 6); i++) {
        const row = rows[i];
        if (!row || row.type !== 'pair') continue;
        for (const poster of [row.left.posterUri, row.right?.posterUri]) {
          if (poster && !prefetchedPostersRef.current.has(poster)) {
            prefetchedPostersRef.current.add(poster);
            toPrefetch.push(poster);
          }
        }
      }
      if (toPrefetch.length > 0) {
        void Image.prefetch(toPrefetch, 'memory-disk').catch(() => {});
      }
    },
  ).current;

  const listHeader = useMemo(() => {
    if (filterChips.length <= 1) return undefined;
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={[styles.chipsScroll, activeFilter !== 'all' && styles.chipsScrollCategory]}
        contentContainerStyle={styles.chipsContent}>
        {filterChips.map((chip) => {
          const active = chip.id === activeFilter;
          return (
            <Pressable
              key={String(chip.id)}
              onPress={() => handleChangeFilter(chip.id)}
              style={({ pressed }) => [
                styles.chip,
                active ? styles.chipActive : styles.chipIdle,
                pressed && styles.chipPressed,
              ]}>
              <ThemedText
                type="footnote"
                tabularNums
                style={[styles.chipLabel, active && styles.chipLabelActive]}>
                {chip.label} {chip.count}
              </ThemedText>
            </Pressable>
          );
        })}
      </ScrollView>
    );
  }, [activeFilter, filterChips, handleChangeFilter]);

  if (network.isOffline) {
    return (
      <View style={[styles.root, { backgroundColor: theme.background }]}>
        <StatusBar style="light" />
        <EmptyState
          title={network.manualOfflineMode && network.isConnected ? 'Оффлайн-режим' : 'Нет подключения'}
          description="Без интернета доступны только скачанные серии во вкладке «Загрузки» и настройки."
          systemImage={network.manualOfflineMode && network.isConnected ? 'airplane' : 'wifi.slash'}
          actionLabel="Открыть загрузки"
          onAction={() => router.navigate('/downloads')}
        />
      </View>
    );
  }

  if (items.length === 0 && syncing && !syncedOnce) {
    return (
      <View style={[styles.loadingRoot, { backgroundColor: theme.background }]}>
        <StatusBar style="light" />
        <ListSkeleton variant="grid" />
      </View>
    );
  }

  if (items.length === 0) {
    return (
      <TabPageContainer
        title="Медиатека"
        scrollY={libraryScrollY}
        emptyState={{
          title: 'В медиатеке ничего нет',
          description: 'Здесь появятся добавленные вами аниме, списки и история просмотра.',
        }}
      />
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />

      <Animated.FlatList
        ref={listRef}
        data={listRows}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        onScroll={onVerticalScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentInsetAdjustmentBehavior="never"
        ListHeaderComponent={listHeader}
        renderItem={renderRow}
        viewabilityConfig={viewabilityConfigRef.current}
        onViewableItemsChanged={handleViewableItemsChanged}
        initialNumToRender={4}
        maxToRenderPerBatch={2}
        updateCellsBatchingPeriod={16}
        windowSize={9}
        contentContainerStyle={[
          styles.gridContent,
          {
            paddingTop: insets.top + 58,
            paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  loadingRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridContent: {
    paddingHorizontal: Layout.screenGutter,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 30,
    marginBottom: 12,
  },
  sectionHeaderFirst: {
    marginTop: 16,
  },
  sectionHeaderPressed: {
    opacity: 0.7,
  },
  sectionHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: '700',
    letterSpacing: -0.35,
    color: '#FFFFFF',
  },
  sectionCount: {
    color: 'rgba(235, 235, 245, 0.5)',
    fontWeight: '600',
  },
  pairRow: {
    flexDirection: 'row',
    gap: GRID_GAP,
    marginBottom: PAIR_ROW_BOTTOM_GAP,
  },
  chipsScroll: {
    marginHorizontal: -Layout.screenGutter,
    marginBottom: 6,
  },
  chipsScrollCategory: {
    marginBottom: 20,
  },
  chipsContent: {
    paddingHorizontal: Layout.screenGutter,
    gap: 8,
  },
  chip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipIdle: {
    backgroundColor: '#1C1C1E',
  },
  chipActive: {
    backgroundColor: '#FFFFFF',
  },
  chipPressed: {
    opacity: 0.72,
  },
  chipLabel: {
    fontWeight: '600',
    color: 'rgba(235, 235, 245, 0.85)',
  },
  chipLabelActive: {
    color: '#000000',
  },
  card: {
    gap: 8,
  },
  cardPressed: {
    opacity: 0.78,
  },
  favBadge: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(20, 20, 24, 0.72)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  bottomScrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 58,
  },
  statusBadge: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    backgroundColor: 'rgba(20, 20, 24, 0.76)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  statusBadgeText: {
    color: '#FFFFFF',
    fontWeight: '600',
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
