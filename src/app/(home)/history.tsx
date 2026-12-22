import {
  Button,
  Divider,
  Host,
  Image as SwiftImage,
  Menu,
} from '@expo/ui/swift-ui';
import {
  buttonStyle,
  frame,
  menuIndicator,
  menuStyle,
} from '@expo/ui/swift-ui/modifiers';
import { Image } from 'expo-image';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Platform, Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  prefetchContinueEpisodePreviews,
  prewarmContinueWatchingEntry,
  useEpisodePreviewUrl,
} from '@/api/stream-extractor';
import { ThemedText } from '@/components/themed-text';
import { NativeProgressBar } from '@/components/ui/native-progress-bar';
import { EmptyState } from '@/components/ui/empty-state';
import { ListSkeleton } from '@/components/ui/list-skeleton';
import { FadingScrollTitle } from '@/components/ui/fading-scroll-title';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatRecentDate } from '@/utils/format-date';
import { isAppOffline } from '@/utils/network-status';
import { openAnimeDetail } from '@/utils/open-anime';
import { getPlaybackPreferences } from '@/utils/playback-preferences';
import {
  getProgressRatio,
  toggleManualEpisodeWatched,
  updateWatchHistoryPreview,
  useFullWatchHistory,
  type WatchHistoryEntry,
} from '@/utils/watch-history-store';

const CARD_SCRIM =
  'linear-gradient(180deg, rgba(0,0,0,0.05) 0%, rgba(18,18,20,0.52) 48%, rgba(28,28,30,0.96) 72%, #1C1C1E 100%)';

function formatStatusLine(entry: WatchHistoryEntry): string {
  if (entry.watched) {
    return 'Просмотрено';
  }
  if (entry.duration > 0 && entry.currentTime > 0) {
    const remainingMin = Math.max(1, Math.ceil(Math.max(0, entry.duration - entry.currentTime) / 60));
    return `Осталось ${remainingMin} мин`;
  }
  if (entry.currentTime >= 10) {
    const mins = Math.floor(entry.currentTime / 60);
    const secs = Math.floor(entry.currentTime % 60);
    return `Остановлено на ${mins}:${secs < 10 ? `0${secs}` : secs}`;
  }
  return 'Продолжить';
}

