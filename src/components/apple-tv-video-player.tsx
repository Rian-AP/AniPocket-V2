import { useEvent } from 'expo';
import { GlassView } from 'expo-glass-effect';
import * as ScreenOrientation from 'expo-screen-orientation';
import { useVideoPlayer, VideoView, type VideoSourceObject } from 'expo-video';
import {
  type ComponentRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Alert, AppState, Pressable, StyleSheet, View } from 'react-native';

import {
  extractYouTubeVideoId,
  getCachedResolvedStream,
  getCanonicalDubKey,
  getEpisodePreviewUrl,
  invalidateResolvedStream,
  isDirectStreamPlayer,
  openYouTubeVideoInApp,
  pickBestVideoForQuality,
  resolveAksorQualityUrl,
  resolveVideoStream,
  setPlaybackPriorityActive,
  subscribeResolvedStreams,
  type ResolvedStream,
  type StreamQuality,
} from '@/api/stream-extractor';
import type { YaniAnimeVideo } from '@/api/yani';
import { ThemedText } from '@/components/themed-text';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { readAppPreferences } from '@/utils/auth-storage';
import { getOfflineResolvedStream } from '@/utils/downloads-store';
import { formatDubLabel } from '@/utils/format-date';
import { isAppOffline } from '@/utils/network-status';
import {
  getResumeTimeSeconds,
  getWatchEntry,
  MIN_WATCH_RECORD_SEC,
  recordWatchProgress,
} from '@/utils/watch-history-store';

export type PreferredQuality = 0 | 2160 | 1440 | 1080 | 720 | 480 | 360;

export const DEFAULT_QUALITY_OPTIONS: readonly { value: PreferredQuality; label: string }[] = [
  { value: 0, label: 'Авто (макс.)' },
  { value: 1080, label: '1080p' },
  { value: 720, label: '720p' },
  { value: 480, label: '480p' },
  { value: 360, label: '360p' },
] as const;

function cleanPlayerName(player?: string): string {
  if (!player) return 'Плеер';
  return player.replace(/^Плеер\s+/i, '').trim() || player;
}

function pickQualityForPreference(
  qualities: StreamQuality[],
  preferred: PreferredQuality,
): StreamQuality | undefined {
  if (qualities.length === 0) return undefined;
  if (preferred === 0) {
    const auto = qualities.find((q) => q.height === 0);
    return auto ?? qualities[0];
  }
  const exact = qualities.find((q) => q.height === preferred);
  if (exact) return exact;
  const notHigher = qualities
    .filter((q) => q.height > 0 && q.height <= preferred)
    .sort((a, b) => b.height - a.height);
  if (notHigher.length > 0) return notHigher[0];
  const concrete = qualities.filter((q) => q.height > 0).sort((a, b) => a.height - b.height);
  return concrete[0] ?? qualities[0];
}

function pickAlternativePlayer(
  activeVideo: YaniAnimeVideo | null,
  playersForEpisode: YaniAnimeVideo[],
  preferredQuality: PreferredQuality,
  excludeVideoIds?: ReadonlySet<number>,
): YaniAnimeVideo | null {
  if (!activeVideo || activeVideo.video_id <= 0) return null;
  const exclude = new Set<number>(excludeVideoIds);
  exclude.add(activeVideo.video_id);
  return pickBestVideoForQuality(playersForEpisode, preferredQuality, exclude);
}

function withResolveTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Источник не ответил за ${Math.round(ms / 1000)} сек`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

interface LoadedSourceState {
  key: string | null;
  ready: boolean;
  promise: Promise<void> | null;
}

export interface AppleTVVideoPlayerProps {
  visible: boolean;
  animeId: number;
  animeUrl?: string;
  animeTitle: string;
  posterUri: string;
  preferredQuality: PreferredQuality;
  /** First playable episode on the detail screen — silently pre-buffered into AVPlayer */
  prewarmVideo?: YaniAnimeVideo | null;
  activeVideo: YaniAnimeVideo | null;
  allVideos: YaniAnimeVideo[];
  onChangeVideo: (video: YaniAnimeVideo) => void;
  onClose: () => void;
}

/**
 * Strictly 100% Native Apple iOS `AVPlayerViewController` player (`expo-video`):
 * - Zero `WebView`, zero `SFSafariViewController`, zero browser fallbacks for video playback.
 * - Plays direct `.m3u8` / fMP4 HLS streams (`CVH`, `Aksor`, `VK`, `Kodik`) natively
 *   with explicit `contentType: 'hls'`, PiP, AirPlay, auto-skip opening, auto-next episode,
 *   pre-buffering, and automatic silent failover across fast sources.
 */
export function AppleTVVideoPlayer({
  visible,
  animeId,
  animeUrl,
  animeTitle,
  posterUri,
  preferredQuality,
  prewarmVideo,
  activeVideo,
  allVideos,
  onChangeVideo,
  onClose,
}: AppleTVVideoPlayerProps) {
  const videoViewRef = useRef<ComponentRef<typeof VideoView>>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onChangeVideoRef = useRef(onChangeVideo);
  onChangeVideoRef.current = onChangeVideo;
  const launchedSessionKeyRef = useRef<string | null>(null);
  const inFullscreenRef = useRef(false);
  const inPictureInPictureRef = useRef(false);
  const appStateRef = useRef(AppState.currentState);
  const isSessionActiveRef = useRef(false);
  const autoSkippedRef = useRef(false);
  const launchSeqRef = useRef(0);
  const hasDismissedSessionRef = useRef(false);
  const wantsAutoPlayRef = useRef(false);
  const hideLoadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unlockOrientationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fullscreenExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pipStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enterFullscreenWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stallWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const armStallWatchdogRef = useRef<((delayMs: number) => void) | null>(null);
  const stallRetryCountRef = useRef<number>(0);
  const failoverResumeRef = useRef<{ epKey: string; sec: number } | null>(null);
  const retriedVideoKeyRef = useRef<string | null>(null);
  const failedVideoIdsRef = useRef<Set<number>>(new Set());
  const lastEpisodeKeyRef = useRef<string>('');
  const pendingResumeSecRef = useRef<number>(0);
  const lastObservedTimeRef = useRef<number>(0);
  const lastAdvancedTimeRef = useRef<number>(0);
  const lastObservedDurationRef = useRef<number>(0);
  const lastProgressPersistAtRef = useRef<number>(0);
  const loadedSourceRef = useRef<LoadedSourceState>({
    key: null,
    ready: false,
    promise: null,
  });

  const [resolved, setResolved] = useState<ResolvedStream | null>(null);
  const [loadingLabel, setLoadingLabel] = useState<string | null>(null);
  const [streamCacheTick, setStreamCacheTick] = useState(0);
  const [viewKey, setViewKey] = useState(0);

  const player = useVideoPlayer(null, (p) => {
    p.timeUpdateEventInterval = 0.5;
    p.keepScreenOnWhilePlaying = true;
    p.staysActiveInBackground = true;
    p.showNowPlayingNotification = false;
    p.preservesPitch = true;
    // Stay muted until native fullscreen (or PiP) is actually presented so audio can NEVER leak invisibly
    p.muted = true;
    p.bufferOptions = {
      // 30s forward buffer cushions Wi-Fi/VPN/CDN hiccups and prevents mid-episode HLS stalls
      preferredForwardBufferDuration: 30,
      // Must stay true on HLS streams: with false, calling play() right after replace()
      // while segment 0 is still downloading stalls AVPlayer at 0:00 showing the pause "||" icon.
      waitsToMinimizeStalling: true,
      minBufferForPlayback: 1,
    };
  });

  const timeUpdate = useEvent(player, 'timeUpdate', {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: player.bufferedPosition,
  });

  const safePlay = useCallback(() => {
    try {
      player.play();
    } catch {
      // Ignore released native SharedObject
    }
  }, [player]);

  const safePause = useCallback(() => {
    try {
      player.pause();
    } catch {
      // Ignore released native SharedObject
    }
  }, [player]);

  const safeSeek = useCallback(
    (seconds: number) => {
      try {
        player.currentTime = seconds;
      } catch {
        // Ignore released native SharedObject
      }
    },
    [player],
  );

  const safeSetMuted = useCallback(
    (muted: boolean) => {
      try {
        player.muted = muted;
      } catch {
        // Ignore released native SharedObject
      }
    },
    [player],
  );

  const safeClearSource = useCallback(() => {
    loadedSourceRef.current = { key: null, ready: false, promise: null };
    try {
      player.muted = true;
      player.showNowPlayingNotification = false;
      player.pause();
      player.replace(null, true);
    } catch {
      // Ignore released native SharedObject
    }
  }, [player]);

  const clearStallWatchdog = useCallback(() => {
    if (stallWatchdogTimerRef.current) {
      clearTimeout(stallWatchdogTimerRef.current);
      stallWatchdogTimerRef.current = null;
    }
  }, []);

  const safeReplaceFast = useCallback(
    (source: VideoSourceObject) => {
      // Synchronous replace() builds AVPlayerItem(asset:, automaticallyLoadedAssetKeys: nil) in <1ms
      // and attaches it straight to AVPlayer, bypassing expo-video's 2-pass replaceAsync asset.load()
      // bottleneck (~400-1200ms faster first frame on HLS streams).
      player.replace(source, true);
    },
    [player],
  );

  const episodeNumber = (activeVideo?.number || String(activeVideo?.index ?? '')).trim();
  const activeDubbing = activeVideo?.data?.dubbing?.trim() || 'Оригинал';
  const activePlayerName = cleanPlayerName(activeVideo?.data?.player);

  const activeWatchMetaRef = useRef<{
    animeId: number;
    animeUrl: string;
    animeTitle: string;
    posterUri: string;
    previewUri?: string;
    videoId: number;
    episodeNumber: string;
    dubbing: string;
    player: string;
    fallbackDuration: number;
  } | null>(null);

  activeWatchMetaRef.current =
    visible && activeVideo && activeVideo.video_id > 0
      ? {
          animeId,
          animeUrl: animeUrl || '',
          animeTitle,
          posterUri,
          previewUri:
            resolved?.previewImageUrl ||
            getEpisodePreviewUrl(animeId, episodeNumber, activeVideo.video_id),
          videoId: activeVideo.video_id,
          episodeNumber,
          dubbing: formatDubLabel(activeDubbing) || activeDubbing,
          player: activePlayerName,
          fallbackDuration:
            resolved?.durationSec && resolved.durationSec > 0
              ? resolved.durationSec
              : activeVideo.duration > 0
                ? activeVideo.duration
                : 0,
        }
      : null;

  const flushWatchProgress = useCallback(
    (forceWatched = false, syncRemote = true) => {
      const meta = activeWatchMetaRef.current;
      if (!meta || meta.videoId <= 0 || !meta.episodeNumber) return;

      let curTime = lastObservedTimeRef.current;
      let dur = lastObservedDurationRef.current || meta.fallbackDuration;
      try {
        if (Number.isFinite(player.currentTime) && player.currentTime > 0) {
          curTime = player.currentTime;
        }
        if (Number.isFinite(player.duration) && player.duration > 0) {
          dur = player.duration;
        }
      } catch {
        // Use last observed refs if native SharedObject is releasing
      }

      if (!forceWatched && curTime < MIN_WATCH_RECORD_SEC) return;
      recordWatchProgress({
        animeId: meta.animeId,
        animeUrl: meta.animeUrl,
        animeTitle: meta.animeTitle,
        posterUri: meta.posterUri,
        previewUri: meta.previewUri,
        videoId: meta.videoId,
        episodeNumber: meta.episodeNumber,
        dubbing: meta.dubbing,
        player: meta.player,
        currentTime: curTime,
        duration: dur,
        forceWatched,
        syncRemote,
      });
    },
    [player],
  );

  const activeDubKey = useMemo(() => getCanonicalDubKey(activeVideo), [activeVideo]);

  const sameEpisodeVideos = useMemo(() => {
    if (!activeVideo) return [];
    return allVideos.filter(
      (v) => isDirectStreamPlayer(v) && (v.number || String(v.index)).trim() === episodeNumber,
    );
  }, [activeVideo, allVideos, episodeNumber]);

  const playersForEpisode = useMemo(() => {
    const exactDub = sameEpisodeVideos.filter((v) => getCanonicalDubKey(v) === activeDubKey);
    return exactDub.length > 0 ? exactDub : sameEpisodeVideos;
  }, [activeDubKey, sameEpisodeVideos]);

  const altPlayer = useMemo(
    () =>
      pickAlternativePlayer(
        activeVideo,
        playersForEpisode,
        preferredQuality,
        failedVideoIdsRef.current,
      ),
    [activeVideo, playersForEpisode, preferredQuality],
  );

  const nextEpisodeVideo = useMemo(() => {
    if (!activeVideo) return null;
    const sameDub = allVideos.filter(
      (v) => isDirectStreamPlayer(v) && getCanonicalDubKey(v) === activeDubKey,
    );
    const byNum = new Map<string, YaniAnimeVideo[]>();
    for (const v of sameDub) {
      const n = (v.number || String(v.index)).trim();
      const arr = byNum.get(n) ?? [];
      arr.push(v);
      byNum.set(n, arr);
    }
    const sorted = Array.from(byNum.entries()).sort((a, b) => {
      const na = parseFloat(a[0]);
      const nb = parseFloat(b[0]);
      if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
      return a[1][0].index - b[1][0].index;
    });
    const idx = sorted.findIndex(([num]) => num === episodeNumber);
    if (idx < 0 || idx >= sorted.length - 1) return null;
    return pickBestVideoForQuality(sorted[idx + 1][1], preferredQuality);
  }, [activeDubKey, activeVideo, allVideos, episodeNumber, preferredQuality]);

  const finishAndClose = useCallback(() => {
    flushWatchProgress(false, true);
    launchSeqRef.current += 1;
    launchedSessionKeyRef.current = null;
    failedVideoIdsRef.current.clear();
    lastEpisodeKeyRef.current = '';
    hasDismissedSessionRef.current = true;
    if (hideLoadingTimerRef.current) {
      clearTimeout(hideLoadingTimerRef.current);
      hideLoadingTimerRef.current = null;
    }
    if (unlockOrientationTimerRef.current) {
      clearTimeout(unlockOrientationTimerRef.current);
      unlockOrientationTimerRef.current = null;
    }
    if (fullscreenExitTimerRef.current) {
      clearTimeout(fullscreenExitTimerRef.current);
      fullscreenExitTimerRef.current = null;
    }
    if (pipStopTimerRef.current) {
      clearTimeout(pipStopTimerRef.current);
      pipStopTimerRef.current = null;
    }
    if (enterFullscreenWatchdogTimerRef.current) {
      clearTimeout(enterFullscreenWatchdogTimerRef.current);
      enterFullscreenWatchdogTimerRef.current = null;
    }
    clearStallWatchdog();
    stallRetryCountRef.current = 0;
    failoverResumeRef.current = null;
    isSessionActiveRef.current = false;
    wantsAutoPlayRef.current = false;
    inFullscreenRef.current = false;
    inPictureInPictureRef.current = false;
    setPlaybackPriorityActive(false);
    setLoadingLabel(null);
    setResolved(null);
    safeClearSource();
    // Remount native AVPlayerViewController immediately on swipe-dismiss to wipe
    // Core Animation / AVPlayerLayer's frozen GPU pixel buffer from the previous episode.
    setViewKey((k) => k + 1);
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
    onCloseRef.current();
  }, [clearStallWatchdog, flushWatchProgress, safeClearSource]);

  const showPlayerErrorAlert = useCallback(
    (titleText: string, messageText: string) => {
      const buttons: { text: string; style?: 'cancel' | 'default'; onPress?: () => void }[] = [
        { text: 'Закрыть', style: 'cancel', onPress: finishAndClose },
      ];
      if (altPlayer) {
        buttons.push({
          text: 'Попробовать другой источник',
          onPress: () => onChangeVideoRef.current(altPlayer),
        });
      }
      Alert.alert(titleText, messageText, buttons);
    },
    [altPlayer, finishAndClose],
  );

  const handleUnsupportedDirectHls = useCallback(
    (stream: ResolvedStream) => {
      setLoadingLabel(null);
      const buttons: { text: string; style?: 'cancel' | 'default'; onPress?: () => void }[] = [];
      if (altPlayer && isDirectStreamPlayer(altPlayer)) {
        buttons.push({
          text: 'Попробовать другой источник',
          onPress: () => onChangeVideoRef.current(altPlayer),
        });
      }
      buttons.push({ text: 'Закрыть', style: 'cancel', onPress: finishAndClose });

      Alert.alert(
        'Видеопоток недоступен',
        stream.unsupportedDirectHlsReason ||
          'Этот источник не отдаёт прямой поток для нативного плеера.',
        buttons,
      );
    },
    [altPlayer, finishAndClose],
  );

  // Shared source loader with deduplication & AVPlayerLayer GPU buffer wipe when switching from prewarm
  const loadIntoNativePlayer = useCallback(
    (key: string, source: VideoSourceObject): { alreadyLoaded: boolean; didRemountView: boolean } => {
      const current = loadedSourceRef.current;
      if (current.key === key && current.ready) {
        return { alreadyLoaded: true, didRemountView: false }; // Already pre-buffered in AVPlayer
      }
      let didRemountView = false;
      // If a different episode was silently prewarmed before opening, destroy the old
      // AVPlayerViewController so AVPlayerLayer cannot retain its frozen GPU frame.
      if (
        current.key !== null &&
        current.key !== key &&
        !inFullscreenRef.current &&
        !inPictureInPictureRef.current
      ) {
        try {
          player.replace(null, true);
        } catch {
          // Ignore released native SharedObject
        }
        setViewKey((k) => k + 1);
        didRemountView = true;
      }
      if (!inFullscreenRef.current && !inPictureInPictureRef.current) {
        safeSetMuted(true);
      }
      safeReplaceFast(source);
      loadedSourceRef.current = { key, ready: true, promise: null };
      return { alreadyLoaded: false, didRemountView };
    },
    [player, safeReplaceFast, safeSetMuted],
  );

  // Reset per-anime prewarm gate when navigating to another title
  useEffect(() => {
    hasDismissedSessionRef.current = false;
  }, [animeId]);

  // Wake up prewarm effect as soon as background Episode 1 stream finishes resolving
  useEffect(() => {
    return subscribeResolvedStreams(() => {
      setStreamCacheTick((t) => t + 1);
    });
  }, []);

  // Silently pre-buffer Episode 1 into paused AVPlayer ONLY BEFORE the first playback on this page.
  // Once the user swipes down (finishAndClose), AVPlayer stays completely empty with zero refill.
  useEffect(() => {
    void streamCacheTick;
    if (visible || hasDismissedSessionRef.current || !prewarmVideo) return;
    if (!isDirectStreamPlayer(prewarmVideo)) return;
    const url = (prewarmVideo.iframe_url || '').toLowerCase();
    if (extractYouTubeVideoId(url)) {
      return;
    }
    const cached = getCachedResolvedStream(prewarmVideo.video_id);
    if (!cached || cached.qualities.length === 0) return;

    const chosen = pickQualityForPreference(cached.qualities, preferredQuality);
    if (!chosen || !chosen.url) return;

    const key = `${cached.videoId}:${chosen.url}`;
    const prewarmEpNum = (prewarmVideo.number || String(prewarmVideo.index ?? '')).trim();
    const prewarmDub = prewarmVideo.data?.dubbing?.trim() || 'Оригинал';
    const epLabel = /^\d+$/.test(prewarmEpNum) ? `Серия ${prewarmEpNum}` : prewarmEpNum;

    loadIntoNativePlayer(key, {
      uri: chosen.url,
      contentType: chosen.contentType,
      headers: chosen.headers,
      metadata: {
        title: `${animeTitle} — ${epLabel}`,
        artist: formatDubLabel(prewarmDub) || prewarmDub,
        artwork: cached.previewImageUrl || posterUri || undefined,
      },
    });
  }, [
    animeTitle,
    loadIntoNativePlayer,
    posterUri,
    preferredQuality,
    prewarmVideo,
    streamCacheTick,
    visible,
  ]);

  // Track AppState so background auto-PiP transitions never trigger fullscreen-exit cleanup
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      appStateRef.current = next;
      if (next !== 'active' && isSessionActiveRef.current) {
        flushWatchProgress(false, true);
      }
    });
    return () => sub.remove();
  }, [flushWatchProgress]);

  // Ensure AVPlayer is cleanly reset if the detail screen unmounts
  useEffect(() => {
    return () => {
      if (hideLoadingTimerRef.current) {
        clearTimeout(hideLoadingTimerRef.current);
        hideLoadingTimerRef.current = null;
      }
      if (unlockOrientationTimerRef.current) {
        clearTimeout(unlockOrientationTimerRef.current);
        unlockOrientationTimerRef.current = null;
      }
      if (fullscreenExitTimerRef.current) {
        clearTimeout(fullscreenExitTimerRef.current);
        fullscreenExitTimerRef.current = null;
      }
      if (pipStopTimerRef.current) {
        clearTimeout(pipStopTimerRef.current);
        pipStopTimerRef.current = null;
      }
      if (enterFullscreenWatchdogTimerRef.current) {
        clearTimeout(enterFullscreenWatchdogTimerRef.current);
        enterFullscreenWatchdogTimerRef.current = null;
      }
      clearStallWatchdog();
      safeClearSource();
    };
  }, [clearStallWatchdog, safeClearSource]);

  // Prefetch next episode stream in background while watching (skip when offline)
  useEffect(() => {
    if (!visible || !nextEpisodeVideo || !isDirectStreamPlayer(nextEpisodeVideo)) return;
    if (isAppOffline()) return;
    const t = setTimeout(() => {
      void resolveVideoStream(nextEpisodeVideo, animeId, {
        preferredQuality: preferredQuality || undefined,
      }).catch(() => {});
    }, 3500);
    return () => clearTimeout(t);
  }, [animeId, nextEpisodeVideo, preferredQuality, visible]);

  const handleFullscreenEnter = useCallback(() => {
    inFullscreenRef.current = true;
    if (enterFullscreenWatchdogTimerRef.current) {
      clearTimeout(enterFullscreenWatchdogTimerRef.current);
      enterFullscreenWatchdogTimerRef.current = null;
    }
    if (fullscreenExitTimerRef.current) {
      clearTimeout(fullscreenExitTimerRef.current);
      fullscreenExitTimerRef.current = null;
    }
    if (pipStopTimerRef.current) {
      clearTimeout(pipStopTimerRef.current);
      pipStopTimerRef.current = null;
    }
    if (hideLoadingTimerRef.current) {
      clearTimeout(hideLoadingTimerRef.current);
    }
    if (unlockOrientationTimerRef.current) {
      clearTimeout(unlockOrientationTimerRef.current);
    }
    // Unmute & start playback ONLY now that native fullscreen is actually presenting
    safeSetMuted(false);
    if (wantsAutoPlayRef.current && isSessionActiveRef.current) {
      wantsAutoPlayRef.current = false;
      safePlay();
    }
    // If AVPlayer was already stuck in loading before fullscreen finished opening, arm stall watchdog now
    try {
      if (player.status === 'loading' || (!player.playing && player.status !== 'readyToPlay')) {
        armStallWatchdogRef.current?.(10_000);
      }
    } catch {
      // Ignore released player
    }
    // Wait for AVPlayerViewController's fullscreen zoom (~300ms) to cover the screen
    // before removing the dimmed loading pill underneath, preventing any flash.
    hideLoadingTimerRef.current = setTimeout(() => {
      hideLoadingTimerRef.current = null;
      setLoadingLabel(null);
    }, 320);
    // Unlock screen orientation ONLY after the fullscreen presentation transition &
    // OrientationAVPlayerViewController.forceRotationUpdate() have completely finished,
    // preventing the horizontal->vertical orientation fight during enterFullscreen().
    unlockOrientationTimerRef.current = setTimeout(() => {
      unlockOrientationTimerRef.current = null;
      if (inFullscreenRef.current) {
        void ScreenOrientation.unlockAsync().catch(() => {});
      }
    }, 420);
  }, [player, safePlay, safeSetMuted]);

  const handlePictureInPictureStart = useCallback(() => {
    inPictureInPictureRef.current = true;
    inFullscreenRef.current = false;
    if (enterFullscreenWatchdogTimerRef.current) {
      clearTimeout(enterFullscreenWatchdogTimerRef.current);
      enterFullscreenWatchdogTimerRef.current = null;
    }
    if (fullscreenExitTimerRef.current) {
      clearTimeout(fullscreenExitTimerRef.current);
      fullscreenExitTimerRef.current = null;
    }
    if (pipStopTimerRef.current) {
      clearTimeout(pipStopTimerRef.current);
      pipStopTimerRef.current = null;
    }
    setLoadingLabel(null);
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
  }, []);

  const handlePictureInPictureStop = useCallback(() => {
    inPictureInPictureRef.current = false;
    if (pipStopTimerRef.current) {
      clearTimeout(pipStopTimerRef.current);
    }
    // Wait briefly to see if native AVKit already restored fullscreen via keepFullscreenOnPiPStop='always'.
    // On manual PiP button tap, iOS exits fullscreen before didStartPiP, so expo-video may skip auto-restore
    // while leaving player.playing === true (whereas tapping X on PiP pauses playback).
    pipStopTimerRef.current = setTimeout(() => {
      pipStopTimerRef.current = null;
      if (inFullscreenRef.current || inPictureInPictureRef.current || !isSessionActiveRef.current) {
        return;
      }
      if (player.playing) {
        void (videoViewRef.current?.enterFullscreen() ?? Promise.resolve()).catch(() => {});
        return;
      }
      finishAndClose();
    }, 180);
  }, [finishAndClose, player]);

  const handleFullscreenExit = useCallback(() => {
    inFullscreenRef.current = false;
    if (fullscreenExitTimerRef.current) {
      clearTimeout(fullscreenExitTimerRef.current);
      fullscreenExitTimerRef.current = null;
    }
    // Never destroy the player when exiting fullscreen to enter Picture-in-Picture
    // (either via the PiP button or by swiping home while backgrounding the app).
    if (inPictureInPictureRef.current || appStateRef.current !== 'active') {
      return;
    }
    // Short grace window: on iOS, AVKit's fullscreen dismissal completion can fire
    // 1-2 frames (~16-32ms) before playerViewControllerDidStartPictureInPicture arrives.
    fullscreenExitTimerRef.current = setTimeout(() => {
      fullscreenExitTimerRef.current = null;
      if (
        !inFullscreenRef.current &&
        !inPictureInPictureRef.current &&
        appStateRef.current === 'active' &&
        isSessionActiveRef.current
      ) {
        finishAndClose();
      }
    }, 120);
  }, [finishAndClose]);

  const playStreamNatively = useCallback(
    async (stream: ResolvedStream, seq: number) => {
      const chosen = pickQualityForPreference(stream.qualities, preferredQuality);
      if (!chosen) {
        showPlayerErrorAlert('Поток недоступен', 'Попробуйте выбрать другой плеер.');
        return;
      }

      let delayedLoadingTimer: ReturnType<typeof setTimeout> | null = null;
      if (!inFullscreenRef.current && !inPictureInPictureRef.current) {
        delayedLoadingTimer = setTimeout(() => {
          if (seq === launchSeqRef.current && !inFullscreenRef.current && !inPictureInPictureRef.current) {
            setLoadingLabel((prev) => prev ?? 'Загрузка видео…');
          }
        }, 420);
      }

      try {
        let finalUrl = chosen.url;
        if (!finalUrl && chosen.mpdUrl) {
          finalUrl = await resolveAksorQualityUrl(stream.videoId, chosen);
        }
        if (seq !== launchSeqRef.current) return;

        const key = `${stream.videoId}:${finalUrl}`;
        const epLabel = /^\d+$/.test(episodeNumber) ? `Серия ${episodeNumber}` : episodeNumber;

        // Attach AVPlayerItem immediately (<1ms) — or reuse already pre-buffered Episode 1 (0ms!)
        const { alreadyLoaded, didRemountView } = loadIntoNativePlayer(key, {
          uri: finalUrl,
          contentType: chosen.contentType,
          headers: chosen.headers,
          metadata: {
            title: `${animeTitle} — ${epLabel}`,
            artist: formatDubLabel(activeDubbing) || activeDubbing,
            artwork: stream.previewImageUrl || posterUri || undefined,
          },
        });

        // Wait for VideoPlayer.swift's main-queue replaceCurrentItem AND a mounted native VideoView
        const minFrames = didRemountView ? 3 : alreadyLoaded ? 0 : 1;
        for (let f = 0; f < minFrames; f += 1) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          if (seq !== launchSeqRef.current) return;
        }
        // If VideoView just remounted (key={viewKey}), wait until its native ref is attached
        for (let wait = 0; wait < 12 && !videoViewRef.current; wait += 1) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          if (seq !== launchSeqRef.current) return;
        }

        try {
          player.showNowPlayingNotification = true;
          if (pendingResumeSecRef.current > 0) {
            const dur = Number.isFinite(player.duration) ? player.duration : 0;
            const target =
              dur > 15 ? Math.min(pendingResumeSecRef.current, dur - 5) : pendingResumeSecRef.current;
            // Pre-seek BEFORE safePlay() so AVPlayer fetches the resume segment directly on
            // the very first CDN request instead of buffering 0:00, discarding it, and re-buffering!
            safeSeek(target);
            if (alreadyLoaded) {
              pendingResumeSecRef.current = 0;
            }
          } else if (player.duration > 5 && player.currentTime >= player.duration - 2) {
            safeSeek(0);
          }
        } catch {
          // Ignore if duration is not yet available
        }

        // Request native fullscreen and rely on onFullscreenEnter as the sole source of truth
        // for inFullscreenRef, so a silent UIKit drop (e.g. mid navigation push) is retried quickly.
        wantsAutoPlayRef.current = true;

        if (!inFullscreenRef.current && !inPictureInPictureRef.current) {
          // Keep audio strictly muted and paused until onFullscreenEnter confirms presentation
          // so tapping an episode can NEVER leak background audio without a visible player!
          safeSetMuted(true);
          safePause();

          if (enterFullscreenWatchdogTimerRef.current) {
            clearTimeout(enterFullscreenWatchdogTimerRef.current);
            enterFullscreenWatchdogTimerRef.current = null;
          }

          const retryDelaysMs = [80, 140, 220, 320, 450, 600];
          let didWatchdogRemount = false;

          const tryPresentFullscreen = (attempt: number) => {
            if (
              seq !== launchSeqRef.current ||
              !isSessionActiveRef.current ||
              inFullscreenRef.current ||
              inPictureInPictureRef.current ||
              appStateRef.current !== 'active'
            ) {
              return;
            }
            // If UIKit dropped the first 2 attempts, remount VideoView once to replace a wedged AVPlayerViewController
            if (attempt === 2 && !didWatchdogRemount) {
              didWatchdogRemount = true;
              setViewKey((k) => k + 1);
              enterFullscreenWatchdogTimerRef.current = setTimeout(() => {
                enterFullscreenWatchdogTimerRef.current = null;
                tryPresentFullscreen(attempt + 1);
              }, 160);
              return;
            }
            const view = videoViewRef.current;
            if (view) {
              void view.enterFullscreen().catch(() => {});
            }
            if (attempt < retryDelaysMs.length) {
              enterFullscreenWatchdogTimerRef.current = setTimeout(() => {
                enterFullscreenWatchdogTimerRef.current = null;
                tryPresentFullscreen(attempt + 1);
              }, retryDelaysMs[attempt]);
            } else {
              // Last-resort safety: never leave audio or session hanging invisibly
              enterFullscreenWatchdogTimerRef.current = setTimeout(() => {
                enterFullscreenWatchdogTimerRef.current = null;
                if (
                  seq === launchSeqRef.current &&
                  isSessionActiveRef.current &&
                  !inFullscreenRef.current &&
                  !inPictureInPictureRef.current
                ) {
                  wantsAutoPlayRef.current = false;
                  safeSetMuted(true);
                  safePause();
                  setLoadingLabel(null);
                  finishAndClose();
                }
              }, 450);
            }
          };

          tryPresentFullscreen(0);
        } else {
          wantsAutoPlayRef.current = false;
          safeSetMuted(false);
          safePlay();
          setLoadingLabel(null);
        }
      } catch (err) {
        if (seq !== launchSeqRef.current) return;
        if (inFullscreenRef.current) {
          inFullscreenRef.current = false;
          void videoViewRef.current?.exitFullscreen().catch(() => {});
        }
        setLoadingLabel(null);
        showPlayerErrorAlert(
          'Не удалось запустить видео',
          err instanceof Error ? err.message : 'Попробуйте снова или выберите другой плеер.',
        );
      } finally {
        if (delayedLoadingTimer) {
          clearTimeout(delayedLoadingTimer);
        }
      }
    },
    [
      activeDubbing,
      animeTitle,
      episodeNumber,
      finishAndClose,
      loadIntoNativePlayer,
      player,
      posterUri,
      preferredQuality,
      safePause,
      safePlay,
      safeSeek,
      safeSetMuted,
      showPlayerErrorAlert,
    ],
  );

  // Resolve and launch strictly natively in AVPlayerViewController
  useEffect(() => {
    if (!visible || !activeVideo) {
      launchedSessionKeyRef.current = null;
      isSessionActiveRef.current = false;
      wantsAutoPlayRef.current = false;
      setPlaybackPriorityActive(false);
      setLoadingLabel(null);
      setResolved(null);
      if (!visible) {
        if (inFullscreenRef.current) {
          inFullscreenRef.current = false;
        }
        // Only clear AVPlayer here if the user already dismissed a session;
        // before the first playback on this page, keep Episode 1 silently pre-buffered.
        if (hasDismissedSessionRef.current && loadedSourceRef.current.key !== null) {
          safeClearSource();
        } else {
          safePause();
        }
      }
      return;
    }

    const sessionKey = `${animeId}:${activeVideo.video_id}`;
    if (launchedSessionKeyRef.current === sessionKey && isSessionActiveRef.current) {
      return;
    }
    launchedSessionKeyRef.current = sessionKey;

    const ytId = extractYouTubeVideoId(activeVideo.iframe_url || '');
    if (ytId) {
      finishAndClose();
      openYouTubeVideoInApp(ytId);
      return;
    }

    isSessionActiveRef.current = true;
    setPlaybackPriorityActive(true);
    clearStallWatchdog();
    const seq = ++launchSeqRef.current;
    autoSkippedRef.current = false;
    retriedVideoKeyRef.current = null;
    stallRetryCountRef.current = 0;
    lastObservedTimeRef.current = 0;
    lastAdvancedTimeRef.current = 0;
    lastObservedDurationRef.current = activeVideo.duration > 0 ? activeVideo.duration : 0;
    lastProgressPersistAtRef.current = 0;

    const epGroupKey = `${animeId}:${episodeNumber}`;
    if (lastEpisodeKeyRef.current !== epGroupKey) {
      lastEpisodeKeyRef.current = epGroupKey;
      failedVideoIdsRef.current.clear();
      failoverResumeRef.current = null;
    }

    // Preserve exact timestamp when failing over mid-episode between sources
    if (failoverResumeRef.current && failoverResumeRef.current.epKey === epGroupKey) {
      pendingResumeSecRef.current = failoverResumeRef.current.sec;
      failoverResumeRef.current = null;
    } else {
      const savedEntry =
        activeVideo.video_id > 0 ? getWatchEntry(animeId, episodeNumber) : undefined;
      pendingResumeSecRef.current = getResumeTimeSeconds(savedEntry);
    }

    // 1. Offline-first playback: if this episode is already downloaded locally,
    // play straight from disk / loopback with 0ms delay & 0 network usage!
    void getOfflineResolvedStream(animeId, episodeNumber, activeVideo.video_id, activeDubbing).then(
      (offlineStream) => {
        if (seq !== launchSeqRef.current) return;
        if (offlineStream && offlineStream.qualities.length > 0) {
          setResolved(offlineStream);
          void playStreamNatively(offlineStream, seq);
          return;
        }

        // 2. If offline and not downloaded, report immediately instead of timing out
        if (isAppOffline()) {
          setLoadingLabel(null);
          Alert.alert(
            'Серия недоступна оффлайн',
            'Эта серия не скачана на устройство. Подключитесь к интернету или выберите скачанные серии во вкладке «Загрузки».',
            [{ text: 'Понятно', onPress: finishAndClose }],
          );
          return;
        }

        // 3. Cached online stream -> instant launch
        const cached = getCachedResolvedStream(activeVideo.video_id);
        if (cached && cached.qualities.length > 0) {
          setResolved(cached);
          void playStreamNatively(cached, seq);
          return;
        }

        // 4. Online stream resolve with fast-player failover
        setLoadingLabel(
          inFullscreenRef.current || inPictureInPictureRef.current ? null : 'Загрузка видео…',
        );
        setResolved(null);

        void withResolveTimeout(
          resolveVideoStream(activeVideo, animeId, {
            preferredQuality: preferredQuality || undefined,
          }),
          7000,
        )
          .then((stream) => {
            if (seq !== launchSeqRef.current) return;
            setResolved(stream);

            if (stream.unsupportedDirectHlsReason || stream.qualities.length === 0) {
              failedVideoIdsRef.current.add(activeVideo.video_id);
              const nextAlt = pickAlternativePlayer(
                activeVideo,
                playersForEpisode,
                preferredQuality,
                failedVideoIdsRef.current,
              );
              if (nextAlt && isDirectStreamPlayer(nextAlt)) {
                onChangeVideoRef.current(nextAlt);
                return;
              }
              handleUnsupportedDirectHls(stream);
              return;
            }

            void playStreamNatively(stream, seq);
          })
          .catch((err) => {
            if (seq !== launchSeqRef.current) return;
            failedVideoIdsRef.current.add(activeVideo.video_id);
            const nextAlt = pickAlternativePlayer(
              activeVideo,
              playersForEpisode,
              preferredQuality,
              failedVideoIdsRef.current,
            );
            if (nextAlt && isDirectStreamPlayer(nextAlt)) {
              onChangeVideoRef.current(nextAlt);
              return;
            }
            setLoadingLabel(null);
            showPlayerErrorAlert(
              'Ошибка загрузки потока',
              err instanceof Error ? err.message : 'Не удалось получить видеопоток.',
            );
          });
      },
    );
  }, [
    activeVideo,
    animeId,
    clearStallWatchdog,
    episodeNumber,
    finishAndClose,
    handleUnsupportedDirectHls,
    playStreamNatively,
    playersForEpisode,
    preferredQuality,
    safeClearSource,
    safePause,
    showPlayerErrorAlert,
    visible,
  ]);

  // Automatic AVPlayer auto-start on readyToPlay + mid-playback HLS stall watchdog + silent source failover
  useEffect(() => {
    if (!visible || !activeVideo) return;

    const captureResumeBeforeRecovery = () => {
      let cur = lastObservedTimeRef.current;
      try {
        if (Number.isFinite(player.currentTime) && player.currentTime > 2) {
          cur = player.currentTime;
        }
      } catch {
        // Use lastObservedTimeRef
      }
      if (cur > 2) {
        pendingResumeSecRef.current = cur;
        failoverResumeRef.current = { epKey: `${animeId}:${episodeNumber}`, sec: cur };
      }
    };

    const tryFailoverFromPlaybackError = (): boolean => {
      clearStallWatchdog();
      captureResumeBeforeRecovery();
      flushWatchProgress(false, false);
      safeClearSource();
      invalidateResolvedStream(activeVideo.video_id);
      failedVideoIdsRef.current.add(activeVideo.video_id);
      const nextAlt = pickAlternativePlayer(
        activeVideo,
        playersForEpisode,
        preferredQuality,
        failedVideoIdsRef.current,
      );
      if (nextAlt && isDirectStreamPlayer(nextAlt)) {
        onChangeVideoRef.current(nextAlt);
        return true;
      }
      return false;
    };

    const recoverFromStallOrError = (reason: 'stall' | 'error', errorMessage?: string) => {
      if (!isSessionActiveRef.current) return;
      clearStallWatchdog();
      captureResumeBeforeRecovery();

      const retryKey = `${activeVideo.video_id}:${launchSeqRef.current}`;
      const canRetrySameSource =
        isDirectStreamPlayer(activeVideo) &&
        (reason === 'stall'
          ? stallRetryCountRef.current < 1
          : retriedVideoKeyRef.current !== retryKey);

      if (canRetrySameSource) {
        if (reason === 'stall') {
          stallRetryCountRef.current += 1;
        } else {
          retriedVideoKeyRef.current = retryKey;
        }
        console.log(
          `[Player] Recovering from ${reason} on video ${activeVideo.video_id} at ${Math.floor(pendingResumeSecRef.current)}s (fresh resolve)`,
        );
        loadedSourceRef.current = { key: null, ready: false, promise: null };
        invalidateResolvedStream(activeVideo.video_id);
        const seq = launchSeqRef.current;

        void withResolveTimeout(
          resolveVideoStream(activeVideo, animeId, {
            force: true,
            preferredQuality: preferredQuality || undefined,
          }),
          8000,
        )
          .then((fresh) => {
            if (seq !== launchSeqRef.current || !isSessionActiveRef.current) return;
            setResolved(fresh);
            if (fresh.unsupportedDirectHlsReason || fresh.qualities.length === 0) {
              if (tryFailoverFromPlaybackError()) return;
              if (inFullscreenRef.current) {
                inFullscreenRef.current = false;
                void videoViewRef.current?.exitFullscreen().catch(() => {});
              }
              handleUnsupportedDirectHls(fresh);
              return;
            }
            void playStreamNatively(fresh, seq);
          })
          .catch((err) => {
            if (seq !== launchSeqRef.current || !isSessionActiveRef.current) return;
            if (tryFailoverFromPlaybackError()) return;
            if (reason === 'error') {
              if (inFullscreenRef.current) {
                inFullscreenRef.current = false;
                void videoViewRef.current?.exitFullscreen().catch(() => {});
              }
              showPlayerErrorAlert(
                'Ошибка воспроизведения',
                err instanceof Error ? err.message : errorMessage || 'Поток недоступен.',
              );
            }
          });
        return;
      }

      if (tryFailoverFromPlaybackError()) {
        console.log(`[Player] Failing over to alternative source after ${reason}`);
        return;
      }

      if (reason === 'error') {
        if (inFullscreenRef.current) {
          inFullscreenRef.current = false;
          void videoViewRef.current?.exitFullscreen().catch(() => {});
        }
        showPlayerErrorAlert(
          'Ошибка воспроизведения',
          errorMessage || 'Не удалось воспроизвести видеопоток. Попробуйте другую озвучку.',
        );
      }
    };

    const armStallWatchdog = (delayMs: number) => {
      if (isAppOffline() || !isSessionActiveRef.current) return;
      if (stallWatchdogTimerRef.current) return;
      const armedAtTime = lastAdvancedTimeRef.current;
      const armedSeq = launchSeqRef.current;
      stallWatchdogTimerRef.current = setTimeout(() => {
        stallWatchdogTimerRef.current = null;
        if (
          armedSeq !== launchSeqRef.current ||
          !isSessionActiveRef.current ||
          (!inFullscreenRef.current && !inPictureInPictureRef.current)
        ) {
          return;
        }
        // Only treat as a real stall if AVPlayer is still waiting/loading and time hasn't advanced
        // (user pause sets AVPlayer timeControlStatus=.paused -> status='readyToPlay', never 'loading').
        let stillLoading = false;
        try {
          stillLoading = player.status === 'loading' || (!player.playing && player.status === 'idle');
        } catch {
          return;
        }
        if (stillLoading && Math.abs(lastAdvancedTimeRef.current - armedAtTime) < 0.25) {
          recoverFromStallOrError('stall');
        }
      }, delayMs);
    };

    armStallWatchdogRef.current = armStallWatchdog;

    const sub = player.addListener('statusChange', ({ status, error }) => {
      if (status === 'readyToPlay' && isSessionActiveRef.current) {
        clearStallWatchdog();
        if (pendingResumeSecRef.current > 0) {
          const dur = Number.isFinite(player.duration) ? player.duration : 0;
          const target =
            dur > 15 ? Math.min(pendingResumeSecRef.current, dur - 5) : pendingResumeSecRef.current;
          pendingResumeSecRef.current = 0;
          const cur = Number.isFinite(player.currentTime) ? player.currentTime : 0;
          // Only seek if pre-seek before safePlay() didn't already land at the target timecode
          if (Math.abs(cur - target) > 4) {
            safeSeek(target);
          }
        }
        if (wantsAutoPlayRef.current) {
          if (inFullscreenRef.current || inPictureInPictureRef.current) {
            wantsAutoPlayRef.current = false;
            safeSetMuted(false);
            safePlay();
          } else {
            // Fullscreen hasn't opened yet: NEVER play audio invisibly — nudge fullscreen presentation instead
            void videoViewRef.current?.enterFullscreen().catch(() => {});
          }
        }
        return;
      }
      if (status === 'loading' && isSessionActiveRef.current) {
        if (inFullscreenRef.current || inPictureInPictureRef.current) {
          armStallWatchdog(10_000);
        }
        return;
      }
      if (status !== 'error' || !isSessionActiveRef.current) return;
      recoverFromStallOrError('error', error?.message);
    });
    return () => {
      armStallWatchdogRef.current = null;
      clearStallWatchdog();
      sub.remove();
    };
  }, [
    activeVideo,
    animeId,
    clearStallWatchdog,
    episodeNumber,
    flushWatchProgress,
    handleUnsupportedDirectHls,
    playStreamNatively,
    player,
    playersForEpisode,
    preferredQuality,
    safeClearSource,
    safePlay,
    safeSeek,
    safeSetMuted,
    showPlayerErrorAlert,
    visible,
  ]);

  // Background auto-skip opening inside native AVPlayerViewController
  const openingSkip = resolved?.skips?.opening;
  useEffect(() => {
    if (!visible || !openingSkip || autoSkippedRef.current) return;
    const prefs = readAppPreferences();
    if (!prefs.autoSkipOpening) return;
    const t = timeUpdate.currentTime ?? 0;
    if (t >= openingSkip.start && t < openingSkip.end - 2) {
      autoSkippedRef.current = true;
      safeSeek(openingSkip.end);
    }
  }, [openingSkip, safeSeek, timeUpdate.currentTime, visible]);

  // Continuous watch progress tracking (local every 5s + throttled YummyAnime cloud sync)
  useEffect(() => {
    if (!visible || !activeVideo || activeVideo.video_id <= 0) return;
    const t = timeUpdate.currentTime ?? 0;
    if (!Number.isFinite(t) || t <= 0) return;
    if (pendingResumeSecRef.current > 0 && t < 4) {
      const dur = Number.isFinite(player.duration) ? player.duration : 0;
      const target =
        dur > 15 ? Math.min(pendingResumeSecRef.current, dur - 5) : pendingResumeSecRef.current;
      pendingResumeSecRef.current = 0;
      safeSeek(target);
      return;
    }
    lastObservedTimeRef.current = t;
    if (Math.abs(t - lastAdvancedTimeRef.current) >= 0.25) {
      lastAdvancedTimeRef.current = t;
      clearStallWatchdog();
    }
    try {
      if (Number.isFinite(player.duration) && player.duration > 0) {
        lastObservedDurationRef.current = player.duration;
      }
    } catch {
      // Ignore released player
    }
    if (t < MIN_WATCH_RECORD_SEC) return;
    const now = Date.now();
    if (now - lastProgressPersistAtRef.current >= 10000) {
      lastProgressPersistAtRef.current = now;
      flushWatchProgress(false, true);
    }
  }, [activeVideo, clearStallWatchdog, flushWatchProgress, player, safeSeek, timeUpdate.currentTime, visible]);

  // Background auto-advance to next episode without leaving native fullscreen
  useEffect(() => {
    if (!visible) return;
    const sub = player.addListener('playToEnd', () => {
      flushWatchProgress(true, true);
      const prefs = readAppPreferences();
      if (prefs.autoNextEpisode && nextEpisodeVideo) {
        onChangeVideoRef.current(nextEpisodeVideo);
      }
    });
    return () => sub.remove();
  }, [flushWatchProgress, nextEpisodeVideo, player, visible]);

  return (
    <>
      {/* Strictly 100% Native Apple iOS AVPlayerViewController host */}
      <View pointerEvents="none" style={styles.hiddenHost}>
        <VideoView
          key={viewKey}
          ref={videoViewRef}
          player={player}
          nativeControls
          contentFit="contain"
          allowsPictureInPicture
          startsPictureInPictureAutomatically
          fullscreenOptions={{
            enable: true,
            orientation: 'default',
            autoExitOnRotate: false,
            keepFullscreenOnPiPStop: 'always',
          }}
          onFullscreenEnter={handleFullscreenEnter}
          onFullscreenExit={handleFullscreenExit}
          onPictureInPictureStart={handlePictureInPictureStart}
          onPictureInPictureStop={handlePictureInPictureStop}
          style={styles.hiddenVideo}
        />
      </View>

      {/* Brief Liquid Glass pill while resolving direct .m3u8 stream (~150-300ms if not prewarmed) */}
      {visible && !!loadingLabel && (
        <Pressable onPress={finishAndClose} style={styles.loadingOverlay}>
          <GlassView
            glassEffectStyle="regular"
            colorScheme="dark"
            tintColor="rgba(28, 28, 30, 0.72)"
            style={styles.loadingPill}>
            <NativeSpinner />
            <ThemedText type="footnote" style={styles.loadingText}>
              {loadingLabel}
            </ThemedText>
          </GlassView>
        </Pressable>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  hiddenHost: {
    position: 'absolute',
    width: 2,
    height: 2,
    opacity: 0.02,
    left: 0,
    top: 0,
  },
  hiddenVideo: {
    width: 2,
    height: 2,
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
    zIndex: 50,
  },
  loadingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 24,
    overflow: 'hidden',
  },
  loadingText: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
});
