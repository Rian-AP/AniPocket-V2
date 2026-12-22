import {
  Button,
  Divider,
  Host,
  Image as SwiftImage,
  Menu,
  Text as SwiftText,
} from '@expo/ui/swift-ui';
import {
  buttonStyle,
  disabled,
  frame,
  menuIndicator,
  menuStyle,
} from '@expo/ui/swift-ui/modifiers';
import { GlassView } from 'expo-glass-effect';
import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { type ComponentRef, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getAppleTVDownloadRingView } from '../../modules/local-hls-server';
import {
  Alert,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  estimateVideoMaxHeight,
  extractYouTubeVideoId,
  filterPlayableVideos,
  formatQualityBadge,
  getCachedResolvedStream,
  getCanonicalDubKey,
  getEpisodePreviewUrl,
  getMaxQualityHeight,
  isDirectStreamPlayer,
  openYouTubeVideoInApp,
  pickBestVideoForQuality,
  prefetchAnimeStreamsAndPreviews,
  prefetchPreviewsForEpisodeNumbers,
  resolveVideoStream,
  setPlaybackPriorityActive,
  subscribeEpisodePreviews,
  subscribeResolvedStreams,
} from '@/api/stream-extractor';
import {
  fetchAnimeDetail,
  fetchAnimeRecommendations,
  fetchAnimeTrailers,
  getBestPosterUrl,
  getCachedAnimeDetail,
  getSeasonLabel,
  normalizeIframeUrl,
  prefetchAnimePage,
  type YaniAnimeCard,
  type YaniAnimeDetail,
  type YaniAnimeTrailer,
  type YaniAnimeVideo,
  type YaniViewingOrderItem,
} from '@/api/yani';
import {
  AppleTVVideoPlayer,
  type PreferredQuality,
} from '@/components/apple-tv-video-player';
import { ThemedText } from '@/components/themed-text';
import { NativeProgressBar } from '@/components/ui/native-progress-bar';
import { AnimeCardContextMenu } from '@/components/ui/anime-card-context-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { PosterImage } from '@/components/ui/poster-image';
import { RatingBadge } from '@/components/ui/rating-badge';
import { ShelfHeader } from '@/components/ui/shelf-header';
import { BottomTabInset, Colors, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAppPreferences } from '@/utils/auth-storage';
import {
  buildOfflineAnimeDetail,
  cancelAnimeActiveDownloads,
  cancelDownload,
  type DownloadedEpisode,
  enqueueEpisodeDownload,
  enqueueSeasonDownload,
  formatBytes,
  pauseAnimeDownloads,
  pauseDownload,
  removeAnimeDownloads,
  removeDownload,
  resumeAnimeDownloads,
  resumeDownload,
  useAnimeDownloadsMap,
} from '@/utils/downloads-store';
import { formatDubLabel, formatUpcomingDate } from '@/utils/format-date';
import { isAppOffline, useNetworkStatus } from '@/utils/network-status';
import {
  type LibraryAnimeInput,
  useLibrary,
  YUMMY_LIST_BY_ID,
  YUMMY_LISTS,
} from '@/utils/library-store';
import { type AnimeTabScope, openAnimeDetail } from '@/utils/open-anime';
import {
  getAnimePlaybackChoice,
  getPlaybackPreferences,
  normalizeDubKey,
  savePreferredDubbing,
  usePreferredQuality,
} from '@/utils/playback-preferences';
import {
  getProgressRatio,
  getResumeTimeSeconds,
  type ManualWatchedInput,
  useAnimeWatchProgress,
  type WatchHistoryEntry,
} from '@/utils/watch-history-store';

const TOP_SCRIM_GRADIENT =
  'linear-gradient(180deg, rgba(0,0,0,0.52) 0%, rgba(0,0,0,0.18) 55%, rgba(0,0,0,0) 100%)';
const HERO_BOTTOM_SCRIM =
  'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.18) 28%, rgba(0,0,0,0.68) 64%, rgba(0,0,0,0.95) 86%, #000000 100%)';
const OVERSCROLL_BUFFER = 1000;
const EPISODE_CARD_SCRIM =
  'linear-gradient(180deg, rgba(0,0,0,0.05) 0%, rgba(18,18,20,0.52) 48%, rgba(28,28,30,0.96) 72%, #1C1C1E 100%)';
const TRAILER_CARD_SCRIM =
  'linear-gradient(180deg, rgba(0,0,0,0.08) 0%, rgba(0,0,0,0.45) 55%, rgba(0,0,0,0.88) 100%)';

const EPISODE_CARD_WIDTH = 252;
const EPISODE_CARD_HEIGHT = 216;
const EPISODE_PREVIEW_HEIGHT = Math.round((EPISODE_CARD_WIDTH * 9) / 16) + 12; // 154pt 16:9 top window
const TRAILER_CARD_WIDTH = 272;
const TRAILER_CARD_HEIGHT = 153; // Exact 16:9 (272 / 153 = 16/9)

type EpisodeGroup = {
  number: string;
  index: number;
  videos: YaniAnimeVideo[];
};

type DubbingOption = {
  /** Canonical normalized key merging cross-player naming variants (e.g. AniLibria.TV + AniLibria) */
  key: string;
  /** Representative raw dubbing label saved to preferences */
  name: string;
  /** Clean display label without redundant "Озвучка " prefix */
  cleanName: string;
  count: number;
  maxHeight: number;
  isSub: boolean;
};

type EpisodeAvailability = 'available' | 'missing_dubbing';

function normalizeDubName(video: YaniAnimeVideo): string {
  return video.data?.dubbing?.trim() || 'Оригинал';
}

function cleanPlayerName(player?: string): string {
  if (!player) return 'Плеер';
  return player.replace(/^Плеер\s+/i, '').trim() || player;
}

function estimateEpisodeMinutes(detail: YaniAnimeDetail | null, videos: YaniAnimeVideo[]): number {
  const sampleVideoDur = videos.find((v) => v.duration >= 60)?.duration ?? 0;
  if (sampleVideoDur > 0) {
    return Math.max(1, Math.round(sampleVideoDur / 60));
  }
  const raw = detail?.duration ?? 0;
  if (raw <= 0) return 0;
  const epCount = Math.max(detail?.episodes?.count ?? 0, detail?.episodes?.aired ?? 0, 1);
  // YummyAnime sometimes returns total duration in seconds (e.g. 89643 for 61 eps)
  if (raw > 360) {
    const perEp = Math.round(raw / epCount / 60);
    if (perEp >= 1 && perEp <= 240) return perEp;
    return Math.round(raw / 60);
  }
  return Math.round(raw);
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
}

function formatEpisodesCount(count: number, aired: number): string {
  if (count > 0 && aired > 0 && aired < count) {
    return `${aired} из ${count}`;
  }
  const n = count > 0 ? count : aired;
  if (n <= 0) return '';
  if (n === 1) return '1 серия';
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${n} серий`;
  if (mod10 === 1) return `${n} серия`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} серии`;
  return `${n} серий`;
}

type EpisodeCardProps = {
  group: EpisodeGroup;
  animeId: number;
  posterUri: string;
  previewUri?: string;
  activeDubKey: string | null;
  dubbingLabel: string;
  dubbingOptions: DubbingOption[];
  preferredQuality: PreferredQuality;
  autoSkipOpening: boolean;
  fallbackMinutes: number;
  progressEntry?: WatchHistoryEntry;
  downloadEntry?: DownloadedEpisode;
  isWatched: boolean;
  isCurrent: boolean;
  hasUnwatchedBefore: boolean;
  onPlay: (video: YaniAnimeVideo) => void;
  onPreResolve: (video: YaniAnimeVideo) => void;
  onSelectDubbingAndPlay: (dubKey: string, video: YaniAnimeVideo) => void;
  onUnavailablePress: (group: EpisodeGroup) => void;
  onToggleWatched: (group: EpisodeGroup, video: YaniAnimeVideo | undefined, previewUri?: string) => void;
  onMarkWatchedUpTo: (episodeNumber: string) => void;
  onDownloadEpisode: (group: EpisodeGroup, video: YaniAnimeVideo, dubVideos: YaniAnimeVideo[], previewUri?: string) => void;
  onShareEpisode: (episodeHeading: string) => void;
};

