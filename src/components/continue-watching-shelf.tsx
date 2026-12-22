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
import { SymbolView } from 'expo-symbols';
import { memo, useCallback, useEffect, useState } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, View } from 'react-native';

import {
  prefetchContinueEpisodePreviews,
  prewarmContinueWatchingEntry,
  useEpisodePreviewUrl,
} from '@/api/stream-extractor';
import { ThemedText } from '@/components/themed-text';
import { NativeProgressBar } from '@/components/ui/native-progress-bar';
import { ShelfHeader } from '@/components/ui/shelf-header';
import { Layout } from '@/constants/theme';
import { isAppOffline } from '@/utils/network-status';
import { getPlaybackPreferences } from '@/utils/playback-preferences';
import {
  getProgressRatio,
  toggleManualEpisodeWatched,
  updateWatchHistoryPreview,
  type WatchHistoryEntry,
} from '@/utils/watch-history-store';

const CARD_WIDTH = 252;
const CARD_HEIGHT = 216;
const PREVIEW_HEIGHT = Math.round((CARD_WIDTH * 9) / 16) + 12; // 154pt 16:9 top window (exact match with EpisodeCard)
const CARD_SCRIM =
  'linear-gradient(180deg, rgba(0,0,0,0.05) 0%, rgba(18,18,20,0.52) 48%, rgba(28,28,30,0.96) 72%, #1C1C1E 100%)';

function formatRemainingText(entry: WatchHistoryEntry): string {
  if (entry.watched) {
    return 'Следующая серия';
  }
  if (entry.duration > 0 && entry.currentTime > 0) {
    const remainingSec = Math.max(0, entry.duration - entry.currentTime);
    const remainingMin = Math.max(1, Math.ceil(remainingSec / 60));
    return `Осталось ${remainingMin} мин`;
  }
  if (entry.currentTime >= 10) {
    const mins = Math.floor(entry.currentTime / 60);
    const secs = Math.floor(entry.currentTime % 60);
    return `С ${mins}:${secs < 10 ? `0${secs}` : secs}`;
  }
  return 'Продолжить';
}

type ContinueCardProps = {
  item: WatchHistoryEntry;
  onPressPlay: (item: WatchHistoryEntry) => void;
  onOpenAnime: (item: WatchHistoryEntry) => void;
  onRemoveEpisode: (item: WatchHistoryEntry) => void;
  onDismiss: (item: WatchHistoryEntry) => void;
};

const ContinueWatchingCard = memo(function ContinueWatchingCard({
  item,
  onPressPlay,
  onOpenAnime,
  onRemoveEpisode,
  onDismiss,
}: ContinueCardProps) {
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
  const subtitle = item.dubbing || '';
  const progress = getProgressRatio(item);
  const showProgressBar = !item.watched && progress > 0.01;
  const footerText = formatRemainingText(item);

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
        onPress={() => onPressPlay(item)}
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
              <ThemedText type="caption1" tabularNums numberOfLines={1} style={styles.duration}>
                {footerText}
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
              label={item.watched ? 'Смотреть следующую' : 'Продолжить'}
              systemImage="play.fill"
              onPress={() => onPressPlay(item)}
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
              label="Удалить серию из истории"
              systemImage="trash"
              role="destructive"
              onPress={() => onRemoveEpisode(item)}
            />
            <Button
              label="Скрыть аниме с Главной"
              systemImage="eye.slash"
              onPress={() => onDismiss(item)}
            />
          </Menu>
        </Host>
      ) : null}
    </View>
  );
});

const ShelfSeparator = () => <View style={styles.separator} />;

type ContinueWatchingShelfProps = {
  items: WatchHistoryEntry[];
  onPressPlay: (item: WatchHistoryEntry) => void;
  onOpenAnime: (item: WatchHistoryEntry) => void;
  onRemoveEpisode: (item: WatchHistoryEntry) => void;
  onDismiss: (item: WatchHistoryEntry) => void;
  onPressHeader?: () => void;
};

export const ContinueWatchingShelf = memo(function ContinueWatchingShelf({
  items,
  onPressPlay,
  onOpenAnime,
  onRemoveEpisode,
  onDismiss,
  onPressHeader,
}: ContinueWatchingShelfProps) {
  useEffect(() => {
    if (items.length === 0 || isAppOffline()) return;
    const missing = items.filter((entry) => !entry.previewUri);
    if (missing.length === 0) return;
    prefetchContinueEpisodePreviews(missing);
  }, [items]);

  const renderItem = useCallback(
    ({ item }: { item: WatchHistoryEntry }) => (
      <ContinueWatchingCard
        item={item}
        onPressPlay={onPressPlay}
        onOpenAnime={onOpenAnime}
        onRemoveEpisode={onRemoveEpisode}
        onDismiss={onDismiss}
      />
    ),
    [onDismiss, onOpenAnime, onPressPlay, onRemoveEpisode],
  );

  const keyExtractor = useCallback((item: WatchHistoryEntry) => `continue-${item.key}`, []);
  const getItemLayout = useCallback(
    (_: ArrayLike<WatchHistoryEntry> | null | undefined, index: number) => ({
      length: CARD_WIDTH + 12,
      offset: (CARD_WIDTH + 12) * index,
      index,
    }),
    [],
  );

  if (!items.length) return null;

  return (
    <View style={styles.section}>
      <ShelfHeader title="Продолжить просмотр" onPress={onPressHeader} />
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
    marginBottom: Layout.shelfGap - 4,
    gap: 12,
  },
  list: {
    overflow: 'visible',
  },
  listContent: {
    paddingHorizontal: Layout.screenGutter,
  },
  separator: {
    width: 12,
  },
  card: {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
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
    height: PREVIEW_HEIGHT,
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
    maxWidth: CARD_WIDTH - 76,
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
