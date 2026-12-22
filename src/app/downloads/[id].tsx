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
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { memo, useCallback, useMemo, useState } from 'react';
import { Alert, Platform, Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { YaniAnimeVideo } from '@/api/yani';
import { AppleTVVideoPlayer } from '@/components/apple-tv-video-player';
import { ThemedText } from '@/components/themed-text';
import { NativeProgressBar } from '@/components/ui/native-progress-bar';
import { EmptyState } from '@/components/ui/empty-state';
import { FadingScrollTitle } from '@/components/ui/fading-scroll-title';
import { GroupedRow, GroupedSection } from '@/components/ui/grouped-list';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  type DownloadedEpisode,
  formatBytes,
  removeAnimeDownloads,
  removeDownload,
  useDownloads,
} from '@/utils/downloads-store';
import { usePreferredQuality } from '@/utils/playback-preferences';
import {
  getProgressRatio,
  getResumeTimeSeconds,
  toggleManualEpisodeWatched,
  useAnimeWatchProgress,
  type WatchHistoryEntry,
} from '@/utils/watch-history-store';

const CARD_SCRIM =
  'linear-gradient(180deg, rgba(0,0,0,0.05) 0%, rgba(18,18,20,0.52) 48%, rgba(28,28,30,0.96) 72%, #1C1C1E 100%)';

function pluralEpisodes(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${n} серий`;
  if (mod10 === 1) return `${n} серия`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} серии`;
  return `${n} серий`;
}

function formatFooterLabel(
  ep: DownloadedEpisode,
  progressEntry: WatchHistoryEntry | undefined,
  isWatched: boolean,
): string {
  if (isWatched) return 'Просмотрено';
  const resumeSec = getResumeTimeSeconds(progressEntry);
  if (progressEntry && progressEntry.duration > 0 && progressEntry.currentTime > 0) {
    const remainingMin = Math.max(
      1,
      Math.ceil(Math.max(0, progressEntry.duration - progressEntry.currentTime) / 60),
    );
    return `Осталось ${remainingMin} мин`;
  }
  if (resumeSec >= 10) {
    const mins = Math.floor(resumeSec / 60);
    const secs = Math.floor(resumeSec % 60);
    return `С ${mins}:${secs < 10 ? `0${secs}` : secs}`;
  }
  if (ep.duration >= 60) {
    return `${Math.round(ep.duration / 60)} мин`;
  }
  return 'Смотреть оффлайн';
}

/**
 * Unified Apple TV episode card — exact same visual design as HistoryCard & AnimeDetail EpisodeCard.
 */
const DownloadedEpisodeCard = memo(function DownloadedEpisodeCard({
  ep,
  progressEntry,
  isWatched,
  onPlay,
  onToggleWatched,
  onDelete,
}: {
  ep: DownloadedEpisode;
  progressEntry?: WatchHistoryEntry;
  isWatched: boolean;
  onPlay: (ep: DownloadedEpisode) => void;
  onToggleWatched: (ep: DownloadedEpisode) => void;
  onDelete: (ep: DownloadedEpisode) => void;
}) {
  const epClean = ep.episodeNumber.trim();
  const isNumeric = /^\d+(?:\.\d+)?$/.test(epClean);
  const kicker = isNumeric ? `СЕРИЯ ${epClean}` : epClean.toUpperCase();
  const heading = isNumeric ? `${epClean} серия` : epClean;
  const artUri = ep.localPreviewUri || ep.previewUri || ep.localPosterUri || ep.posterUri;
  const hasPreview = Boolean(ep.localPreviewUri || ep.previewUri);
  const progress = getProgressRatio(progressEntry);
  const showProgressBar = !isWatched && progress > 0.01;
  const subtitle = [
    ep.dubbing,
    ep.qualityLabel,
    formatBytes(ep.totalBytes || ep.bytesDownloaded),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={styles.card}>
      <Pressable
        onPress={() => onPlay(ep)}
        style={({ pressed }) => [styles.cardTouch, pressed && styles.pressed]}>
        <Image
          source={artUri ? { uri: artUri } : undefined}
          style={hasPreview ? styles.previewArt : styles.fullArt}
          contentFit="cover"
          contentPosition={hasPreview ? 'center' : 'top'}
          priority="high"
          transition={0}
          cachePolicy="memory-disk"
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
            {isWatched && (
              <View style={styles.watchedPill}>
                <SymbolView name="checkmark.circle.fill" size={11} tintColor="#30D158" />
                <ThemedText style={styles.watchedPillText}>Просмотрено</ThemedText>
              </View>
            )}
          </View>

          <ThemedText numberOfLines={1} style={styles.title}>
            {heading}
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
                {formatFooterLabel(ep, progressEntry, isWatched)}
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
              label={getResumeTimeSeconds(progressEntry) > 0 ? 'Продолжить' : 'Смотреть'}
              systemImage="play.fill"
              onPress={() => onPlay(ep)}
            />
            <Button
              label={isWatched ? 'Отметить непросмотренной' : 'Отметить просмотренной'}
              systemImage={isWatched ? 'circle' : 'checkmark.circle'}
              onPress={() => onToggleWatched(ep)}
            />
            <Divider />
            <Button
              label="Удалить загрузку"
              systemImage="trash"
              role="destructive"
              onPress={() => onDelete(ep)}
            />
          </Menu>
        </Host>
      ) : null}
    </View>
  );
});