const EpisodeCard = memo(function EpisodeCard({
  group,
  posterUri,
  previewUri,
  activeDubKey,
  dubbingLabel,
  dubbingOptions,
  preferredQuality,
  autoSkipOpening,
  fallbackMinutes,
  progressEntry,
  downloadEntry,
  isWatched,
  isCurrent,
  hasUnwatchedBefore,
  onPlay,
  onPreResolve,
  onSelectDubbingAndPlay,
  onUnavailablePress,
  onToggleWatched,
  onMarkWatchedUpTo,
  onDownloadEpisode,
  onShareEpisode,
}: EpisodeCardProps) {
  const dubVideos = activeDubKey
    ? group.videos.filter((v) => getCanonicalDubKey(v) === activeDubKey)
    : group.videos;
  const exactVideo = pickBestVideoForQuality(dubVideos, preferredQuality);

  const availability: EpisodeAvailability = exactVideo ? 'available' : 'missing_dubbing';
  const isAvailable = availability === 'available';

  const displayVideo =
    exactVideo ?? pickBestVideoForQuality(group.videos, preferredQuality) ?? group.videos[0];
  const [failedPreviewUri, setFailedPreviewUri] = useState<string | null>(null);
  const candidatePreviewUri = previewUri || progressEntry?.previewUri;
  const activePreviewUri =
    candidatePreviewUri && candidatePreviewUri !== failedPreviewUri
      ? candidatePreviewUri
      : undefined;
  const cardArtUri = activePreviewUri || posterUri;
  const hasPreviewArt = Boolean(activePreviewUri);
  const progressRatio = getProgressRatio(progressEntry);
  const resumeSec = getResumeTimeSeconds(progressEntry);
  const showProgressBar = !isWatched && progressRatio > 0.01;
  const remainingMin =
    progressEntry && !isWatched && progressEntry.duration > 0 && progressEntry.currentTime > 0
      ? Math.max(1, Math.ceil(Math.max(0, progressEntry.duration - progressEntry.currentTime) / 60))
      : 0;

  const minutes =
    displayVideo.duration >= 60 ? Math.round(displayVideo.duration / 60) : fallbackMinutes;
  const qualityHeight = exactVideo ? estimateVideoMaxHeight(exactVideo) : 0;
  const qualityBadge = qualityHeight > 0 ? formatQualityBadge(qualityHeight) : undefined;
  const hasOpeningSkip =
    autoSkipOpening &&
    Boolean(dubVideos.some((v) => Boolean(v.skips?.opening)) || displayVideo.skips?.opening);
  const epNumClean = group.number.trim();
  const isNumeric = /^\d+$/.test(epNumClean);
  const kicker = isNumeric ? `СЕРИЯ ${epNumClean}` : epNumClean.toUpperCase();
  const heading = isNumeric ? `${epNumClean} серия` : epNumClean;

  // One best video per alternative dubbing available for this episode
  const otherDubEntries = (() => {
    const byDub = new Map<string, YaniAnimeVideo[]>();
    for (const v of group.videos) {
      const key = getCanonicalDubKey(v);
      if (key === activeDubKey) continue;
      const list = byDub.get(key) ?? [];
      list.push(v);
      byDub.set(key, list);
    }
    return Array.from(byDub.entries())
      .map(([key, vids]) => {
        const best = pickBestVideoForQuality(vids, preferredQuality) ?? vids[0];
        const rawDub = normalizeDubName(best);
        return {
          key,
          cleanDub: formatDubLabel(rawDub) || rawDub,
          video: best,
        };
      })
      .filter((entry) => Boolean(entry.video));
  })();

  let subtitle: string;
  if (availability === 'available') {
    subtitle = [
      dubbingLabel,
      qualityBadge,
      hasOpeningSkip ? 'Пропуск опенинга' : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
  } else {
    const shownDubs = otherDubEntries.slice(0, 2).map((d) => d.cleanDub);
    const more = otherDubEntries.length > 2 ? ` +${otherDubEntries.length - 2}` : '';
    subtitle = shownDubs.length > 0 ? `Есть в: ${shownDubs.join(', ')}${more}` : 'Недоступна';
  }

  const handleCardPress = () => {
    if (exactVideo) {
      onPlay(exactVideo);
    } else {
      onUnavailablePress(group);
    }
  };

  const cardContent = (
    <>
      <Image
        source={cardArtUri ? { uri: cardArtUri } : undefined}
        style={[
          hasPreviewArt ? styles.episodePreviewArt : styles.episodeArt,
          !isAvailable && styles.episodeArtDimmed,
        ]}
        contentFit="cover"
        contentPosition={hasPreviewArt ? 'center' : 'top'}
        transition={0}
        cachePolicy="memory-disk"
        onError={() => {
          if (activePreviewUri) {
            setFailedPreviewUri(activePreviewUri);
          }
        }}
      />
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundImage: EPISODE_CARD_SCRIM }]}
      />

      <View style={styles.episodeBody}>
        <View style={styles.episodeKickerRow}>
          <ThemedText
            type="caption2"
            style={[styles.episodeKicker, !isAvailable && styles.episodeTextMuted]}>
            {kicker}
          </ThemedText>
          {isWatched && (
            <View style={styles.watchedPill}>
              <SymbolView name="checkmark.circle.fill" size={11} tintColor="#30D158" />
              <ThemedText style={styles.watchedPillText}>Просмотрено</ThemedText>
            </View>
          )}
        </View>
        <ThemedText
          numberOfLines={1}
          style={[styles.episodeTitle, !isAvailable && styles.episodeTitleMuted]}>
          {heading}
        </ThemedText>
        <ThemedText
          numberOfLines={showProgressBar ? 1 : 2}
          style={[styles.episodeDesc, !isAvailable && styles.episodeTextMuted]}>
          {subtitle}
        </ThemedText>

        {showProgressBar && <NativeProgressBar value={progressRatio} />}

        <View style={styles.episodeFooter}>
          {isAvailable ? (
            <View style={styles.episodeFooterRow}>
              <View style={styles.episodePlayMeta}>
                <SymbolView name="play.fill" size={11} tintColor="#FFFFFF" />
                <ThemedText type="caption1" tabularNums style={styles.episodeDuration}>
                  {remainingMin > 0
                    ? `Осталось ${remainingMin} мин`
                    : resumeSec > 0
                      ? `С ${Math.floor(resumeSec / 60)}:${resumeSec % 60 < 10 ? `0${resumeSec % 60}` : resumeSec % 60}`
                      : minutes > 0
                        ? `${minutes} мин`
                        : qualityBadge || 'Смотреть'}
                </ThemedText>
              </View>
              {downloadEntry?.status === 'completed' && (
                <View style={styles.dlStatusPill}>
                  <SymbolView name="arrow.down.circle.fill" size={11} tintColor={Colors.dark.tint} />
                  <ThemedText tabularNums style={styles.dlStatusText}>
                    {formatBytes(downloadEntry.totalBytes || downloadEntry.bytesDownloaded)}
                  </ThemedText>
                </View>
              )}
              {(downloadEntry?.status === 'downloading' ||
                downloadEntry?.status === 'resolving' ||
                downloadEntry?.status === 'queued') && (
                <View style={styles.dlStatusPill}>
                  <SymbolView name="arrow.down.circle" size={11} tintColor={Colors.dark.tint} />
                  <ThemedText tabularNums style={styles.dlStatusTextActive}>
                    {downloadEntry.status === 'queued'
                      ? 'Очередь'
                      : downloadEntry.status === 'resolving'
                        ? 'Поиск…'
                        : `${Math.max(1, Math.round(downloadEntry.progress * 100))}%`}
                  </ThemedText>
                </View>
              )}
              {downloadEntry?.status === 'paused' && (
                <View style={styles.dlStatusPill}>
                  <SymbolView name="pause.circle" size={11} tintColor="rgba(235,235,245,0.65)" />
                  <ThemedText style={styles.dlStatusTextMuted}>Пауза</ThemedText>
                </View>
              )}
            </View>
          ) : (
            <View style={styles.episodeStatusBadge}>
              <ThemedText style={styles.episodeStatusBadgeText} numberOfLines={1}>
                НЕТ В ОЗВУЧКЕ
              </ThemedText>
            </View>
          )}
        </View>
      </View>
    </>
  );

  return (
    <View
      style={[
        styles.episodeCard,
        !isAvailable && styles.episodeCardUnavailable,
        isCurrent && isAvailable && styles.episodeCardCurrent,
      ]}>
      {isAvailable || Platform.OS !== 'ios' ? (
        <Pressable
          onPressIn={exactVideo ? () => onPreResolve(exactVideo) : undefined}
          onPress={handleCardPress}
          style={({ pressed }) => [styles.episodeCardTouch, pressed && styles.pressed]}>
          {cardContent}
        </Pressable>
      ) : (
        <>
          <View pointerEvents="none" style={styles.episodeCardTouch}>
            {cardContent}
          </View>
          {/* Opens Dubbing picker directly on tap when episode is missing in current dubbing */}
          <Host style={styles.unavailableCardMenuHost} colorScheme="dark" ignoreSafeArea="all">
            <Menu
              label={
                <SwiftImage
                  systemName="chevron.down"
                  size={1}
                  color="rgba(0,0,0,0)"
                  modifiers={[frame({ width: EPISODE_CARD_WIDTH, height: EPISODE_CARD_HEIGHT })]}
                />
              }
              modifiers={[menuStyle('button'), buttonStyle('plain'), menuIndicator('hidden')]}>
              {dubbingOptions.map((dub) => {
                const dubVids = group.videos.filter((v) => getCanonicalDubKey(v) === dub.key);
                const matchVideo = pickBestVideoForQuality(dubVids, preferredQuality);
                const qText = dub.maxHeight > 0 ? formatQualityBadge(dub.maxHeight) : '';
                const epText = formatEpisodesCount(dub.count, 0);
                const subText = [qText, epText].filter(Boolean).join(' · ');
                const menuChildren = [
                  <SwiftText key="title">{dub.cleanName}</SwiftText>,
                ];
                if (subText) {
                  menuChildren.push(<SwiftText key="meta">{subText}</SwiftText>);
                }
                if (dub.key === activeDubKey) {
                  menuChildren.push(<SwiftImage key="check" systemName="checkmark" />);
                }
                return (
                  <Button
                    key={dub.key}
                    modifiers={!matchVideo ? [disabled(true)] : undefined}
                    onPress={() => {
                      if (matchVideo) onSelectDubbingAndPlay(dub.key, matchVideo);
                    }}>
                    {menuChildren}
                  </Button>
                );
              })}
            </Menu>
          </Host>
        </>
      )}

      {Platform.OS === 'ios' ? (
        <Host style={styles.episodeMoreHost} colorScheme="dark" ignoreSafeArea="all">
          <Menu
            label={
              <SwiftImage
                systemName="ellipsis"
                size={16}
                color={isAvailable ? 'rgba(235, 235, 245, 0.78)' : 'rgba(235, 235, 245, 0.52)'}
                modifiers={[frame({ width: 42, height: 34 })]}
              />
            }
            modifiers={[menuStyle('button'), buttonStyle('plain'), menuIndicator('hidden')]}>
            {exactVideo ? (
              <Button
                label={resumeSec > 0 ? 'Продолжить' : isWatched ? 'Смотреть снова' : 'Смотреть'}
                systemImage={
                  resumeSec > 0
                    ? 'play.fill'
                    : isWatched
                      ? 'arrow.counterclockwise'
                      : 'play.fill'
                }
                onPress={() => onPlay(exactVideo)}
              />
            ) : (
              <Button
                label={`Смотреть (${formatDubLabel(normalizeDubName(displayVideo)) || normalizeDubName(displayVideo)})`}
                systemImage="play.fill"
                onPress={() => onPlay(displayVideo)}
              />
            )}
            <Button
              label={isWatched ? 'Отметить непросмотренной' : 'Отметить просмотренной'}
              systemImage={isWatched ? 'circle' : 'checkmark.circle'}
              onPress={() => onToggleWatched(group, exactVideo ?? displayVideo, previewUri)}
            />
            {hasUnwatchedBefore && (
              <Button
                label="Просмотрено до этой серии"
                systemImage="checklist"
                onPress={() => onMarkWatchedUpTo(group.number)}
              />
            )}
            <Divider />
            {!downloadEntry ? (
              exactVideo ? (
                <Button
                  label="Скачать серию"
                  systemImage="arrow.down.circle"
                  onPress={() => onDownloadEpisode(group, exactVideo, dubVideos, previewUri)}
                />
              ) : null
            ) : downloadEntry.status === 'completed' ? (
              <Button
                label={`Удалить загрузку (${formatBytes(downloadEntry.totalBytes || downloadEntry.bytesDownloaded)})`}
                systemImage="trash"
                role="destructive"
                onPress={() => removeDownload(downloadEntry.id)}
              />
            ) : downloadEntry.status === 'paused' || downloadEntry.status === 'failed' ? (
              <>
                <Button
                  label="Продолжить загрузку"
                  systemImage="play.circle"
                  onPress={() => resumeDownload(downloadEntry.id)}
                />
                <Button
                  label="Отменить загрузку"
                  systemImage="xmark.circle"
                  role="destructive"
                  onPress={() => cancelDownload(downloadEntry.id)}
                />
              </>
            ) : (
              <>
                <Button
                  label="Приостановить загрузку"
                  systemImage="pause.circle"
                  onPress={() => pauseDownload(downloadEntry.id)}
                />
                <Button
                  label="Отменить загрузку"
                  systemImage="xmark.circle"
                  role="destructive"
                  onPress={() => cancelDownload(downloadEntry.id)}
                />
              </>
            )}
            <Divider />
            <Button
              label="Поделиться серией"
              systemImage="square.and.arrow.up"
              onPress={() => onShareEpisode(heading)}
            />
          </Menu>
        </Host>
      ) : null}
    </View>
  );
});

type AnimeDetailScreenProps = {
  scope: AnimeTabScope;
};