const HistoryCard = memo(function HistoryCard({
  item,
  onPlay,
  onOpenAnime,
  onRemove,
}: {
  item: WatchHistoryEntry;
  onPlay: (entry: WatchHistoryEntry) => void;
  onOpenAnime: (entry: WatchHistoryEntry) => void;
  onRemove: (key: string) => void;
}) {
  const livePreviewUri = useEpisodePreviewUrl(item.animeId, item.episodeNumber, item.videoId);
  const [failedPreviewUri, setFailedPreviewUri] = useState<string | null>(null);

  const activePreviewUri =
    livePreviewUri && livePreviewUri !== failedPreviewUri
      ? livePreviewUri
      : item.previewUri && item.previewUri !== failedPreviewUri
        ? item.previewUri
        : undefined;

  useEffect(() => {
    if (!livePreviewUri || livePreviewUri === failedPreviewUri) return;
    if (!item.previewUri || failedPreviewUri === item.previewUri) {
      updateWatchHistoryPreview(
        item.animeId,
        item.episodeNumber,
        livePreviewUri,
        Boolean(failedPreviewUri),
      );
    }
  }, [failedPreviewUri, item.animeId, item.episodeNumber, item.previewUri, livePreviewUri]);

  const artUri = activePreviewUri || item.posterUri;
  const hasPreview = Boolean(activePreviewUri);
  const epClean = item.episodeNumber.trim();
  const isNumeric = /^\d+(?:\.\d+)?$/.test(epClean);
  const kicker = isNumeric ? `СЕРИЯ ${epClean}` : epClean.toUpperCase();
  const progress = getProgressRatio(item);
  const showProgressBar = !item.watched && progress > 0.01;
  const dateLabel = item.updatedAt > 0 ? formatRecentDate(item.updatedAt) : '';
  const subtitle = [item.dubbing, dateLabel].filter(Boolean).join(' · ');

  const handleImageError = useCallback(() => {
    if (!activePreviewUri) return;
    setFailedPreviewUri(activePreviewUri);
    if (!isAppOffline()) {
      prefetchContinueEpisodePreviews(
        [{ animeId: item.animeId, episodeNumber: item.episodeNumber, videoId: item.videoId }],
        true,
      );
    }
  }, [activePreviewUri, item.animeId, item.episodeNumber, item.videoId]);

  return (
    <View style={styles.card}>
      <Pressable
        onPressIn={() =>
          prewarmContinueWatchingEntry({
            animeId: item.animeId,
            videoId: item.videoId,
            episodeNumber: item.episodeNumber,
            watched: item.watched,
            preferredQuality: getPlaybackPreferences().globalQuality,
            resolveStream: true,
          })
        }
        onPress={() => onPlay(item)}
        style={({ pressed }) => [styles.cardTouch, pressed && styles.pressed]}>
        <Image
          source={artUri ? { uri: artUri } : undefined}
          style={hasPreview ? styles.previewArt : styles.fullArt}
          contentFit="cover"
          contentPosition={hasPreview ? 'center' : 'top'}
          priority="high"
          transition={0}
          cachePolicy="memory-disk"
          onError={handleImageError}
        />
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundImage: CARD_SCRIM }]}
        />

        <View style={styles.body}>
          <View style={styles.kickerRow}>
            <ThemedText type="caption2" style={styles.kicker}>
              {kicker}
            </ThemedText>
            {item.watched && (
              <View style={styles.watchedPill}>
                <SymbolView name="checkmark.circle.fill" size={11} tintColor="#30D158" />
                <ThemedText style={styles.watchedPillText}>Просмотрено</ThemedText>
              </View>
            )}
          </View>

          <ThemedText numberOfLines={1} style={styles.title}>
            {item.animeTitle || 'Аниме'}
          </ThemedText>

          {!!subtitle && (
            <ThemedText numberOfLines={1} style={styles.subtitle}>
              {subtitle}
            </ThemedText>
          )}

          {showProgressBar && <NativeProgressBar value={progress} />}

          <View style={styles.footer}>
            <View style={styles.playMeta}>
              <SymbolView name="play.fill" size={11} tintColor="#FFFFFF" />
              <ThemedText type="caption1" tabularNums style={styles.duration}>
                {formatStatusLine(item)}
              </ThemedText>
            </View>
          </View>
        </View>
      </Pressable>

      {Platform.OS === 'ios' ? (
        <Host style={styles.moreHost} colorScheme="dark" ignoreSafeArea="all">
          <Menu
            label={
              <SwiftImage
                systemName="ellipsis"
                size={16}
                color="rgba(235, 235, 245, 0.78)"
                modifiers={[frame({ width: 42, height: 34 })]}
              />
            }
            modifiers={[menuStyle('button'), buttonStyle('plain'), menuIndicator('hidden')]}>
            <Button
              label={item.watched ? 'Смотреть снова' : 'Продолжить'}
              systemImage={item.watched ? 'arrow.counterclockwise' : 'play.fill'}
              onPress={() => onPlay(item)}
            />
            <Button
              label="Перейти к аниме"
              systemImage="info.circle"
              onPress={() => onOpenAnime(item)}
            />
            <Button
              label={item.watched ? 'Отметить непросмотренной' : 'Отметить просмотренной'}
              systemImage={item.watched ? 'circle' : 'checkmark.circle'}
              onPress={() =>
                toggleManualEpisodeWatched({
                  animeId: item.animeId,
                  animeUrl: item.animeUrl,
                  animeTitle: item.animeTitle,
                  posterUri: item.posterUri,
                  previewUri: activePreviewUri,
                  videoId: item.videoId,
                  episodeNumber: item.episodeNumber,
                  dubbing: item.dubbing,
                  player: item.player,
                  duration: item.duration,
                })
              }
            />
            <Divider />
            <Button
              label="Удалить из истории"
              systemImage="trash"
              role="destructive"
              onPress={() => onRemove(item.key)}
            />
          </Menu>
        </Host>
      ) : null}
    </View>
  );
});

const CardGap = () => <View style={styles.cardGap} />;