const EpisodeGap = () => <View style={styles.episodeGap} />;

export default function DownloadedAnimeEpisodesScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string }>();
  const animeId = Number(params.id ?? 0);
  const scrollY = useSharedValue(0);

  const { groupedByAnime } = useDownloads();
  const [preferredQuality] = usePreferredQuality();
  const { progressByEpisode, watchedMap } = useAnimeWatchProgress(animeId);
  const [activeVideo, setActiveVideo] = useState<YaniAnimeVideo | null>(null);

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  const group = useMemo(
    () => groupedByAnime.find((g) => g.animeId === animeId) ?? null,
    [animeId, groupedByAnime],
  );

  const allVideos = useMemo<YaniAnimeVideo[]>(() => {
    if (!group) return [];
    return group.episodes.map((ep) => ({
      ...ep.sourceVideo,
      video_id: ep.videoId,
      number: ep.episodeNumber,
      index: ep.episodeIndex,
      duration: ep.duration || ep.sourceVideo.duration,
    }));
  }, [group]);

  const handlePlayEpisode = useCallback((ep: DownloadedEpisode) => {
    setActiveVideo({
      ...ep.sourceVideo,
      video_id: ep.videoId,
      number: ep.episodeNumber,
      index: ep.episodeIndex,
      duration: ep.duration || ep.sourceVideo.duration,
    });
  }, []);

  const handleToggleWatched = useCallback(
    (ep: DownloadedEpisode) => {
      if (!group) return;
      toggleManualEpisodeWatched({
        animeId: group.animeId,
        animeUrl: group.animeUrl,
        animeTitle: group.animeTitle,
        posterUri: group.posterUri,
        previewUri: ep.localPreviewUri || ep.previewUri,
        episodeNumber: ep.episodeNumber,
        videoId: ep.videoId,
        dubbing: ep.dubbing,
        duration: ep.duration,
      });
    },
    [group],
  );

  const handleDeleteEpisode = useCallback((ep: DownloadedEpisode) => {
    Alert.alert(
      'Удалить серию?',
      `Удалить серию ${ep.episodeNumber} (${formatBytes(ep.totalBytes || ep.bytesDownloaded)}) с устройства?`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Удалить',
          style: 'destructive',
          onPress: () => removeDownload(ep.id),
        },
      ],
    );
  }, []);

  const handleDeleteAllForAnime = useCallback(() => {
    if (!group) return;
    Alert.alert(
      'Удалить все серии?',
      `Удалить ${pluralEpisodes(group.completedCount)} «${group.animeTitle}» (${formatBytes(group.totalBytes)})?`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Удалить',
          style: 'destructive',
          onPress: () => {
            removeAnimeDownloads(group.animeId);
            router.back();
          },
        },
      ],
    );
  }, [group]);

  const renderEpisodeItem = useCallback(
    ({ item: ep }: { item: DownloadedEpisode }) => {
      const epKey = ep.episodeNumber.trim();
      return (
        <DownloadedEpisodeCard
          ep={ep}
          progressEntry={progressByEpisode[epKey]}
          isWatched={Boolean(watchedMap[epKey])}
          onPlay={handlePlayEpisode}
          onToggleWatched={handleToggleWatched}
          onDelete={handleDeleteEpisode}
        />
      );
    },
    [handleDeleteEpisode, handlePlayEpisode, handleToggleWatched, progressByEpisode, watchedMap],
  );

  const keyExtractor = useCallback((ep: DownloadedEpisode) => ep.id, []);
  const getItemLayout = useCallback(
    (_: ArrayLike<DownloadedEpisode> | null | undefined, index: number) => ({
      length: 224 + 14,
      offset: (224 + 14) * index,
      index,
    }),
    [],
  );

  if (!group) {
    return (
      <View style={[styles.root, { backgroundColor: theme.background }]}>
        <StatusBar style="light" />
        <Stack.Screen options={{ title: '', headerLargeTitleEnabled: false }} />
        <EmptyState
          title="Серии удалены"
          description="Для этого аниме не осталось скачанных серий."
          systemImage="arrow.down.circle"
          actionLabel="Назад"
          onAction={() => router.back()}
        />
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />
      <Stack.Screen options={{ title: '', headerLargeTitleEnabled: false }} />

      <Animated.FlatList
        data={group.episodes}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        renderItem={renderEpisodeItem}
        ItemSeparatorComponent={EpisodeGap}
        ListHeaderComponent={
          <View style={styles.titleBlock}>
            <FadingScrollTitle title={group.animeTitle} scrollY={scrollY} />
            <ThemedText type="footnote" tabularNums themeColor="textSecondary">
              {pluralEpisodes(group.completedCount)} · {formatBytes(group.totalBytes)}
            </ThemedText>
          </View>
        }
        ListFooterComponent={
          <View style={styles.footerBlock}>
            <GroupedSection>
              <GroupedRow
                title="Удалить все серии этого аниме"
                tone="destructive"
                isLast
                onPress={handleDeleteAllForAnime}
              />
            </GroupedSection>
          </View>
        }
        onScroll={onVerticalScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentInsetAdjustmentBehavior="never"
        initialNumToRender={5}
        maxToRenderPerBatch={3}
        updateCellsBatchingPeriod={16}
        windowSize={9}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: insets.top + 52,
            paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          },
        ]}
      />

      <AppleTVVideoPlayer
        visible={Boolean(activeVideo)}
        animeId={group.animeId}
        animeUrl={group.animeUrl}
        animeTitle={group.animeTitle}
        posterUri={group.posterUri}
        preferredQuality={preferredQuality}
        activeVideo={activeVideo}
        allVideos={allVideos}
        onChangeVideo={setActiveVideo}
        onClose={() => setActiveVideo(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: Layout.screenGutter,
  },
  titleBlock: {
    gap: 4,
    marginBottom: 18,
  },
  episodeGap: {
    height: 14,
  },
  footerBlock: {
    marginTop: 18,
  },
  card: {
    width: '100%',
    height: 224,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#1C1C1E',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.1)',
    position: 'relative',
  },
  cardTouch: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  previewArt: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 162,
  },
  fullArt: {
    ...StyleSheet.absoluteFill,
  },
  body: {
    paddingHorizontal: 14,
    paddingBottom: 13,
    paddingTop: 8,
    gap: 2,
  },
  kickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  kicker: {
    fontWeight: '700',
    letterSpacing: 0.7,
    color: 'rgba(235, 235, 245, 0.72)',
  },
  watchedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  watchedPillText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    color: '#30D158',
  },
  title: {
    fontSize: 17,
    lineHeight: 21,
    fontWeight: '700',
    letterSpacing: -0.25,
    color: '#FFFFFF',
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 17,
    color: 'rgba(235, 235, 245, 0.65)',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 5,
  },
  playMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  duration: {
    color: 'rgba(255, 255, 255, 0.92)',
    fontWeight: '600',
  },
  moreHost: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 42,
    height: 34,
    zIndex: 5,
  },
  pressed: {
    opacity: 0.78,
  },
});