export function AnimeDetailScreen({ scope }: AnimeDetailScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();

  const params = useLocalSearchParams<{
    id?: string;
    title?: string;
    poster?: string;
    autoplayVideoId?: string;
    autoplayEpisode?: string;
  }>();

  const animeId = Number(params.id ?? 0);
  const initialTitle = typeof params.title === 'string' ? params.title : '';
  const initialPoster = typeof params.poster === 'string' ? params.poster : '';
  const autoplayVideoId = Number(params.autoplayVideoId ?? 0);
  const autoplayEpisode = typeof params.autoplayEpisode === 'string' ? params.autoplayEpisode : '';
  const didAutoplayRef = useRef(false);

  const network = useNetworkStatus();
  const [detail, setDetail] = useState<YaniAnimeDetail | null>(() => {
    if (animeId <= 0) return null;
    const cached = getCachedAnimeDetail(animeId);
    if (cached) return cached;
    // Only pre-populate from local downloaded-episodes stub when actually offline;
    // when online we always load the full episode list from YummyAnime API.
    return isAppOffline() ? (buildOfflineAnimeDetail(animeId) ?? null) : null;
  });
  const [detailIsOfflineStub, setDetailIsOfflineStub] = useState<boolean>(
    () => animeId > 0 && !getCachedAnimeDetail(animeId) && isAppOffline() && Boolean(buildOfflineAnimeDetail(animeId)),
  );
  const animeDownloadsMap = useAnimeDownloadsMap(animeId);
  const [recommendations, setRecommendations] = useState<YaniAnimeCard[]>([]);
  const [trailers, setTrailers] = useState<YaniAnimeTrailer[]>([]);
  const [loading, setLoading] = useState<boolean>(() => !detail);
  const [error, setError] = useState<string | null>(null);

  const [heroDescExpanded, setHeroDescExpanded] = useState(false);
  const [dubsExpanded, setDubsExpanded] = useState(false);
  const [selectedDubKey, setSelectedDubKey] = useState<string | null>(null);
  const [preferredQuality] = usePreferredQuality();
  const { autoSkipOpening } = useAppPreferences();
  const [activePlayerVideo, setActivePlayerVideo] = useState<YaniAnimeVideo | null>(null);
  const [previewTick, setPreviewTick] = useState(0);
  const [streamMetaTick, setStreamMetaTick] = useState(0);
  const episodesListRef = useRef<FlatList<EpisodeGroup>>(null);
  const episodesScrolledKeyRef = useRef<string | null>(null);
  const episodesPrevAnimeIdRef = useRef<number>(animeId);
  const viewingOrderScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewingOrderScrolledKeyRef = useRef<string | null>(null);

  const { itemById, watchlistIds, toggleWatchlist, setListStatus, toggleFav, removeItem } =
    useLibrary();
  const {
    progressByEpisode,
    watchedMap,
    latestInProgressEntry,
    toggleWatched,
    markManyWatched,
  } = useAnimeWatchProgress(animeId);

  const scrollY = useSharedValue(0);
  const watchBtnScale = useSharedValue(1);
  const plusBtnScale = useSharedValue(1);

  // Exact same Hero height as Home (`HomeScreen`: 80% of viewport, 600..740pt)
  const heroHeight = Math.round(Math.min(Math.max(screenHeight * 0.8, 600), 740));

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  // Exact same non-detaching Apple TV elastic pull-down + subtle scroll parallax as Home Hero
  const heroArtAnimatedStyle = useAnimatedStyle(() => {
    if (scrollY.value < 0) {
      const pull = Math.min(-scrollY.value, OVERSCROLL_BUFFER);
      const scale = 1 + pull / heroHeight;
      return {
        transform: [{ translateY: -pull / 2 }, { scale }],
      };
    }
    const parallaxY = Math.min(scrollY.value * 0.25, heroHeight * 0.45);
    return {
      transform: [{ translateY: parallaxY }, { scale: 1 }],
    };
  });

  const topScrimAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: scrollY.value < 0 ? scrollY.value : 0 }],
  }));

  const watchBtnAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: watchBtnScale.value }],
  }));

  const plusBtnAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: plusBtnScale.value }],
  }));

  const loadAll = useCallback(
    (force = false) => {
      if (!animeId || Number.isNaN(animeId)) {
        setError('Некорректный ID аниме');
        setLoading(false);
        return;
      }

      const controller = new AbortController();
      setError(null);

      // In Offline Mode or with no internet, show local downloaded detail immediately
      if (isAppOffline() && !force) {
        const cachedOnline = getCachedAnimeDetail(animeId);
        if (cachedOnline) {
          setDetail(cachedOnline);
          setDetailIsOfflineStub(false);
          setLoading(false);
          return () => controller.abort();
        }
        const offlineDetail = buildOfflineAnimeDetail(animeId);
        if (offlineDetail) {
          setDetail(offlineDetail);
          setDetailIsOfflineStub(true);
          setLoading(false);
          return () => controller.abort();
        }
        setError('Нет подключения к интернету. Скачанные аниме доступны во вкладке «Загрузки».');
        setLoading(false);
        return () => controller.abort();
      }

      if (!getCachedAnimeDetail(animeId) || force) {
        setLoading(true);
      }

      const fetchSecondary = () => {
        void fetchAnimeRecommendations(animeId, 16, controller.signal)
          .then((recs) => {
            if (!controller.signal.aborted) setRecommendations(recs);
          })
          .catch(() => {});

        void fetchAnimeTrailers(animeId, controller.signal)
          .then((trs) => {
            if (!controller.signal.aborted) setTrailers(trs);
          })
          .catch(() => {});
      };

      const isDirectAutoplay = Boolean(autoplayVideoId || autoplayEpisode);
      if (!isDirectAutoplay) {
        fetchSecondary();
      }

      void fetchAnimeDetail(animeId, { force, signal: controller.signal })
        .then((data) => {
          if (controller.signal.aborted) return;
          setDetail(data);
          setDetailIsOfflineStub(false);
          setLoading(false);
          if ((data.trailers_count ?? 0) === 0) {
            setTrailers([]);
          }
          if (isDirectAutoplay) {
            setTimeout(() => {
              if (!controller.signal.aborted) fetchSecondary();
            }, 600);
          }
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          // Only fall back to offline stub if we don't already have full online detail
          const cachedOnline = getCachedAnimeDetail(animeId);
          if (cachedOnline) {
            setDetail(cachedOnline);
            setDetailIsOfflineStub(false);
            setLoading(false);
            return;
          }
          const offlineFallback = buildOfflineAnimeDetail(animeId);
          if (offlineFallback) {
            setDetail(offlineFallback);
            setDetailIsOfflineStub(true);
            setLoading(false);
            return;
          }
          setError(err instanceof Error ? err.message : 'Не удалось загрузить аниме');
          setLoading(false);
        });

      return () => controller.abort();
    },
    [animeId, autoplayEpisode, autoplayVideoId],
  );

  // Reload full online detail automatically when returning online or when animeId changes
  useEffect(() => {
    const cleanup = loadAll(false);
    return () => cleanup?.();
  }, [loadAll, network.isOffline]);

  // If we were showing an offline stub while online and downloads changed (e.g. deleted), reload full online list
  const completedDownloadsCount = useMemo(
    () => Object.values(animeDownloadsMap).filter((d) => d.status === 'completed').length,
    [animeDownloadsMap],
  );
  useEffect(() => {
    if (!detailIsOfflineStub) return;
    if (!network.isOffline) {
      const cleanup = loadAll(true);
      return () => cleanup?.();
    }
    // Still offline: sync stub with remaining downloaded episodes
    const updated = buildOfflineAnimeDetail(animeId);
    if (updated) {
      setDetail(updated);
    } else {
      setDetail(null);
      setDetailIsOfflineStub(false);
      setError('Нет подключения к интернету. Скачанные серии для этого аниме удалены.');
    }
  }, [animeId, completedDownloadsCount, detailIsOfflineStub, loadAll, network.isOffline]);

  const title = detail?.title || initialTitle || 'Загрузка...';
  const posterUri = detail?.poster ? getBestPosterUrl(detail.poster) : initialPoster;
  const rawVideos = useMemo(() => detail?.videos ?? [], [detail?.videos]);
  // Fast native players only (CVH, Aksor, VK, Kodik — Alloha excluded)
  const videos = useMemo(() => filterPlayableVideos(rawVideos), [rawVideos]);

  // Unified dubbings merged across all fast players (most complete + 1080p first)
  const dubbingOptions = useMemo<DubbingOption[]>(() => {
    void streamMetaTick;
    const byKey = new Map<
      string,
      { name: string; cleanName: string; eps: Set<string>; maxHeight: number; isSub: boolean }
    >();
    for (const v of videos) {
      const rawName = normalizeDubName(v);
      const key = getCanonicalDubKey(v);
      const ep = (v.number || String(v.index)).trim();
      const maxH = estimateVideoMaxHeight(v);
      const clean = formatDubLabel(rawName) || rawName;
      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          name: rawName,
          cleanName: clean,
          eps: new Set(),
          maxHeight: maxH,
          isSub: /субтитр|\bsub(?:s|titles)?\b/i.test(rawName),
        };
        byKey.set(key, entry);
      } else {
        if (maxH > entry.maxHeight) entry.maxHeight = maxH;
        // Prefer shorter, cleaner display name (e.g. "AniLibria" over "AniLibria.TV")
        if (clean.length > 0 && clean.length < entry.cleanName.length) {
          entry.cleanName = clean;
          entry.name = rawName;
        }
      }
      entry.eps.add(ep);
    }

    return Array.from(byKey.entries())
      .map(([key, entry]) => ({
        key,
        name: entry.name,
        cleanName: entry.cleanName,
        count: entry.eps.size,
        maxHeight: entry.maxHeight,
        isSub: entry.isSub,
      }))
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        if (a.isSub !== b.isSub) return a.isSub ? 1 : -1;
        if (b.maxHeight !== a.maxHeight) return b.maxHeight - a.maxHeight;
        return a.cleanName.localeCompare(b.cleanName, 'ru');
      });
  }, [streamMetaTick, videos]);

  useEffect(() => {
    setSelectedDubKey(null);
  }, [animeId]);

  // Most recently watched video for this anime (restores dubbing even from YummyAnime cloud history)
  const latestWatchedVideo = useMemo(() => {
    let bestEntry: WatchHistoryEntry | null = null;
    for (const entry of Object.values(progressByEpisode)) {
      if (entry.updatedAt <= 0) continue;
      if (!bestEntry || entry.updatedAt > bestEntry.updatedAt) {
        bestEntry = entry;
      }
    }
    if (!bestEntry) return null;
    if (bestEntry.videoId > 0) {
      const exact = rawVideos.find((v) => v.video_id === bestEntry!.videoId);
      if (exact) return exact;
    }
    return null;
  }, [progressByEpisode, rawVideos]);

  const activeDubKey = useMemo(() => {
    const matchDub = (candidate?: string | null): string | null => {
      if (!candidate) return null;
      const byExactKey = dubbingOptions.find((d) => d.key === candidate);
      if (byExactKey) return byExactKey.key;
      const norm = normalizeDubKey(candidate);
      if (!norm) return null;
      const byNorm = dubbingOptions.find((d) => d.key === norm);
      return byNorm?.key ?? null;
    };

    // 1. Explicit selection on this screen
    const fromState = matchDub(selectedDubKey);
    if (fromState) return fromState;

    // 2. Saved per-anime dubbing preference
    const perAnime = getAnimePlaybackChoice(animeId);
    const fromAnimePref = matchDub(perAnime?.dubbing);
    if (fromAnimePref) return fromAnimePref;

    // 3. Last watched episode's dubbing (also works across devices via YummyAnime cloud history)
    if (latestWatchedVideo) {
      const fromHistory = matchDub(normalizeDubName(latestWatchedVideo));
      if (fromHistory) return fromHistory;
    }

    // 4. Global favorite dubbing preference
    const fromGlobal = matchDub(getPlaybackPreferences().globalDubbing);
    if (fromGlobal) return fromGlobal;

    return dubbingOptions[0]?.key ?? null;
  }, [animeId, dubbingOptions, latestWatchedVideo, selectedDubKey]);

  const activeDubbingMeta = useMemo(
    () => dubbingOptions.find((d) => d.key === activeDubKey) ?? null,
    [activeDubKey, dubbingOptions],
  );

  // ALL fast-playable episodes of the anime grouped by episode number
  const episodeGroups = useMemo<EpisodeGroup[]>(() => {
    const map = new Map<string, EpisodeGroup>();
    for (const v of videos) {
      const num = v.number || String(v.index);
      let group = map.get(num);
      if (!group) {
        group = { number: num, index: v.index, videos: [] };
        map.set(num, group);
      }
      group.videos.push(v);
    }
    return Array.from(map.values()).sort((a, b) => {
      const numA = parseFloat(a.number);
      const numB = parseFloat(b.number);
      if (!Number.isNaN(numA) && !Number.isNaN(numB) && numA !== numB) {
        return numA - numB;
      }
      return a.index - b.index;
    });
  }, [videos]);

  // Number of episodes available in the selected dubbing (across all fast players)
  const matchingEpisodesCount = useMemo(() => {
    let count = 0;
    for (const g of episodeGroups) {
      const hasMatch = g.videos.some((v) => !activeDubKey || getCanonicalDubKey(v) === activeDubKey);
      if (hasMatch) count += 1;
    }
    return count;
  }, [activeDubKey, episodeGroups]);

  const perEpisodeMinutes = useMemo(
    () => estimateEpisodeMinutes(detail, videos),
    [detail, videos],
  );

  const libraryEntry = itemById[animeId];
  const isInWatchlist = Boolean(libraryEntry);
  const currentListMeta =
    libraryEntry?.listId !== null && libraryEntry?.listId !== undefined
      ? YUMMY_LIST_BY_ID[libraryEntry.listId]
      : null;

  const toLibraryInput = useCallback((): LibraryAnimeInput => {
    return {
      anime_id: animeId,
      anime_url: detail?.anime_url ?? '',
      title,
      posterUri,
      genre: detail?.genres?.[0]?.title,
      year: detail?.year,
      rating: detail?.rating?.average && detail.rating.average > 0 ? detail.rating.average : undefined,
      typeName: detail?.type?.shortname || detail?.type?.name,
    };
  }, [animeId, detail, posterUri, title]);

  const handleShare = useCallback(() => {
    const url = detail?.anime_url
      ? `https://ru.yummyani.me/catalog/item/${detail.anime_url}`
      : 'https://ru.yummyani.me/';
    void Share.share({
      title,
      message: `${title}\n${url}`,
      url,
    });
  }, [detail?.anime_url, title]);

  const handleShareEpisode = useCallback(
    (episodeHeading: string) => {
      const url = detail?.anime_url
        ? `https://ru.yummyani.me/catalog/item/${detail.anime_url}`
        : 'https://ru.yummyani.me/';
      const fullTitle = `${title} — ${episodeHeading}`;
      void Share.share({
        title: fullTitle,
        message: `${fullTitle}\n${url}`,
        url,
      });
    },
    [detail?.anime_url, title],
  );

  const handleToggleEpisodeWatched = useCallback(
    (group: EpisodeGroup, video: YaniAnimeVideo | undefined, previewUri?: string) => {
      toggleWatched({
        animeId,
        animeUrl: detail?.anime_url ?? '',
        animeTitle: title,
        posterUri,
        previewUri,
        videoId: video?.video_id ?? 0,
        episodeNumber: group.number,
        dubbing: activeDubbingMeta?.cleanName,
        player: video ? cleanPlayerName(video.data.player) : undefined,
        duration: video && video.duration > 0 ? video.duration : perEpisodeMinutes * 60,
      });
    },
    [
      activeDubbingMeta?.cleanName,
      animeId,
      detail?.anime_url,
      perEpisodeMinutes,
      posterUri,
      title,
      toggleWatched,
    ],
  );

  const handleMarkWatchedUpTo = useCallback(
    (episodeNumber: string) => {
      const targetIdx = episodeGroups.findIndex((g) => g.number === episodeNumber);
      if (targetIdx < 0) return;
      const batch: ManualWatchedInput[] = episodeGroups.slice(0, targetIdx + 1).map((g) => {
        const dubVids = activeDubKey
          ? g.videos.filter((v) => getCanonicalDubKey(v) === activeDubKey)
          : g.videos;
        const match =
          pickBestVideoForQuality(dubVids, preferredQuality) ??
          pickBestVideoForQuality(g.videos, preferredQuality) ??
          g.videos[0];
        return {
          animeId,
          animeUrl: detail?.anime_url ?? '',
          animeTitle: title,
          posterUri,
          previewUri: getEpisodePreviewUrl(animeId, g.number, match?.video_id),
          videoId: match?.video_id ?? 0,
          episodeNumber: g.number,
          dubbing: activeDubbingMeta?.cleanName,
          player: match ? cleanPlayerName(match.data.player) : undefined,
          duration: match && match.duration > 0 ? match.duration : perEpisodeMinutes * 60,
        };
      });
      markManyWatched(batch);
    },
    [
      activeDubKey,
      activeDubbingMeta?.cleanName,
      animeId,
      detail?.anime_url,
      episodeGroups,
      markManyWatched,
      perEpisodeMinutes,
      posterUri,
      preferredQuality,
      title,
    ],
  );

  const handleClosePlayer = useCallback(() => {
    setActivePlayerVideo(null);
  }, []);

  const handleOpenVideo = useCallback((video: YaniAnimeVideo) => {
    const url = normalizeIframeUrl(video.iframe_url);
    if (!url) {
      Alert.alert('Видео недоступно', 'Ссылка на видеопоток не найдена.');
      return;
    }
    const ytId = extractYouTubeVideoId(url);
    if (ytId) {
      openYouTubeVideoInApp(ytId);
      return;
    }
    setPlaybackPriorityActive(true);
    setActivePlayerVideo(video);
  }, []);

  const handleSelectDubbing = useCallback(
    (dubKey: string) => {
      setSelectedDubKey(dubKey);
      const meta = dubbingOptions.find((d) => d.key === dubKey);
      savePreferredDubbing(animeId, meta?.name ?? dubKey);
    },
    [animeId, dubbingOptions],
  );

  const handleSelectDubbingAndPlay = useCallback(
    (dubKey: string, video: YaniAnimeVideo) => {
      handleSelectDubbing(dubKey);
      handleOpenVideo(video);
    },
    [handleOpenVideo, handleSelectDubbing],
  );

  const handleUnavailableEpisodePress = useCallback(
    (group: EpisodeGroup) => {
      const epNum = group.number.trim();
      const epLabel = /^\d+$/.test(epNum) ? `Серия ${epNum}` : epNum;
      const cleanDub = activeDubbingMeta?.cleanName ?? 'выбранной озвучке';
      const buttons: { text: string; style?: 'cancel' | 'default'; onPress?: () => void }[] = [];

      const byDub = new Map<string, YaniAnimeVideo[]>();
      for (const v of group.videos) {
        const key = getCanonicalDubKey(v);
        if (key === activeDubKey) continue;
        const list = byDub.get(key) ?? [];
        list.push(v);
        byDub.set(key, list);
      }

      const candidates = Array.from(byDub.entries())
        .map(([key, vids]) => {
          const best = pickBestVideoForQuality(vids, preferredQuality);
          if (!best) return null;
          const rawDub = normalizeDubName(best);
          return {
            key,
            label: formatDubLabel(rawDub) || rawDub,
            maxHeight: estimateVideoMaxHeight(best),
            video: best,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => b.maxHeight - a.maxHeight);

      for (const item of candidates.slice(0, 3)) {
        const badge = item.maxHeight > 0 ? ` · ${formatQualityBadge(item.maxHeight)}` : '';
        buttons.push({
          text: `${item.label}${badge}`,
          onPress: () => handleSelectDubbingAndPlay(item.key, item.video),
        });
      }
      buttons.push({ text: 'Закрыть', style: 'cancel' });
      Alert.alert(
        `${epLabel}: нет в «${cleanDub}»`,
        'Эта серия доступна в других озвучках:',
        buttons,
      );
    },
    [activeDubKey, activeDubbingMeta?.cleanName, handleSelectDubbingAndPlay, preferredQuality],
  );

  const handleOpenTrailer = useCallback((trailer: YaniAnimeTrailer) => {
    const url = normalizeIframeUrl(trailer.iframe_url);
    if (!url) return;
    const ytId = extractYouTubeVideoId(url);
    if (ytId) {
      openYouTubeVideoInApp(ytId);
      return;
    }
    const isVk = /vkvideo\.ru|vk\.com\/video_ext|iframeVK/i.test(url);
    if (isVk) {
      setActivePlayerVideo({
        video_id: -(trailer.trailer_id || 1),
        iframe_url: url,
        number: trailer.number ? `Трейлер ${trailer.number}` : 'Трейлер',
        index: 0,
        date: 0,
        views: 0,
        duration: 0,
        data: {
          player_id: 8,
          player: 'VK',
          dubbing: trailer.dubbing || 'Трейлер',
        },
      });
      return;
    }
    Alert.alert(
      'Трейлер недоступен в нативном плеере',
      'Источник этого трейлера не поддерживает прямой HLS-поток.',
    );
  }, []);

  const firstExactVideo = useMemo(() => {
    // 1. Prefer the most recently started in-progress episode (Continue Watching resume!)
    if (latestInProgressEntry) {
      const inProgressGroup = episodeGroups.find(
        (g) => g.number.trim() === latestInProgressEntry.episodeNumber,
      );
      if (inProgressGroup) {
        const dubVids = activeDubKey
          ? inProgressGroup.videos.filter((v) => getCanonicalDubKey(v) === activeDubKey)
          : inProgressGroup.videos;
        const match = pickBestVideoForQuality(dubVids, preferredQuality);
        if (match) return match;
      }
    }
    // 2. Otherwise pick the first unwatched episode (falling back to Episode 1 if all watched)
    let firstMatch: YaniAnimeVideo | null = null;
    for (const g of episodeGroups) {
      const dubVids = activeDubKey
        ? g.videos.filter((v) => getCanonicalDubKey(v) === activeDubKey)
        : g.videos;
      const match = pickBestVideoForQuality(dubVids, preferredQuality);
      if (!match) continue;
      if (!firstMatch) firstMatch = match;
      if (!watchedMap[g.number.trim()]) return match;
    }
    return firstMatch;
  }, [activeDubKey, episodeGroups, latestInProgressEntry, preferredQuality, watchedMap]);

  const firstPlayableVideo = useMemo(() => {
    if (firstExactVideo) return firstExactVideo;
    for (const g of episodeGroups) {
      const best = pickBestVideoForQuality(g.videos, preferredQuality);
      if (best) return best;
    }
    return episodeGroups[0]?.videos[0] ?? null;
  }, [episodeGroups, firstExactVideo, preferredQuality]);

  // Subscribe to episode frame previews & resolved stream quality metadata
  useEffect(() => {
    const unsubPrev = subscribeEpisodePreviews(() => {
      setPreviewTick((t) => t + 1);
    });
    const unsubStream = subscribeResolvedStreams(() => {
      setStreamMetaTick((t) => t + 1);
    });
    return () => {
      unsubPrev();
      unsubStream();
    };
  }, []);

  useEffect(() => {
    if (!animeId || videos.length === 0) return;
    // Never compete with active playback or an imminent Continue Watching autoplay launch
    if (activePlayerVideo) return;
    if ((autoplayVideoId || autoplayEpisode) && !didAutoplayRef.current) return;
    return prefetchAnimeStreamsAndPreviews(
      animeId,
      videos,
      firstPlayableVideo,
      10,
      preferredQuality || undefined,
    );
  }, [
    activePlayerVideo,
    animeId,
    autoplayEpisode,
    autoplayVideoId,
    firstPlayableVideo,
    preferredQuality,
    videos,
  ]);

  // Keep latest episodeGroups/videos in refs for FlatList onViewableItemsChanged (must be stable!)
  const episodeGroupsRef = useRef(episodeGroups);
  episodeGroupsRef.current = episodeGroups;
  const videosRef = useRef(videos);
  videosRef.current = videos;
  const animeIdRef = useRef(animeId);
  animeIdRef.current = animeId;

  const viewabilityConfigRef = useRef({ itemVisiblePercentThreshold: 15 });
  const handleEpisodesViewableChanged = useRef(
    ({ viewableItems }: { viewableItems: { item?: EpisodeGroup; index?: number | null }[] }) => {
      if (!viewableItems.length) return;
      const groups = episodeGroupsRef.current;
      let maxIdx = 0;
      const nums: string[] = [];
      for (const vt of viewableItems) {
        if (vt.item?.number) nums.push(vt.item.number);
        if (typeof vt.index === 'number' && vt.index > maxIdx) {
          maxIdx = vt.index;
        }
      }
      // Also prefetch 5 episodes ahead of the right edge as the user scrolls
      for (let i = maxIdx + 1; i <= Math.min(groups.length - 1, maxIdx + 5); i++) {
        if (groups[i]?.number) nums.push(groups[i].number);
      }
      prefetchPreviewsForEpisodeNumbers(animeIdRef.current, videosRef.current, nums);
    },
  ).current;

  // Best detected or estimated max resolution for the currently selected dubbing
  const effectiveMaxQualityHeight = useMemo(() => {
    void streamMetaTick;
    if (firstPlayableVideo) {
      const direct = getCachedResolvedStream(firstPlayableVideo.video_id);
      const detected = getMaxQualityHeight(direct);
      if (detected > 0) return detected;
    }
    return activeDubbingMeta?.maxHeight ?? (firstPlayableVideo ? estimateVideoMaxHeight(firstPlayableVideo) : 0);
  }, [activeDubbingMeta?.maxHeight, firstPlayableVideo, streamMetaTick]);

  const handlePrimaryWatch = useCallback(() => {
    if (firstExactVideo) {
      handleOpenVideo(firstExactVideo);
      return;
    }
    if (firstPlayableVideo) {
      handleOpenVideo(firstPlayableVideo);
      return;
    }
    if (trailers[0]) {
      handleOpenTrailer(trailers[0]);
      return;
    }
    Alert.alert('Серии ещё не вышли', 'Как только видео появится на YummyAnime, его можно будет посмотреть здесь.');
  }, [
    firstExactVideo,
    firstPlayableVideo,
    handleOpenTrailer,
    handleOpenVideo,
    trailers,
  ]);

  const handleQuickWatchlist = useCallback(() => {
    if (isInWatchlist) {
      Alert.alert(
        'Убрать из медиатеки?',
        `Убрать «${title}» из вашего списка?`,
        [
          { text: 'Отмена', style: 'cancel' },
          {
            text: 'Убрать',
            style: 'destructive',
            onPress: () => removeItem(animeId),
          },
        ],
      );
      return;
    }
    toggleWatchlist(toLibraryInput());
  }, [animeId, isInWatchlist, removeItem, title, toLibraryInput, toggleWatchlist]);

  // Status badge pill above Hero title (matches Apple TV "New Episode Every Friday")
  const heroStatusPill = useMemo(() => {
    if (!detail) return '';
    const statusAlias = detail.anime_status?.alias;
    const aired = detail.episodes?.aired ?? 0;
    const count = detail.episodes?.count ?? 0;
    const nextDate = detail.episodes?.next_date ?? 0;

    if (statusAlias === 'ongoing') {
      const nextLabel = nextDate > 0 ? formatUpcomingDate(nextDate) : '';
      const epStr = count > 0 ? `${aired} из ${count} серий` : aired > 0 ? `${aired} серий` : '';
      return ['Онгоинг', epStr, nextLabel].filter(Boolean).join(' · ');
    }
    if (statusAlias === 'announcement') {
      return 'Анонс';
    }
    const epCountStr = formatEpisodesCount(count, aired);
    return [detail.anime_status?.title ? 'Вышел' : '', epCountStr]
      .filter(Boolean)
      .join(' · ');
  }, [detail]);

  // Subtitle row under Hero title: "ТВ Сериал · Сёнэн · Экшен"
  const heroMetaLine = useMemo(() => {
    if (!detail) return '';
    const parts: string[] = [];
    if (detail.type?.name) parts.push(detail.type.name);
    const genres = (detail.genres ?? []).slice(0, 2).map((g) => g.title);
    parts.push(...genres);
    return parts.join(' · ');
  }, [detail]);

  // Auto-launch requested episode/video when opened from "Continue Watching" on Home
  useEffect(() => {
    didAutoplayRef.current = false;
  }, [animeId, autoplayEpisode, autoplayVideoId]);

  useEffect(() => {
    if (didAutoplayRef.current) return;
    if (!autoplayVideoId && !autoplayEpisode) return;
    if (videos.length === 0) return;

    let target: YaniAnimeVideo | null = null;
    if (autoplayVideoId > 0) {
      target = videos.find((v) => v.video_id === autoplayVideoId) ?? null;
      // If history pointed to a retired player (e.g. Alloha), seamlessly map to the same episode & dubbing
      if (!target) {
        const legacy = rawVideos.find((v) => v.video_id === autoplayVideoId);
        if (legacy) {
          const epNum = (legacy.number || String(legacy.index)).trim();
          const legacyDubKey = getCanonicalDubKey(legacy);
          const group = episodeGroups.find((eg) => eg.number.trim() === epNum);
          if (group) {
            const sameDub = group.videos.filter((v) => getCanonicalDubKey(v) === legacyDubKey);
            target = pickBestVideoForQuality(
              sameDub.length > 0 ? sameDub : group.videos,
              preferredQuality,
            );
          }
        }
      }
    }
    if (!target && autoplayEpisode === 'next') {
      target = firstExactVideo ?? firstPlayableVideo;
    }
    if (!target && autoplayEpisode) {
      const g = episodeGroups.find((eg) => eg.number.trim() === autoplayEpisode.trim());
      if (g) {
        const dubVids = activeDubKey
          ? g.videos.filter((v) => getCanonicalDubKey(v) === activeDubKey)
          : g.videos;
        target =
          pickBestVideoForQuality(dubVids.length > 0 ? dubVids : g.videos, preferredQuality) ??
          g.videos[0] ??
          null;
      }
    }
    if (!target) return;

    didAutoplayRef.current = true;
    setSelectedDubKey(getCanonicalDubKey(target));
    handleOpenVideo(target);
  }, [
    activeDubKey,
    autoplayEpisode,
    autoplayVideoId,
    episodeGroups,
    firstExactVideo,
    firstPlayableVideo,
    handleOpenVideo,
    preferredQuality,
    rawVideos,
    videos,
  ]);

  const primaryWatchLabel = useMemo(() => {
    if (firstPlayableVideo) {
      const epNum = (firstPlayableVideo.number || String(firstPlayableVideo.index ?? '')).trim();
      const isResuming = getResumeTimeSeconds(progressByEpisode[epNum]) > 0;
      if (detail?.type?.alias === 'movie' && episodeGroups.length <= 1) {
        return isResuming ? 'Продолжить фильм' : 'Смотреть фильм';
      }
      if (epNum && /^\d+(?:\.\d+)?$/.test(epNum)) {
        return isResuming ? `Продолжить ${epNum} серию` : `Смотреть ${epNum} серию`;
      }
      return isResuming ? 'Продолжить' : 'Смотреть';
    }
    if (trailers.length > 0) return 'Смотреть трейлер';
    if (loading) return 'Смотреть';
    return 'Пока нет серий';
  }, [
    detail?.type?.alias,
    episodeGroups.length,
    firstPlayableVideo,
    loading,
    progressByEpisode,
    trailers.length,
  ]);

  const hasSubtitles = useMemo(() => dubbingOptions.some((d) => d.isSub), [dubbingOptions]);
  const hasVoiceDubs = useMemo(() => dubbingOptions.some((d) => !d.isSub), [dubbingOptions]);

  const voiceDubList = useMemo(
    () => dubbingOptions.filter((d) => !d.isSub).map((d) => d.cleanName),
    [dubbingOptions],
  );
  const subDubList = useMemo(
    () => dubbingOptions.filter((d) => d.isSub).map((d) => d.cleanName),
    [dubbingOptions],
  );

  // Cast & Crew / Studios & Creators circular badges (matches Apple TV Screenshot 3)
  const crewItems = useMemo(() => {
    if (!detail) return [];
    const list: { key: string; name: string; role: string; isStudio: boolean }[] = [];
    for (const s of detail.studios ?? []) {
      const name = s.title?.trim();
      if (name) list.push({ key: `st-${s.id}`, name, role: 'Студия', isStudio: true });
    }
    for (const c of detail.creators ?? []) {
      const name = c.title?.trim();
      if (name) list.push({ key: `cr-${c.id}`, name, role: 'Автор / режиссёр', isStudio: false });
    }
    return list;
  }, [detail]);

  const viewingOrder = useMemo<YaniViewingOrderItem[]>(
    () => (detail?.viewing_order && detail.viewing_order.length > 1 ? detail.viewing_order : []),
    [detail?.viewing_order],
  );

  const externalRatings = useMemo(() => {
    const r = detail?.rating;
    if (!r) return [];
    const out: { label: string; value: string }[] = [];
    if ((r.shikimori_rating ?? 0) > 0)
      out.push({ label: 'Shikimori', value: r.shikimori_rating!.toFixed(1) });
    if ((r.myanimelist_rating ?? 0) > 0)
      out.push({ label: 'MAL', value: r.myanimelist_rating!.toFixed(1) });
    if ((r.kp_rating ?? 0) > 0)
      out.push({ label: 'КиноПоиск', value: r.kp_rating!.toFixed(1) });
    if ((r.worldart_rating ?? 0) > 0)
      out.push({ label: 'World-Art', value: r.worldart_rating!.toFixed(1) });
    return out;
  }, [detail?.rating]);

  const handlePreResolveVideo = useCallback(
    (video: YaniAnimeVideo | null | undefined) => {
      if (!video || !isDirectStreamPlayer(video)) return;
      const url = normalizeIframeUrl(video.iframe_url).toLowerCase();
      if (extractYouTubeVideoId(url)) {
        return;
      }
      if (getCachedResolvedStream(video.video_id)) return;
      void resolveVideoStream(video, animeId, {
        preferredQuality: preferredQuality || undefined,
      }).catch(() => {});
    },
    [animeId, preferredQuality],
  );

  const currentEpisodeNumber = useMemo<string | null>(() => {
    if (activePlayerVideo) {
      return (activePlayerVideo.number || String(activePlayerVideo.index ?? '')).trim() || null;
    }
    if (latestInProgressEntry) {
      return latestInProgressEntry.episodeNumber.trim() || null;
    }
    if (Object.keys(watchedMap).length > 0 && firstExactVideo) {
      return (firstExactVideo.number || String(firstExactVideo.index ?? '')).trim() || null;
    }
    return null;
  }, [activePlayerVideo, firstExactVideo, latestInProgressEntry, watchedMap]);

  const currentEpisodeIndex = useMemo(() => {
    if (!currentEpisodeNumber) return -1;
    return episodeGroups.findIndex((g) => g.number.trim() === currentEpisodeNumber);
  }, [currentEpisodeNumber, episodeGroups]);

  const scrollEpisodesToCurrent = useCallback(
    (animated: boolean) => {
      if (currentEpisodeIndex < 0 || episodeGroups.length === 0) return;
      const totalWidth =
        Layout.screenGutter * 2 +
        episodeGroups.length * EPISODE_CARD_WIDTH +
        Math.max(0, episodeGroups.length - 1) * 12;
      const maxOffset = Math.max(0, totalWidth - screenWidth);
      const targetOffset = Math.min(currentEpisodeIndex * (EPISODE_CARD_WIDTH + 12), maxOffset);
      episodesListRef.current?.scrollToOffset({ offset: targetOffset, animated });
    },
    [currentEpisodeIndex, episodeGroups.length, screenWidth],
  );

  // Auto-scroll Episodes shelf to the current episode on open (instant) and when progress advances (animated)
  useEffect(() => {
    if (episodesPrevAnimeIdRef.current !== animeId) {
      episodesPrevAnimeIdRef.current = animeId;
      episodesScrolledKeyRef.current = null;
    }
    if (episodeGroups.length === 0 || currentEpisodeIndex < 0) return;
    const scrollKey = `${animeId}:${currentEpisodeNumber ?? ''}:${episodeGroups.length}`;
    if (episodesScrolledKeyRef.current === scrollKey) return;
    const isSameAnimeUpdate =
      episodesScrolledKeyRef.current !== null &&
      episodesScrolledKeyRef.current.startsWith(`${animeId}:`);
    episodesScrolledKeyRef.current = scrollKey;

    if (currentEpisodeIndex === 0 && !isSameAnimeUpdate) return;
    const frameId = requestAnimationFrame(() => {
      scrollEpisodesToCurrent(isSameAnimeUpdate);
    });
    return () => cancelAnimationFrame(frameId);
  }, [animeId, currentEpisodeIndex, currentEpisodeNumber, episodeGroups.length, scrollEpisodesToCurrent]);

  const getEpisodeItemLayout = useCallback(
    (_: ArrayLike<EpisodeGroup> | null | undefined, index: number) => ({
      length: EPISODE_CARD_WIDTH,
      offset: index * (EPISODE_CARD_WIDTH + 12),
      index,
    }),
    [],
  );

  const handleDownloadEpisode = useCallback(
    (
      group: EpisodeGroup,
      video: YaniAnimeVideo,
      dubVideos: YaniAnimeVideo[],
      previewUriArg?: string,
    ) => {
      enqueueEpisodeDownload({
        animeId,
        animeUrl: detail?.anime_url,
        animeTitle: title,
        posterUri,
        previewUri: previewUriArg,
        episodeNumber: group.number,
        episodeIndex: group.index,
        video,
        fallbackVideos: dubVideos.filter((v) => v.video_id !== video.video_id),
        detail,
      });
    },
    [animeId, detail, posterUri, title],
  );

  const downloadableSeasonEpisodes = useMemo(() => {
    return episodeGroups
      .map((g) => {
        const dubVids = activeDubKey
          ? g.videos.filter((v) => getCanonicalDubKey(v) === activeDubKey)
          : g.videos;
        const best = pickBestVideoForQuality(dubVids, preferredQuality);
        if (!best) return null;
        return {
          episodeNumber: g.number,
          episodeIndex: g.index,
          video: best,
          fallbackVideos: dubVids.filter((v) => v.video_id !== best.video_id),
          previewUri: getEpisodePreviewUrl(animeId, g.number, best.video_id),
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [activeDubKey, animeId, episodeGroups, preferredQuality]);

  const seasonDownloadSummary = useMemo(() => {
    const uniqueById = new Map<string, DownloadedEpisode>();
    for (const entry of Object.values(animeDownloadsMap)) {
      uniqueById.set(entry.id, entry);
    }
    const allEntries = Array.from(uniqueById.values());
    const activeEntries = allEntries.filter(
      (e) => e.status === 'downloading' || e.status === 'resolving' || e.status === 'queued',
    );
    const failedEntries = allEntries.filter((e) => e.status === 'failed');
    const pausedEntries = allEntries.filter((e) => e.status === 'paused');

    let seasonCompletedCount = 0;
    for (const ep of downloadableSeasonEpisodes) {
      const dubKey = getCanonicalDubKey(ep.video);
      const entry =
        animeDownloadsMap[`${ep.episodeNumber.trim()}::${dubKey}`] ??
        animeDownloadsMap[ep.episodeNumber.trim()];
      if (entry?.status === 'completed') seasonCompletedCount += 1;
    }

    let state: 'idle' | 'downloading' | 'failed' | 'paused' | 'completed' = 'idle';
    let progress = 0;

    if (activeEntries.length > 0) {
      state = 'downloading';
      const batchTotal = Math.max(activeEntries.length + seasonCompletedCount, 1);
      const activeProgressSum = activeEntries.reduce((sum, e) => sum + (e.progress || 0), 0);
      progress = Math.max(0.04, Math.min(0.99, (seasonCompletedCount + activeProgressSum) / batchTotal));
    } else if (failedEntries.length > 0) {
      state = 'failed';
    } else if (pausedEntries.length > 0) {
      state = 'paused';
    } else if (
      downloadableSeasonEpisodes.length > 0 &&
      seasonCompletedCount >= downloadableSeasonEpisodes.length
    ) {
      state = 'completed';
      progress = 1;
    }

    return {
      state,
      progress,
      completedCount: seasonCompletedCount,
      activeCount: activeEntries.length,
      failedCount: failedEntries.length,
      pausedCount: pausedEntries.length,
      firstError: failedEntries[0]?.error,
    };
  }, [animeDownloadsMap, downloadableSeasonEpisodes]);

  const handleDownloadSeason = useCallback(() => {
    if (downloadableSeasonEpisodes.length === 0) return;
    const remaining = downloadableSeasonEpisodes.length - seasonDownloadSummary.completedCount;
    if (remaining <= 0) return;
    const dubTitle = activeDubbingMeta?.cleanName ? ` (${activeDubbingMeta.cleanName})` : '';
    Alert.alert(
      'Скачать серии',
      `Поставить в очередь ${remaining} ${remaining === 1 ? 'серию' : remaining <= 4 ? 'серии' : 'серий'}${dubTitle} для оффлайн-просмотра?`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Скачать',
          onPress: () => {
            enqueueSeasonDownload({
              animeId,
              animeUrl: detail?.anime_url,
              animeTitle: title,
              posterUri,
              detail,
              episodes: downloadableSeasonEpisodes,
            });
          },
        },
      ],
    );
  }, [
    activeDubbingMeta?.cleanName,
    animeId,
    detail,
    downloadableSeasonEpisodes,
    posterUri,
    seasonDownloadSummary.completedCount,
    title,
  ]);

  const renderEpisodeItem = useCallback(
    ({ item, index }: { item: EpisodeGroup; index: number }) => {
      const dubVids = activeDubKey
        ? item.videos.filter((v) => getCanonicalDubKey(v) === activeDubKey)
        : item.videos;
      const primaryVid =
        pickBestVideoForQuality(dubVids, preferredQuality) ??
        pickBestVideoForQuality(item.videos, preferredQuality) ??
        item.videos[0];
      const previewUri = getEpisodePreviewUrl(animeId, item.number, primaryVid?.video_id);
      const epKey = item.number.trim();
      const progressEntry = progressByEpisode[epKey];
      const downloadEntry =
        (activeDubKey ? animeDownloadsMap[`${epKey}::${activeDubKey}`] : undefined) ??
        animeDownloadsMap[epKey];
      const isWatched = Boolean(watchedMap[epKey]);
      const isCurrent = Boolean(currentEpisodeNumber && epKey === currentEpisodeNumber);
      let hasUnwatchedBefore = false;
      if (index > 0) {
        for (let i = 0; i < index; i++) {
          if (!watchedMap[episodeGroups[i].number.trim()]) {
            hasUnwatchedBefore = true;
            break;
          }
        }
      }
      return (
        <EpisodeCard
          group={item}
          animeId={animeId}
          posterUri={posterUri}
          previewUri={downloadEntry?.localPreviewUri || previewUri}
          activeDubKey={activeDubKey}
          dubbingLabel={activeDubbingMeta?.cleanName ?? ''}
          dubbingOptions={dubbingOptions}
          preferredQuality={preferredQuality}
          autoSkipOpening={autoSkipOpening}
          fallbackMinutes={perEpisodeMinutes}
          progressEntry={progressEntry}
          downloadEntry={downloadEntry}
          isWatched={isWatched}
          isCurrent={isCurrent}
          hasUnwatchedBefore={hasUnwatchedBefore}
          onPlay={handleOpenVideo}
          onPreResolve={handlePreResolveVideo}
          onSelectDubbingAndPlay={handleSelectDubbingAndPlay}
          onUnavailablePress={handleUnavailableEpisodePress}
          onToggleWatched={handleToggleEpisodeWatched}
          onMarkWatchedUpTo={handleMarkWatchedUpTo}
          onDownloadEpisode={handleDownloadEpisode}
          onShareEpisode={handleShareEpisode}
        />
      );
    },
    [
      activeDubKey,
      activeDubbingMeta?.cleanName,
      animeDownloadsMap,
      animeId,
      autoSkipOpening,
      currentEpisodeNumber,
      dubbingOptions,
      episodeGroups,
      handleDownloadEpisode,
      handleMarkWatchedUpTo,
      handleOpenVideo,
      handlePreResolveVideo,
      handleSelectDubbingAndPlay,
      handleShareEpisode,
      handleToggleEpisodeWatched,
      handleUnavailableEpisodePress,
      perEpisodeMinutes,
      posterUri,
      preferredQuality,
      previewTick,
      progressByEpisode,
      watchedMap,
    ],
  );

  const renderRecommendationItem = useCallback(
    ({ item }: { item: YaniAnimeCard }) => {
      const recPoster = getBestPosterUrl(item.poster);
      const genre = item.genres?.[0]?.title;
      const hasRating = (item.rating?.average ?? 0) > 0;
      const openRec = () =>
        openAnimeDetail(scope, {
          id: item.anime_id,
          title: item.title,
          poster: recPoster,
        });

      return (
        <View style={styles.recCard}>
          <AnimeCardContextMenu
            animeId={item.anime_id}
            animeUrl={item.anime_url}
            title={item.title}
            subtitle={[genre, item.year > 0 ? String(item.year) : undefined]
              .filter(Boolean)
              .join(' · ')}
            posterUri={recPoster}
            width={142}
            height={213}
            isInWatchlist={Boolean(watchlistIds[item.anime_id])}
            onOpen={openRec}
            onToggleWatchlist={() =>
              toggleWatchlist({
                anime_id: item.anime_id,
                anime_url: item.anime_url,
                title: item.title,
                posterUri: recPoster,
                genre,
                year: item.year,
                rating: hasRating ? item.rating.average : undefined,
                typeName: item.type?.shortname || item.type?.name,
              })
            }>
            <PosterImage uri={recPoster} width={142} height={213} />
          </AnimeCardContextMenu>

          <Pressable
            onPressIn={() => prefetchAnimePage(item.anime_id)}
            onPress={openRec}
            style={({ pressed }) => [styles.recMeta, pressed && styles.pressed]}>
            <ThemedText type="subheadline" numberOfLines={2} style={styles.recTitle}>
              {item.title}
            </ThemedText>
            {(genre || hasRating) && (
              <View style={styles.recSubRow}>
                {!!genre && (
                  <ThemedText
                    type="caption1"
                    numberOfLines={1}
                    themeColor="textSecondary"
                    style={styles.flexShrink}>
                    {genre}
                  </ThemedText>
                )}
                {!!genre && hasRating && (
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
    },
    [scope, toggleWatchlist, watchlistIds],
  );

  const cleanDescription = (detail?.description ?? '').replace(/\r\n/g, '\n').trim();
  const rawSeasonLabel = getSeasonLabel(detail?.season);
  const seasonPremier = rawSeasonLabel
    ? [rawSeasonLabel, detail?.year ? String(detail.year) : ''].filter(Boolean).join(' ')
    : '';
  const extraGenresLine =
    (detail?.genres?.length ?? 0) > 2
      ? (detail?.genres ?? []).map((g) => g.title).join(', ')
      : '';
  const otherTitlesLine = (detail?.other_titles ?? []).filter(Boolean).join(' / ');
  const hasInfoItems = Boolean(
    extraGenresLine ||
      seasonPremier ||
      detail?.original ||
      externalRatings.length > 0 ||
      otherTitlesLine,
  );

  const NativeDownloadRing = getAppleTVDownloadRingView();
  const isIndeterminateDownload =
    seasonDownloadSummary.state === 'downloading' &&
    seasonDownloadSummary.progress <= 0.04;

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />
      <Stack.Screen
        options={{
          title: '',
          headerLargeTitleEnabled: false,
          headerTransparent: true,
        }}>
        <Stack.Toolbar placement="right">
          {downloadableSeasonEpisodes.length > 0 && !network.isOffline ? (
            seasonDownloadSummary.state === 'downloading' && NativeDownloadRing ? (
              <Stack.Toolbar.View>
                <NativeDownloadRing
                  progress={seasonDownloadSummary.progress}
                  indeterminate={isIndeterminateDownload}
                  tintColor={theme.tint}
                  ringSize={22}
                  menuTitle={`Загружается ${Math.round(seasonDownloadSummary.progress * 100)}%`}
                  onMenuAction={({ nativeEvent }) => {
                    if (nativeEvent.action === 'openDownloads') {
                      router.navigate('/downloads');
                    } else if (nativeEvent.action === 'pause') {
                      pauseAnimeDownloads(animeId);
                    } else if (nativeEvent.action === 'cancel') {
                      cancelAnimeActiveDownloads(animeId);
                    }
                  }}
                  style={styles.toolbarSymbolHost}
                />
              </Stack.Toolbar.View>
            ) : seasonDownloadSummary.state === 'downloading' ? (
              <Stack.Toolbar.Menu
                icon="stop.circle"
                tintColor={theme.tint}
                title={`Загружается ${Math.round(seasonDownloadSummary.progress * 100)}%`}>
                <Stack.Toolbar.MenuAction
                  icon="arrow.down.circle"
                  onPress={() => router.navigate('/downloads')}>
                  Открыть «Загрузки»
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon="pause.circle"
                  onPress={() => pauseAnimeDownloads(animeId)}>
                  Приостановить
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon="xmark.circle"
                  destructive
                  onPress={() => cancelAnimeActiveDownloads(animeId)}>
                  Отменить загрузки
                </Stack.Toolbar.MenuAction>
              </Stack.Toolbar.Menu>
            ) : seasonDownloadSummary.state === 'completed' ? (
              <Stack.Toolbar.Menu
                icon="checkmark.circle.fill"
                tintColor="#30D158"
                title="Все серии скачаны">
                <Stack.Toolbar.MenuAction
                  icon="arrow.down.circle"
                  onPress={() => router.navigate('/downloads')}>
                  Открыть «Загрузки»
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon="trash"
                  destructive
                  onPress={() => removeAnimeDownloads(animeId)}>
                  Удалить загрузки
                </Stack.Toolbar.MenuAction>
              </Stack.Toolbar.Menu>
            ) : seasonDownloadSummary.state === 'failed' ? (
              <Stack.Toolbar.Menu
                icon="exclamationmark.circle"
                tintColor="#FF453A"
                title={seasonDownloadSummary.firstError || 'Ошибка загрузки'}>
                <Stack.Toolbar.MenuAction
                  icon="arrow.clockwise"
                  onPress={() => resumeAnimeDownloads(animeId)}>
                  Повторить загрузку
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon="arrow.down.circle"
                  onPress={() => router.navigate('/downloads')}>
                  Открыть «Загрузки»
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon="xmark.circle"
                  destructive
                  onPress={() => cancelAnimeActiveDownloads(animeId)}>
                  Отменить очередь
                </Stack.Toolbar.MenuAction>
              </Stack.Toolbar.Menu>
            ) : seasonDownloadSummary.state === 'paused' ? (
              <Stack.Toolbar.Menu
                icon="pause.circle"
                tintColor="#FF9F0A"
                title="Загрузка на паузе">
                <Stack.Toolbar.MenuAction
                  icon="play.fill"
                  onPress={() => resumeAnimeDownloads(animeId)}>
                  Продолжить загрузку
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon="arrow.down.circle"
                  onPress={() => router.navigate('/downloads')}>
                  Открыть «Загрузки»
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon="xmark.circle"
                  destructive
                  onPress={() => cancelAnimeActiveDownloads(animeId)}>
                  Отменить очередь
                </Stack.Toolbar.MenuAction>
              </Stack.Toolbar.Menu>
            ) : (
              <Stack.Toolbar.Button
                icon="arrow.down.circle"
                onPress={handleDownloadSeason}
              />
            )
          ) : null}
          <Stack.Toolbar.Button icon="square.and.arrow.up" onPress={handleShare} />
        </Stack.Toolbar>
      </Stack.Screen>

      {error && !detail ? (
        <EmptyState
          title="Не удалось загрузить"
          description={error}
          systemImage="wifi.exclamationmark"
          actionLabel="Повторить"
          onAction={() => loadAll(true)}
        />
      ) : (
        <Animated.ScrollView
          onScroll={onVerticalScroll}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={{
            paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          }}>
          {/* 1. Full-Bleed Apple TV Hero (exact same poster height & stretch as Home) */}
          <View style={[styles.heroOuter, { width: screenWidth, minHeight: heroHeight }]}>
            <View
              pointerEvents="none"
              style={[
                styles.heroArtClip,
                {
                  top: -OVERSCROLL_BUFFER,
                  height: heroHeight + OVERSCROLL_BUFFER,
                },
              ]}>
              <Animated.View
                style={[
                  styles.heroArtInner,
                  { top: OVERSCROLL_BUFFER, height: heroHeight },
                  heroArtAnimatedStyle,
                ]}>
                <Image
                  source={posterUri ? { uri: posterUri } : undefined}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  contentPosition="top"
                  cachePolicy="memory-disk"
                />
              </Animated.View>
            </View>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.topScrim,
                {
                  height: insets.top + 104,
                  backgroundImage: TOP_SCRIM_GRADIENT,
                },
                topScrimAnimatedStyle,
              ]}
            />
            <View
              pointerEvents="none"
              style={[
                styles.bottomScrim,
                {
                  top: Math.round(heroHeight * 0.42),
                  height: Math.round(heroHeight * 0.58) + 2,
                  backgroundImage: HERO_BOTTOM_SCRIM,
                },
              ]}
            />

            <View
              style={[
                styles.heroContent,
                { paddingTop: Math.round(heroHeight * 0.56) },
              ]}>
              <ThemedText numberOfLines={3} style={styles.heroTitle}>
                {title}
              </ThemedText>

              {(!!heroMetaLine || (detail?.rating?.average ?? 0) > 0) && (
                <View style={styles.heroMetaRow}>
                  {!!heroMetaLine && (
                    <ThemedText
                      type="subheadline"
                      numberOfLines={1}
                      style={styles.heroMetaText}>
                      {heroMetaLine}
                    </ThemedText>
                  )}
                  {!!heroMetaLine && (detail?.rating?.average ?? 0) > 0 && (
                    <ThemedText type="subheadline" style={styles.heroMetaDot}>
                      ·
                    </ThemedText>
                  )}
                  <RatingBadge rating={detail?.rating?.average} size="md" />
                </View>
              )}

              {/* Primary white Apple TV "Смотреть" pill */}
              <View style={styles.actionsColumn}>
                <Animated.View style={watchBtnAnimatedStyle}>
                  <Pressable
                    onPressIn={() => {
                      watchBtnScale.value = withSpring(0.96, { damping: 18, stiffness: 360 });
                      handlePreResolveVideo(firstExactVideo ?? firstPlayableVideo);
                    }}
                    onPressOut={() => {
                      watchBtnScale.value = withSpring(1, { damping: 16, stiffness: 320 });
                    }}
                    onPress={handlePrimaryWatch}
                    style={[
                      styles.primaryCta,
                      !firstPlayableVideo && trailers.length === 0 && !loading && styles.primaryCtaMuted,
                    ]}>
                    <SymbolView
                      name="play.fill"
                      size={16}
                      tintColor={
                        !firstPlayableVideo && trailers.length === 0 && !loading
                          ? 'rgba(255,255,255,0.7)'
                          : '#000000'
                      }
                    />
                    <ThemedText
                      style={[
                        styles.primaryCtaText,
                        !firstPlayableVideo &&
                          trailers.length === 0 &&
                          !loading &&
                          styles.primaryCtaTextMuted,
                      ]}>
                      {primaryWatchLabel}
                    </ThemedText>
                  </Pressable>
                </Animated.View>

                {/* Second row: Dark Glass Status Menu pill + Circular +/✓ button (Screenshot 1) */}
                <View style={styles.secondaryActionsRow}>
                  <View style={styles.statusMenuWrap}>
                    {Platform.OS === 'ios' ? (
                      <Host style={styles.statusMenuHost} colorScheme="dark" ignoreSafeArea="all">
                        <Menu
                          label={
                            <SwiftImage
                              systemName="chevron.up.chevron.down"
                              size={1}
                              color="rgba(0,0,0,0)"
                              modifiers={[frame({ width: screenWidth - 102, height: 50 })]}
                            />
                          }
                          modifiers={[
                            menuStyle('button'),
                            buttonStyle('plain'),
                            menuIndicator('hidden'),
                          ]}>
                          {YUMMY_LISTS.map((list) => (
                            <Button
                              key={list.id}
                              label={list.title}
                              systemImage={
                                libraryEntry?.listId === list.id
                                  ? 'checkmark'
                                  : (list.symbol as never)
                              }
                              onPress={() => setListStatus(toLibraryInput(), list.id)}
                            />
                          ))}
                          <Divider />
                          <Button
                            label={
                              libraryEntry?.isFav ? 'Убрать из избранного' : 'В избранное'
                            }
                            systemImage={libraryEntry?.isFav ? 'heart.slash' : 'heart'}
                            onPress={() => toggleFav(toLibraryInput())}
                          />
                          {isInWatchlist && (
                            <>
                              <Divider />
                              <Button
                                label="Убрать из медиатеки"
                                systemImage="trash"
                                role="destructive"
                                onPress={() => removeItem(animeId)}
                              />
                            </>
                          )}
                        </Menu>
                      </Host>
                    ) : null}

                    <GlassView
                      glassEffectStyle="regular"
                      colorScheme="dark"
                      tintColor="rgba(44, 44, 46, 0.55)"
                      pointerEvents="none"
                      style={styles.secondaryPillVisual}>
                      <SymbolView
                        name={
                          (currentListMeta?.symbol as never) ||
                          (libraryEntry?.isFav ? 'heart.fill' : 'list.bullet')
                        }
                        size={16}
                        weight="semibold"
                        tintColor={libraryEntry?.isFav && !currentListMeta ? '#FF375F' : '#FFFFFF'}
                      />
                      <ThemedText numberOfLines={1} style={styles.secondaryPillText}>
                        {currentListMeta
                          ? currentListMeta.title
                          : libraryEntry?.isFav
                            ? 'В избранном'
                            : 'Добавить в список'}
                      </ThemedText>
                      <SymbolView
                        name="chevron.up.chevron.down"
                        size={12}
                        weight="semibold"
                        tintColor="rgba(235, 235, 245, 0.6)"
                      />
                    </GlassView>
                  </View>

                  <Animated.View style={plusBtnAnimatedStyle}>
                    <Pressable
                      onPressIn={() => {
                        plusBtnScale.value = withSpring(0.9, { damping: 18, stiffness: 360 });
                      }}
                      onPressOut={() => {
                        plusBtnScale.value = withSpring(1, { damping: 15, stiffness: 320 });
                      }}
                      onPress={handleQuickWatchlist}
                      accessibilityLabel={
                        isInWatchlist ? 'Убрать из медиатеки' : 'Добавить в Мой список'
                      }>
                      <GlassView
                        glassEffectStyle="regular"
                        colorScheme="dark"
                        tintColor="rgba(44, 44, 46, 0.55)"
                        isInteractive
                        style={styles.circleActionBtn}>
                        <SymbolView
                          name={isInWatchlist ? 'checkmark' : 'plus'}
                          size={20}
                          weight="semibold"
                          tintColor="#FFFFFF"
                        />
                      </GlassView>
                    </Pressable>
                  </Animated.View>
                </View>
              </View>

              {/* Hero expandable description (single source of truth on the page) */}
              {!!cleanDescription && (
                <Pressable
                  onPress={() => setHeroDescExpanded((v) => !v)}
                  style={styles.heroDescBlock}>
                  <ThemedText
                    numberOfLines={heroDescExpanded ? undefined : 2}
                    style={styles.heroDescText}>
                    {cleanDescription}
                  </ThemedText>
                  {!heroDescExpanded && cleanDescription.length > 90 && (
                    <View style={styles.moreBadge}>
                      <ThemedText style={styles.moreBadgeText}>ЕЩЕ</ThemedText>
                    </View>
                  )}
                  {heroDescExpanded && cleanDescription.length > 90 && (
                    <ThemedText style={styles.collapseDescText}>Свернуть</ThemedText>
                  )}
                </Pressable>
              )}

              {/* Compact status & technical badge strip below description */}
              {detail && (
                <View style={styles.techBlock}>
                  {(!!heroStatusPill || detail.year > 0 || perEpisodeMinutes > 0) && (
                    <View style={styles.techRow}>
                      {!!heroStatusPill && (
                        <ThemedText type="footnote" tabularNums style={styles.techText}>
                          {heroStatusPill}
                        </ThemedText>
                      )}
                      {!!heroStatusPill && (detail.year > 0 || perEpisodeMinutes > 0) && (
                        <ThemedText type="footnote" style={styles.techText}>
                          ·
                        </ThemedText>
                      )}
                      {detail.year > 0 && (
                        <ThemedText type="footnote" tabularNums style={styles.techText}>
                          {detail.year}
                        </ThemedText>
                      )}
                      {detail.year > 0 && perEpisodeMinutes > 0 && (
                        <ThemedText type="footnote" style={styles.techText}>
                          ·
                        </ThemedText>
                      )}
                      {perEpisodeMinutes > 0 && (
                        <ThemedText type="footnote" tabularNums style={styles.techText}>
                          {perEpisodeMinutes} мин
                        </ThemedText>
                      )}
                    </View>
                  )}

                  {(detail.min_age?.title ||
                    videos.length > 0 ||
                    hasVoiceDubs ||
                    hasSubtitles) && (
                    <View style={styles.techRow}>
                      {detail.min_age?.title && (
                        <View style={styles.techBadge}>
                          <ThemedText style={styles.techBadgeText}>
                            {detail.min_age.title}
                          </ThemedText>
                        </View>
                      )}
                      {videos.length > 0 && (
                        <View style={styles.techBadgeFilled}>
                          <ThemedText style={styles.techBadgeFilledText}>
                            {effectiveMaxQualityHeight > 0
                              ? formatQualityBadge(effectiveMaxQualityHeight)
                              : 'HD'}
                          </ThemedText>
                        </View>
                      )}
                      {hasVoiceDubs && (
                        <View style={styles.techBadge}>
                          <ThemedText style={styles.techBadgeText}>ОЗВ</ThemedText>
                        </View>
                      )}
                      {hasSubtitles && (
                        <View style={styles.techBadge}>
                          <ThemedText style={styles.techBadgeText}>СУБ</ThemedText>
                        </View>
                      )}
                    </View>
                  )}
                </View>
              )}
            </View>
          </View>

          {loading && episodeGroups.length === 0 ? (
            <View style={styles.loadingBlock}>
              <NativeSpinner />
            </View>
          ) : null}

          {/* 2. Episodes Section («Серии» + Single Minimalist Native Dubbing Picker) */}
          {episodeGroups.length > 0 && (
            <View style={styles.section}>
              <View style={styles.episodesHeader}>
                <ThemedText style={styles.sectionTitle}>
                  {matchingEpisodesCount === episodeGroups.length
                    ? `Серии (${episodeGroups.length})`
                    : `Серии (${matchingEpisodesCount} из ${episodeGroups.length})`}
                </ThemedText>

                {Platform.OS === 'ios' && dubbingOptions.length > 0 && (
                  <View style={styles.pickerWrap}>
                    <Host style={styles.pickerHost} colorScheme="dark" ignoreSafeArea="all">
                      <Menu
                        label={
                          <SwiftImage
                            systemName="chevron.down"
                            size={1}
                            color="rgba(0,0,0,0)"
                            modifiers={[frame({ width: 205, height: 34 })]}
                          />
                        }
                        modifiers={[
                          menuStyle('button'),
                          buttonStyle('plain'),
                          menuIndicator('hidden'),
                        ]}>
                        {dubbingOptions.map((dub) => {
                          const qText = dub.maxHeight > 0 ? formatQualityBadge(dub.maxHeight) : '';
                          const epText = formatEpisodesCount(dub.count, 0);
                          const metaLine = [qText, epText].filter(Boolean).join(' · ');
                          const menuChildren = [
                            <SwiftText key="title">{dub.cleanName}</SwiftText>,
                          ];
                          if (metaLine) {
                            menuChildren.push(<SwiftText key="meta">{metaLine}</SwiftText>);
                          }
                          if (dub.key === activeDubKey) {
                            menuChildren.push(
                              <SwiftImage key="check" systemName="checkmark" />,
                            );
                          }
                          return (
                            <Button
                              key={dub.key}
                              onPress={() => handleSelectDubbing(dub.key)}>
                              {menuChildren}
                            </Button>
                          );
                        })}
                      </Menu>
                    </Host>
                    <GlassView
                      glassEffectStyle="regular"
                      colorScheme="dark"
                      tintColor="rgba(44, 44, 46, 0.55)"
                      pointerEvents="none"
                      style={styles.pickerVisual}>
                      <SymbolView
                        name="waveform"
                        size={12}
                        weight="semibold"
                        tintColor="rgba(235, 235, 245, 0.78)"
                      />
                      <ThemedText
                        type="footnote"
                        numberOfLines={1}
                        style={styles.pickerLabel}>
                        {activeDubbingMeta?.cleanName ?? 'Озвучка'}
                      </ThemedText>
                      {dubbingOptions.length > 1 && (
                        <SymbolView
                          name="chevron.up.chevron.down"
                          size={10}
                          weight="semibold"
                          tintColor="rgba(235, 235, 245, 0.65)"
                        />
                      )}
                    </GlassView>
                  </View>
                )}
              </View>

              <FlatList
                ref={episodesListRef}
                data={episodeGroups}
                extraData={`${previewTick}-${activeDubKey ?? ''}-${preferredQuality}-${autoSkipOpening ? 1 : 0}-${currentEpisodeNumber ?? ''}-${Object.values(animeDownloadsMap)
                  .map((d) => `${d.id}:${d.status}:${Math.round(d.progress * 100)}`)
                  .join(',')}-${Object.values(progressByEpisode)
                  .map((p) => `${p.episodeNumber}:${Math.floor(p.currentTime)}:${p.watched ? 1 : 0}`)
                  .join(',')}`}
                keyExtractor={(g) => `${g.number}-${g.index}`}
                getItemLayout={getEpisodeItemLayout}
                onLayout={() => {
                  const scrollKey = `${animeId}:${currentEpisodeNumber ?? ''}:${episodeGroups.length}`;
                  if (currentEpisodeIndex > 0 && episodesScrolledKeyRef.current !== scrollKey) {
                    episodesScrolledKeyRef.current = scrollKey;
                    scrollEpisodesToCurrent(false);
                  }
                }}
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.horizontalList}
                contentContainerStyle={styles.horizontalContent}
                renderItem={renderEpisodeItem}
                viewabilityConfig={viewabilityConfigRef.current}
                onViewableItemsChanged={handleEpisodesViewableChanged}
                initialNumToRender={5}
                maxToRenderPerBatch={3}
                updateCellsBatchingPeriod={16}
                windowSize={7}
              />
            </View>
          )}

          {/* 3. Trailers Section («Трейлеры», Screenshot 2) */}
          {trailers.length > 0 && (
            <View style={styles.section}>
              <ShelfHeader title="Трейлеры" showChevron={false} />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.horizontalContent}>
                {trailers.map((tr, idx) => (
                  <TrailerCard
                    key={tr.trailer_id || idx}
                    trailer={tr}
                    index={idx}
                    fallbackPosterUri={posterUri}
                    onPress={() => handleOpenTrailer(tr)}
                  />
                ))}
              </ScrollView>
            </View>
          )}

          {/* 4. Franchise / Viewing Order («Порядок просмотра») */}
          {viewingOrder.length > 0 && (
            <View style={styles.section}>
              <ShelfHeader title="Порядок просмотра" showChevron={false} />
              <ScrollView
                ref={viewingOrderScrollRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.horizontalList}
                contentContainerStyle={styles.horizontalContent}
                onContentSizeChange={(contentWidth) => {
                  const key = `${animeId}:${viewingOrder.length}`;
                  if (viewingOrderScrolledKeyRef.current === key || contentWidth <= 0) return;
                  const currentIdx = viewingOrder.findIndex((vo) => vo.anime_id === animeId);
                  viewingOrderScrolledKeyRef.current = key;
                  if (currentIdx <= 0) return;
                  const maxOffset = Math.max(0, contentWidth - screenWidth);
                  const targetX = Math.min(currentIdx * (142 + 12), maxOffset);
                  viewingOrderScrollRef.current?.scrollTo({ x: targetX, animated: false });
                }}>
                {viewingOrder.map((vo) => {
                  const voPoster = getBestPosterUrl(vo.poster);
                  const isCurrent = vo.anime_id === animeId;
                  return (
                    <Pressable
                      key={vo.anime_id}
                      onPress={() => {
                        if (!isCurrent) {
                          openAnimeDetail(scope, {
                            id: vo.anime_id,
                            title: vo.title,
                            poster: voPoster,
                          });
                        }
                      }}
                      style={({ pressed }) => [styles.recCard, pressed && styles.pressed]}>
                      <PosterImage
                        uri={voPoster}
                        width={142}
                        height={213}
                        style={isCurrent ? styles.currentOrderBorder : undefined}
                      />
                      <View style={styles.recMeta}>
                        <ThemedText type="subheadline" numberOfLines={2} style={styles.recTitle}>
                          {vo.title}
                        </ThemedText>
                        <ThemedText
                          type="caption1"
                          numberOfLines={1}
                          themeColor="textSecondary">
                          {[
                            vo.data?.text
                              ? vo.data.text.charAt(0).toUpperCase() + vo.data.text.slice(1)
                              : undefined,
                            vo.year > 0 ? String(vo.year) : undefined,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </ThemedText>
                      </View>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          )}

          {/* 5. Related («Похожие», Screenshot 3) */}
          {recommendations.length > 0 && (
            <View style={styles.section}>
              <ShelfHeader title="Похожие" showChevron={false} />
              <FlatList
                data={recommendations}
                keyExtractor={(item) => `rec-${item.anime_id}`}
                getItemLayout={(_, index) => ({
                  length: 142 + 12,
                  offset: (142 + 12) * index,
                  index,
                })}
                horizontal
                initialNumToRender={4}
                maxToRenderPerBatch={3}
                updateCellsBatchingPeriod={16}
                windowSize={5}
                showsHorizontalScrollIndicator={false}
                style={styles.horizontalList}
                contentContainerStyle={styles.horizontalContent}
                renderItem={renderRecommendationItem}
              />
            </View>
          )}

          {/* 6. Studios & Creators («Студии и авторы», Screenshot 3 Cast & Crew circles) */}
          {crewItems.length > 0 && (
            <View style={styles.section}>
              <ShelfHeader title="Студии и авторы" showChevron={false} />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.crewContent}>
                {crewItems.map((person) => (
                  <View key={person.key} style={styles.crewCard}>
                    <View style={styles.crewAvatar}>
                      {person.isStudio ? (
                        <SymbolView
                          name="film.stack"
                          size={28}
                          tintColor="rgba(235, 235, 245, 0.8)"
                        />
                      ) : (
                        <ThemedText style={styles.crewInitials}>
                          {getInitials(person.name)}
                        </ThemedText>
                      )}
                    </View>
                    <ThemedText numberOfLines={2} style={styles.crewName}>
                      {person.name}
                    </ThemedText>
                    <ThemedText numberOfLines={1} style={styles.crewRole}>
                      {person.role}
                    </ThemedText>
                  </View>
                ))}
              </ScrollView>
            </View>
          )}

          {/* 7. «Информация» Block (unique details not repeated from Hero or Crew) */}
          {detail && hasInfoItems && (
            <View style={styles.paddedSection}>
              <ThemedText style={styles.sectionTitle}>Информация</ThemedText>
              <View style={styles.infoList}>
                {!!extraGenresLine && (
                  <InfoItem label="Жанры" value={extraGenresLine} />
                )}
                {!!seasonPremier && (
                  <InfoItem label="Сезон" value={seasonPremier} />
                )}
                {!!detail.original && (
                  <InfoItem label="Первоисточник" value={detail.original} />
                )}
                {externalRatings.length > 0 && (
                  <InfoItem
                    label="Рейтинги"
                    value={externalRatings.map((r) => `${r.label} ${r.value}`).join(' · ')}
                  />
                )}
                {!!otherTitlesLine && (
                  <InfoItem label="Другие названия" value={otherTitlesLine} />
                )}
              </View>
            </View>
          )}

          {/* 10. «Языки и озвучка» Block */}
          {detail && (voiceDubList.length > 0 || subDubList.length > 0) && (
            <View style={styles.paddedSection}>
              <ThemedText style={styles.sectionTitle}>Языки</ThemedText>
              <View style={styles.infoList}>
                <InfoItem label="Язык оригинала" value="Японский" />
                {voiceDubList.length > 0 && (
                  <Pressable onPress={() => setDubsExpanded((v) => !v)}>
                    <View style={styles.infoItem}>
                      <ThemedText style={styles.infoLabel}>Озвучка</ThemedText>
                      <ThemedText
                        numberOfLines={dubsExpanded ? undefined : 4}
                        style={styles.infoValue}>
                        {voiceDubList.join(', ')}
                      </ThemedText>
                    </View>
                  </Pressable>
                )}
                {subDubList.length > 0 && (
                  <InfoItem label="Субтитры" value={subDubList.join(', ')} />
                )}
              </View>
            </View>
          )}
        </Animated.ScrollView>
      )}

      {/* Strictly 100% Native Apple iOS AVPlayerViewController fullscreen player */}
      <AppleTVVideoPlayer
        visible={Boolean(activePlayerVideo)}
        animeId={animeId}
        animeUrl={detail?.anime_url}
        animeTitle={title}
        posterUri={posterUri}
        preferredQuality={preferredQuality}
        prewarmVideo={firstPlayableVideo}
        activeVideo={activePlayerVideo}
        allVideos={videos}
        onChangeVideo={setActivePlayerVideo}
        onClose={handleClosePlayer}
      />
    </View>
  );
}

const TrailerCard = memo(function TrailerCard({
  trailer,
  index,
  fallbackPosterUri,
  onPress,
}: {
  trailer: YaniAnimeTrailer;
  index: number;
  fallbackPosterUri: string;
  onPress: () => void;
}) {
  const ytId = extractYouTubeVideoId(normalizeIframeUrl(trailer.iframe_url));
  const [fallbackLevel, setFallbackLevel] = useState(0);

  // Use true 16:9 YouTube thumbnails (maxresdefault -> mqdefault) with zero 4:3 black bars
  const artUri = ytId
    ? fallbackLevel === 0
      ? `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg`
      : fallbackLevel === 1
        ? `https://img.youtube.com/vi/${ytId}/mqdefault.jpg`
        : fallbackPosterUri
    : fallbackPosterUri;

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.trailerCard, pressed && styles.pressed]}>
      <Image
        source={artUri ? { uri: artUri } : undefined}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        cachePolicy="memory-disk"
        onError={() => {
          if (ytId && fallbackLevel < 2) {
            setFallbackLevel((l) => l + 1);
          }
        }}
      />
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundImage: TRAILER_CARD_SCRIM }]}
      />
      <View style={styles.trailerBottom}>
        <ThemedText numberOfLines={1} style={styles.trailerTitle}>
          {trailer.number ? `Трейлер ${trailer.number}` : `Трейлер ${index + 1}`}
        </ThemedText>
        <View style={styles.episodePlayMeta}>
          <SymbolView name="play.fill" size={11} tintColor="#FFFFFF" />
          <ThemedText type="caption1" style={styles.episodeDuration}>
            {trailer.dubbing || trailer.player || 'Видео'}
          </ThemedText>
        </View>
      </View>
    </Pressable>
  );
});

const InfoItem = memo(function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoItem}>
      <ThemedText style={styles.infoLabel}>{label}</ThemedText>
      <ThemedText style={styles.infoValue}>{value}</ThemedText>
    </View>
  );
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  pressed: {
    opacity: 0.74,
  },
  flexShrink: {
    flexShrink: 1,
  },
  heroOuter: {
    position: 'relative',
    justifyContent: 'flex-end',
    overflow: 'visible',
  },
  heroArtClip: {
    position: 'absolute',
    left: 0,
    right: 0,
    overflow: 'hidden',
  },
  heroArtInner: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  topScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  bottomScrim: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  heroContent: {
    paddingHorizontal: Layout.screenGutter,
    paddingBottom: 16,
    alignItems: 'center',
    gap: 10,
  },
  heroTitle: {
    fontSize: 30,
    lineHeight: 34,
    fontWeight: '800',
    letterSpacing: -0.6,
    textAlign: 'center',
    color: '#FFFFFF',
    textShadowColor: 'rgba(0, 0, 0, 0.55)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 10,
  },
  heroMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
    gap: 5,
    paddingHorizontal: 8,
  },
  heroMetaText: {
    color: 'rgba(235, 235, 245, 0.82)',
    fontWeight: '500',
    textAlign: 'center',
  },
  heroMetaDot: {
    color: 'rgba(235, 235, 245, 0.5)',
  },
  actionsColumn: {
    width: '100%',
    gap: 10,
    marginTop: 6,
  },
  primaryCta: {
    width: '100%',
    height: 50,
    borderRadius: 25,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryCtaMuted: {
    backgroundColor: 'rgba(44, 44, 46, 0.85)',
  },
  primaryCtaText: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.2,
    color: '#000000',
  },
  primaryCtaTextMuted: {
    color: 'rgba(255, 255, 255, 0.7)',
  },
  secondaryActionsRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  statusMenuWrap: {
    flex: 1,
    height: 50,
    position: 'relative',
  },
  statusMenuHost: {
    ...StyleSheet.absoluteFill,
    zIndex: 2,
  },
  secondaryPillVisual: {
    ...StyleSheet.absoluteFill,
    borderRadius: 25,
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
  },
  secondaryPillText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#FFFFFF',
    flexShrink: 1,
  },
  circleActionBtn: {
    width: 50,
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  heroDescBlock: {
    width: '100%',
    marginTop: 6,
    position: 'relative',
  },
  heroDescText: {
    fontSize: 14,
    lineHeight: 19,
    color: 'rgba(235, 235, 245, 0.88)',
  },
  moreBadge: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    backgroundColor: '#2C2C2E',
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 8,
  },
  moreBadgeText: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '700',
    color: 'rgba(255, 255, 255, 0.9)',
  },
  collapseDescText: {
    alignSelf: 'flex-end',
    marginTop: 4,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    color: 'rgba(235, 235, 245, 0.56)',
  },
  techBlock: {
    width: '100%',
    gap: 7,
    marginTop: 2,
  },
  techRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  techText: {
    color: 'rgba(235, 235, 245, 0.65)',
    fontWeight: '500',
  },
  techBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: 'rgba(235, 235, 245, 0.45)',
  },
  techBadgeText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    color: 'rgba(235, 235, 245, 0.78)',
  },
  techBadgeFilled: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: 'rgba(235, 235, 245, 0.75)',
  },
  techBadgeFilledText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '800',
    color: '#000000',
  },
  loadingBlock: {
    paddingVertical: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  section: {
    marginTop: Layout.shelfGap,
    gap: 12,
  },
  paddedSection: {
    marginTop: Layout.shelfGap,
    paddingHorizontal: Layout.screenGutter,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: '700',
    letterSpacing: -0.35,
    color: '#FFFFFF',
  },
  episodesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Layout.screenGutter,
    gap: 12,
  },
  toolbarSymbolHost: {
    width: 36,
    height: 36,
  },
  episodeFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingRight: 26,
  },
  dlStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  dlStatusText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    color: Colors.dark.tint,
  },
  dlStatusTextActive: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    color: Colors.dark.tint,
  },
  dlStatusTextMuted: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
    color: 'rgba(235, 235, 245, 0.65)',
  },
  pickerWrap: {
    maxWidth: 205,
    height: 34,
    position: 'relative',
    flexShrink: 1,
  },
  pickerHost: {
    ...StyleSheet.absoluteFill,
    zIndex: 2,
  },
  pickerVisual: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pickerLabel: {
    color: '#FFFFFF',
    fontWeight: '600',
    flexShrink: 1,
  },
  horizontalList: {
    overflow: 'visible',
  },
  horizontalContent: {
    paddingHorizontal: Layout.screenGutter,
    gap: 12,
  },
  episodeCard: {
    width: EPISODE_CARD_WIDTH,
    height: EPISODE_CARD_HEIGHT,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#1C1C1E',
    position: 'relative',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.1)',
  },
  episodeCardCurrent: {
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  episodeCardUnavailable: {
    backgroundColor: '#161618',
    borderColor: 'rgba(255, 255, 255, 0.06)',
  },
  episodeCardTouch: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  episodeArt: {
    ...StyleSheet.absoluteFill,
  },
  episodePreviewArt: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: EPISODE_PREVIEW_HEIGHT,
  },
  episodeArtDimmed: {
    opacity: 0.34,
  },
  episodeBody: {
    padding: 14,
    gap: 3,
  },
  episodeKickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  episodeKicker: {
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
  episodeTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  episodeTitleMuted: {
    color: 'rgba(235, 235, 245, 0.64)',
  },
  episodeDesc: {
    fontSize: 13,
    lineHeight: 17,
    color: 'rgba(235, 235, 245, 0.66)',
  },
  episodeTextMuted: {
    color: 'rgba(235, 235, 245, 0.44)',
  },
  episodeFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  episodePlayMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    maxWidth: EPISODE_CARD_WIDTH - 76,
  },
  episodeDuration: {
    color: 'rgba(255, 255, 255, 0.9)',
    fontWeight: '600',
  },
  episodeStatusBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: 'rgba(235, 235, 245, 0.28)',
    maxWidth: EPISODE_CARD_WIDTH - 76,
  },
  episodeStatusBadgeText: {
    fontSize: 10,
    lineHeight: 13,
    fontWeight: '700',
    color: 'rgba(235, 235, 245, 0.62)',
  },
  episodeMoreHost: {
    position: 'absolute',
    right: 4,
    bottom: 6,
    width: 42,
    height: 34,
    zIndex: 3,
  },
  unavailableCardMenuHost: {
    ...StyleSheet.absoluteFill,
    zIndex: 2,
  },
  trailerCard: {
    width: TRAILER_CARD_WIDTH,
    height: TRAILER_CARD_HEIGHT,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#1C1C1E',
    justifyContent: 'flex-end',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.1)',
  },
  trailerBottom: {
    padding: 14,
    gap: 4,
  },
  trailerTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  recCard: {
    width: 142,
    gap: 8,
  },
  currentOrderBorder: {
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  recMeta: {
    gap: 3,
  },
  recTitle: {
    fontWeight: '600',
    lineHeight: 18,
  },
  recSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  crewContent: {
    paddingHorizontal: Layout.screenGutter,
    gap: 16,
  },
  crewCard: {
    width: 88,
    alignItems: 'center',
    gap: 6,
  },
  crewAvatar: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: '#1C1C1E',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  crewInitials: {
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '700',
    textAlign: 'center',
    includeFontPadding: false,
    color: 'rgba(235, 235, 245, 0.85)',
  },
  crewName: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: '500',
    textAlign: 'center',
    color: '#FFFFFF',
  },
  crewRole: {
    fontSize: 12,
    lineHeight: 15,
    textAlign: 'center',
    color: 'rgba(235, 235, 245, 0.55)',
  },
  infoList: {
    gap: 16,
  },
  infoItem: {
    gap: 3,
  },
  infoLabel: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  infoValue: {
    fontSize: 14,
    lineHeight: 19,
    color: 'rgba(235, 235, 245, 0.58)',
  },
});