export default function WatchHistoryScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const scrollY = useSharedValue(0);

  const { items, syncing, removeEntry, clearAll } = useFullWatchHistory();

  useEffect(() => {
    if (items.length === 0 || isAppOffline()) return;
    const missing = items.filter((entry) => !entry.previewUri).slice(0, 20);
    if (missing.length === 0) return;
    prefetchContinueEpisodePreviews(missing);
  }, [items]);

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  const handleClearAll = useCallback(() => {
    Alert.alert(
      'Очистить историю?',
      'Все сохранённые таймкоды и отметки просмотров будут удалены.',
      [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Очистить', style: 'destructive', onPress: clearAll },
      ],
    );
  }, [clearAll]);

  const handlePlay = useCallback((entry: WatchHistoryEntry) => {
    openAnimeDetail('home', {
      id: entry.animeId,
      title: entry.animeTitle,
      poster: entry.posterUri,
      autoplayVideoId: entry.videoId > 0 ? entry.videoId : undefined,
      autoplayEpisode: entry.episodeNumber,
    });
  }, []);

  const handleOpenAnime = useCallback((entry: WatchHistoryEntry) => {
    openAnimeDetail('home', {
      id: entry.animeId,
      title: entry.animeTitle,
      poster: entry.posterUri,
    });
  }, []);

  const renderItem = useCallback(
    ({ item }: { item: WatchHistoryEntry }) => (
      <HistoryCard
        item={item}
        onPlay={handlePlay}
        onOpenAnime={handleOpenAnime}
        onRemove={removeEntry}
      />
    ),
    [handleOpenAnime, handlePlay, removeEntry],
  );

  const keyExtractor = useCallback((item: WatchHistoryEntry) => item.key, []);

  const getItemLayout = useCallback(
    (_: ArrayLike<WatchHistoryEntry> | null | undefined, index: number) => ({
      length: 216 + 14,
      offset: (216 + 14) * index,
      index,
    }),
    [],
  );

  const listHeader = useMemo(
    () => (
      <FadingScrollTitle
        title="История просмотров"
        subtitle="Синхронизируется с YummyAnime"
        scrollY={scrollY}
      />
    ),
    [scrollY],
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />
      <Stack.Screen options={{ title: '', headerLargeTitleEnabled: false }}>
        {items.length > 0 && (
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Button icon="trash" onPress={handleClearAll} />
          </Stack.Toolbar>
        )}
      </Stack.Screen>

      {items.length === 0 && syncing ? (
        <ListSkeleton variant="cards" />
      ) : items.length === 0 ? (
        <EmptyState
          title="История пуста"
          description="Здесь появятся серии, которые вы начали смотреть или отметили просмотренными."
          systemImage="clock.arrow.circlepath"
        />
      ) : (
        <Animated.FlatList
          data={items}
          keyExtractor={keyExtractor}
          getItemLayout={getItemLayout}
          renderItem={renderItem}
          ItemSeparatorComponent={CardGap}
          ListHeaderComponent={listHeader}
          onScroll={onVerticalScroll}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          initialNumToRender={5}
          maxToRenderPerBatch={3}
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
  listContent: {
    paddingHorizontal: Layout.screenGutter,
  },
  cardGap: {
    height: 14,
  },
  card: {
    width: '100%',
    height: 216,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#1C1C1E',
    position: 'relative',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.1)',
  },
  cardTouch: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  pressed: {
    opacity: 0.74,
  },
  fullArt: {
    ...StyleSheet.absoluteFill,
  },
  previewArt: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 154,
  },
  body: {
    padding: 14,
    gap: 3,
  },
  kickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  kicker: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.3,
    color: 'rgba(235, 235, 245, 0.68)',
  },
  watchedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  watchedPillText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '600',
    color: '#30D158',
  },
  title: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 17,
    color: 'rgba(235, 235, 245, 0.66)',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  playMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    maxWidth: '80%',
  },
  duration: {
    color: 'rgba(255, 255, 255, 0.9)',
    fontWeight: '600',
  },
  moreHost: {
    position: 'absolute',
    right: 4,
    bottom: 6,
    width: 42,
    height: 34,
    zIndex: 3,
  },
});
