import { Image } from 'expo-image';
import { useSyncExternalStore } from 'react';
import { Platform, Settings } from 'react-native';

import { extractAksorStream, resolveAksorQualityUrl } from '@/api/extractors/aksor';
import {
  buildSkipsFromVideo,
  fetchWithTimeout,
  formatQualityBadge,
  getMaxQualityHeight,
  getOrigin,
  IOS_SAFARI_UA,
  normalizeProtocol,
  normalizeStandardHeight,
  type ExtractorCallbacks,
  type ResolvedStream,
  type SkipInterval,
  type StreamContentType,
  type StreamQuality,
  type TimelineThumbnails,
} from '@/api/extractors/common';
import { extractCvhStream, prewarmCvhPlaylistFromVideos } from '@/api/extractors/cvh';
import { extractKodikStream, fetchKodikPreviewOnly } from '@/api/extractors/kodik';
import { extractVkStream } from '@/api/extractors/vk';
import { extractYouTubeVideoId, openYouTubeVideoInApp } from '@/api/extractors/youtube';
import { fetchAnimeDetail, normalizeIframeUrl, type YaniAnimeVideo } from '@/api/yani';
import { normalizeDubKey } from '@/utils/playback-preferences';

import { preconnectNativeHosts } from '../../modules/local-hls-server';

export {
  extractYouTubeVideoId,
  formatQualityBadge,
  getMaxQualityHeight,
  normalizeStandardHeight,
  openYouTubeVideoInApp,
  resolveAksorQualityUrl,
};
export type {
  ResolvedStream,
  SkipInterval,
  StreamContentType,
  StreamQuality,
  TimelineThumbnails,
};

const STREAM_TTL_MS = 15 * 60 * 1000;
const streamCache = new Map<number, ResolvedStream>();
const streamInflight = new Map<number, Promise<ResolvedStream>>();
const streamListeners = new Set<() => void>();

export function subscribeResolvedStreams(listener: () => void): () => void {
  streamListeners.add(listener);
  return () => streamListeners.delete(listener);
}

function notifyStreamListeners() {
  for (const l of streamListeners) {
    l();
  }
}

export function getCachedResolvedStream(videoId: number): ResolvedStream | undefined {
  const cached = streamCache.get(videoId);
  if (!cached) return undefined;
  if (Date.now() - cached.resolvedAt > STREAM_TTL_MS) {
    streamCache.delete(videoId);
    return undefined;
  }
  return cached;
}

export function invalidateResolvedStream(videoId: number): void {
  streamCache.delete(videoId);
}

/**
 * Fast, reliable native HLS/DASH direct players only (Alloha is intentionally excluded).
 * Supported: CVH (1080p), Aksor (1080p), VK (1080p), Kodik (720p).
 */
export function isDirectStreamPlayer(video?: YaniAnimeVideo | null): boolean {
  if (!video) return false;
  const pid = video.data?.player_id;
  if (pid === 2) return false; // Exclude Alloha
  if (pid === 3 || pid === 4 || pid === 1 || pid === 8) return true;
  const url = normalizeIframeUrl(video.iframe_url).toLowerCase();
  if (url.includes('alloha')) return false;
  return (
    url.includes('iframecvh') ||
    url.includes('kodik') ||
    url.includes('aksor') ||
    url.includes('vkvideo') ||
    url.includes('iframevk')
  );
}

export function filterPlayableVideos(videos: YaniAnimeVideo[]): YaniAnimeVideo[] {
  return videos.filter((v) => isDirectStreamPlayer(v));
}

export function getCanonicalDubKey(videoOrLabel?: YaniAnimeVideo | string | null): string {
  if (!videoOrLabel) return '';
  if (typeof videoOrLabel === 'string') return normalizeDubKey(videoOrLabel);
  return normalizeDubKey(videoOrLabel.data?.dubbing?.trim() || 'Оригинал');
}

/**
 * Estimates maximum vertical resolution for a video source before stream resolution:
 * - Uses real resolved height once cached
 * - CVH / Aksor / VK serve up to 1080p
 * - Kodik serves up to 720p
 */
export function estimateVideoMaxHeight(video?: YaniAnimeVideo | null): number {
  if (!video) return 0;
  const cached = getCachedResolvedStream(video.video_id);
  if (cached) {
    const detected = getMaxQualityHeight(cached);
    if (detected > 0) return detected;
  }
  const pid = video.data?.player_id;
  const url = normalizeIframeUrl(video.iframe_url).toLowerCase();
  if (pid === 3 || url.includes('iframecvh')) return 1080;
  if (pid === 1 || url.includes('aksor')) return 1080;
  if (pid === 8 || url.includes('vkvideo') || url.includes('iframevk')) return 1080;
  if (pid === 4 || url.includes('kodik')) return 720;
  return 0;
}

function getPlayerPriorityForQuality(video: YaniAnimeVideo, preferredQuality = 0): number {
  const pid = video.data?.player_id;
  const url = normalizeIframeUrl(video.iframe_url).toLowerCase();
  const isCvh = pid === 3 || url.includes('iframecvh');
  const isAksor = pid === 1 || url.includes('aksor');
  const isVk = pid === 8 || url.includes('vkvideo') || url.includes('iframevk');
  const isKodik = pid === 4 || url.includes('kodik');

  // Auto (0) or 1080p+: maximize quality first (CVH -> Aksor -> VK -> Kodik)
  if (preferredQuality === 0 || preferredQuality >= 1080) {
    if (isCvh) return 1;
    if (isAksor) return 2;
    if (isVk) return 3;
    if (isKodik) return 4;
    return 99;
  }

  // <= 720p explicitly requested in Settings: prioritize fastest low-latency sources
  if (isCvh) return 1;
  if (isKodik) return 2;
  if (isAksor) return 3;
  if (isVk) return 4;
  return 99;
}

/**
 * Automatically chooses the best fast player for a given episode & dubbing pool
 * based on the user's preferred video quality, with zero manual player selection.
 */
export function pickBestVideoForQuality(
  candidates: YaniAnimeVideo[],
  preferredQuality = 0,
  excludeVideoIds?: ReadonlySet<number>,
): YaniAnimeVideo | null {
  const eligible = candidates.filter(
    (v) =>
      isDirectStreamPlayer(v) && (!excludeVideoIds || !excludeVideoIds.has(v.video_id)),
  );
  if (eligible.length === 0) return null;
  if (eligible.length === 1) return eligible[0];

  return [...eligible].sort((a, b) => {
    const pa = getPlayerPriorityForQuality(a, preferredQuality);
    const pb = getPlayerPriorityForQuality(b, preferredQuality);
    if (pa !== pb) return pa - pb;
    const ca = getCachedResolvedStream(a.video_id) ? 0 : 1;
    const cb = getCachedResolvedStream(b.video_id) ? 0 : 1;
    return ca - cb;
  })[0];
}

// ---------------------------------------------------------------------------
// Real episode frame thumbnails shared across dubbings/players for the same episode
// Persisted in iOS NSUserDefaults so cold starts resolve previews in 0ms.
// ---------------------------------------------------------------------------
const EPISODE_PREVIEWS_STORAGE_KEY = 'anipocket_episode_previews_v1';
const MAX_PERSISTED_PREVIEWS = 300;
const previewByEpisodeKey = new Map<string, string>();
const previewByVideoId = new Map<number, string>();
const previewInflightKeys = new Set<string>();
const previewListeners = new Set<() => void>();
let previewPersistTimer: ReturnType<typeof setTimeout> | null = null;

function hydratePersistedPreviews() {
  if (Platform.OS !== 'ios') return;
  try {
    const raw = Settings.get(EPISODE_PREVIEWS_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.startsWith('http')) {
        previewByEpisodeKey.set(k, v);
      }
    }
  } catch {
    // Ignore corrupted preview cache
  }
}

hydratePersistedPreviews();

function schedulePersistPreviews() {
  if (Platform.OS !== 'ios') return;
  if (previewPersistTimer) return;
  previewPersistTimer = setTimeout(() => {
    previewPersistTimer = null;
    try {
      const entries = Array.from(previewByEpisodeKey.entries());
      const trimmed =
        entries.length > MAX_PERSISTED_PREVIEWS
          ? entries.slice(entries.length - MAX_PERSISTED_PREVIEWS)
          : entries;
      Settings.set({
        [EPISODE_PREVIEWS_STORAGE_KEY]: JSON.stringify(Object.fromEntries(trimmed)),
      });
    } catch {
      // Ignore storage write errors
    }
  }, 250);
}

export function subscribeEpisodePreviews(listener: () => void): () => void {
  previewListeners.add(listener);
  return () => previewListeners.delete(listener);
}

function notifyPreviewListeners() {
  for (const l of previewListeners) {
    l();
  }
}

export function getEpisodePreviewUrl(
  animeId: number,
  episodeNumber: string,
  videoId?: number,
): string | undefined {
  if (videoId && previewByVideoId.has(videoId)) {
    return previewByVideoId.get(videoId);
  }
  return previewByEpisodeKey.get(`${animeId}:${episodeNumber.trim()}`);
}

export function useEpisodePreviewUrl(
  animeId: number,
  episodeNumber: string,
  videoId?: number,
): string | undefined {
  return useSyncExternalStore(
    subscribeEpisodePreviews,
    () => getEpisodePreviewUrl(animeId, episodeNumber, videoId),
    () => getEpisodePreviewUrl(animeId, episodeNumber, videoId),
  );
}

export function invalidateEpisodePreview(
  animeId: number,
  episodeNumber: string,
  videoId?: number,
): void {
  let changed = false;
  if (videoId && previewByVideoId.delete(videoId)) {
    changed = true;
  }
  const epKey = `${animeId}:${episodeNumber.trim()}`;
  if (previewByEpisodeKey.delete(epKey)) {
    changed = true;
    schedulePersistPreviews();
  }
  if (changed) notifyPreviewListeners();
}

function storeEpisodePreview(
  animeId: number | undefined,
  episodeNumber: string | undefined,
  videoId: number,
  url?: string,
) {
  if (!url) return;
  const clean = normalizeProtocol(url);
  if (!clean) return;
  let changed = false;
  if (previewByVideoId.get(videoId) !== clean) {
    previewByVideoId.set(videoId, clean);
    changed = true;
  }
  if (animeId && episodeNumber) {
    const epKey = `${animeId}:${episodeNumber.trim()}`;
    if (previewByEpisodeKey.get(epKey) !== clean) {
      // Re-insert so Map iteration order tracks most-recently-stored entries for LRU trimming
      previewByEpisodeKey.delete(epKey);
      previewByEpisodeKey.set(epKey, clean);
      changed = true;
      schedulePersistPreviews();
    }
  }
  if (changed) {
    // Warm SDWebImage disk + memory cache immediately so next cold start is 0ms
    void Image.prefetch([clean], 'memory-disk').catch(() => false);
    notifyPreviewListeners();
  }
}

const extractorCallbacks: ExtractorCallbacks = {
  onPreview: storeEpisodePreview,
  onUpdateStream: (videoId, updated) => {
    streamCache.set(videoId, updated);
    notifyStreamListeners();
  },
};

// ---------------------------------------------------------------------------
// Zero-cache DNS + TCP + TLS 1.3 + HTTP/2/HTTP/3 Preconnect & Preview Pause Gate
// ---------------------------------------------------------------------------
const lastJsPreconnectAt = new Map<string, number>();

export function preconnectOrigins(rawUrls: string[]): void {
  const uniqueOrigins = Array.from(
    new Set(
      rawUrls
        .map((u) => getOrigin(normalizeProtocol(u), ''))
        .filter((o) => o.startsWith('https://')),
    ),
  );
  if (uniqueOrigins.length === 0) return;

  // 1. Warm native Swift URLSession pool (used by Kodik, CVH, Aksor, VK native resolvers)
  preconnectNativeHosts(uniqueOrigins);

  // 2. Warm JS/RN NSURLSession pool (used by Aksor, VK, YouTube, Yani API)
  const now = Date.now();
  for (const origin of uniqueOrigins) {
    const prev = lastJsPreconnectAt.get(origin) ?? 0;
    if (now - prev < 40_000) continue;
    lastJsPreconnectAt.set(origin, now);
    void fetchWithTimeout(
      `${origin}/`,
      { method: 'HEAD', headers: { 'User-Agent': IOS_SAFARI_UA } },
      3000,
    ).catch(() => {});
  }
}

export function preconnectPlayersForVideos(videos: YaniAnimeVideo[]): void {
  const origins: string[] = [];
  for (const v of videos) {
    if (!isDirectStreamPlayer(v)) continue;
    const pid = v.data?.player_id;
    const url = normalizeIframeUrl(v.iframe_url);
    if (pid === 3 || url.includes('iframeCVH')) {
      origins.push('https://plapi.cdnvideohub.com');
    } else if (pid === 1 || url.includes('aksor')) {
      origins.push('https://player.aksor.tv');
    } else if (pid === 8 || url.includes('vkvideo') || url.includes('iframeVK')) {
      origins.push('https://vkvideo.ru');
    } else if (url) {
      origins.push(url);
    }
  }
  preconnectOrigins(origins);
}

let playbackPriorityActive = false;
const previewResumeWaiters = new Set<() => void>();

/**
 * Pauses background episode preview fetches while video playback is resolving/buffering
 * so 100% of network bandwidth & sockets serve the active video stream.
 */
export function setPlaybackPriorityActive(active: boolean): void {
  playbackPriorityActive = active;
  if (!active) {
    for (const resume of previewResumeWaiters) {
      resume();
    }
    previewResumeWaiters.clear();
  }
}

function waitIfPlaybackPriority(): Promise<void> {
  if (!playbackPriorityActive) return Promise.resolve();
  return new Promise((resolve) => {
    previewResumeWaiters.add(resolve);
  });
}

// ---------------------------------------------------------------------------
// Unified stream resolution entry point
// ---------------------------------------------------------------------------
export async function resolveVideoStream(
  video: YaniAnimeVideo,
  animeId?: number,
  options?: {
    force?: boolean;
    preferredQuality?: number;
  },
): Promise<ResolvedStream> {
  if (!options?.force) {
    const cached = getCachedResolvedStream(video.video_id);
    if (cached && cached.qualities.length > 0) {
      return cached;
    }
    const inflight = streamInflight.get(video.video_id);
    if (inflight) {
      return inflight;
    }
  } else {
    streamCache.delete(video.video_id);
  }

  const pid = video.data?.player_id;
  const url = normalizeIframeUrl(video.iframe_url);

  const task = (async (): Promise<ResolvedStream> => {
    let resolved: ResolvedStream;
    if (pid === 4 || url.includes('kodik')) {
      resolved = await extractKodikStream(video, animeId, extractorCallbacks);
    } else if (pid === 3 || url.includes('iframeCVH')) {
      resolved = await extractCvhStream(video, animeId, extractorCallbacks);
    } else if (pid === 1 || url.includes('aksor')) {
      resolved = await extractAksorStream(video, options?.preferredQuality);
    } else if (pid === 8 || url.includes('vkvideo') || url.includes('iframeVK') || url.includes('vk.com/video')) {
      resolved = await extractVkStream(video, animeId, extractorCallbacks);
    } else {
      resolved = {
        videoId: video.video_id,
        playerId: pid ?? 0,
        playerName: video.data?.player ?? 'Плеер',
        qualities: [],
        defaultQualityIndex: 0,
        skips: buildSkipsFromVideo(video),
        unsupportedDirectHlsReason: 'Этот источник не поддерживает прямой HLS (.m3u8) поток.',
        iframeUrl: url,
        resolvedAt: Date.now(),
      };
    }

    if (resolved.qualities.length > 0) {
      streamCache.set(video.video_id, resolved);
      notifyStreamListeners();
      // Warm DNS + TCP + TLS 1.3 to the actual HLS video CDN host immediately
      const cdnUrls = resolved.qualities
        .slice(0, 2)
        .map((q) => q.url)
        .filter((u) => u.startsWith('https://'));
      if (cdnUrls.length > 0) {
        preconnectOrigins(cdnUrls);
      }
    }
    return resolved;
  })().finally(() => {
    streamInflight.delete(video.video_id);
  });

  streamInflight.set(video.video_id, task);
  return task;
}

// ---------------------------------------------------------------------------
// Background low-priority prefetcher for Episode 1 stream + episode thumbnails
// ---------------------------------------------------------------------------
const PREVIEW_PRIORITY = (pid: number) =>
  pid === 4 ? 1 : pid === 3 ? 2 : pid === 9 ? 3 : pid === 8 ? 4 : 99;

async function fetchSingleEpisodePreview(
  animeId: number,
  candidates: YaniAnimeVideo | YaniAnimeVideo[],
): Promise<void> {
  const list = Array.isArray(candidates) ? candidates : [candidates];
  if (list.length === 0) return;
  const first = list[0];
  const epNum = (first.number || String(first.index)).trim();
  const epKey = `${animeId}:${epNum}`;
  if (getEpisodePreviewUrl(animeId, epNum, first.video_id) || previewInflightKeys.has(epKey)) {
    return;
  }
  previewInflightKeys.add(epKey);
  try {
    for (const v of list) {
      if (getEpisodePreviewUrl(animeId, epNum, v.video_id)) break;
      const pid = v.data?.player_id;
      const url = normalizeIframeUrl(v.iframe_url);
      try {
        if (pid === 9) {
          const ytId = extractYouTubeVideoId(url);
          if (ytId) {
            storeEpisodePreview(
              animeId,
              epNum,
              v.video_id,
              `https://img.youtube.com/vi/${ytId}/mqdefault.jpg`,
            );
          }
        } else if (pid === 4) {
          const thumb = await fetchKodikPreviewOnly(url);
          if (thumb) storeEpisodePreview(animeId, epNum, v.video_id, thumb);
        } else if (pid === 3 || pid === 8) {
          await resolveVideoStream(v, animeId);
        }
      } catch {
        // Try next player candidate for this episode
      }
      if (getEpisodePreviewUrl(animeId, epNum, v.video_id)) break;
    }
  } finally {
    previewInflightKeys.delete(epKey);
  }
}

/**
 * Lazy on-scroll preview loader for specific episode numbers.
 */
export function prefetchPreviewsForEpisodeNumbers(
  animeId: number,
  allVideos: YaniAnimeVideo[],
  episodeNumbers: string[],
): void {
  if (!animeId || episodeNumbers.length === 0) return;
  const wanted = new Set(episodeNumbers.map((n) => n.trim()));
  const candidatesByEp = new Map<string, YaniAnimeVideo[]>();

  for (const v of allVideos) {
    const ep = (v.number || String(v.index)).trim();
    if (!wanted.has(ep)) continue;
    if (getEpisodePreviewUrl(animeId, ep, v.video_id)) continue;
    const p = PREVIEW_PRIORITY(v.data?.player_id ?? 0);
    if (p >= 99) continue;
    const arr = candidatesByEp.get(ep) ?? [];
    // Keep at most one candidate per player_id to try distinct sources as fallback
    const pid = v.data?.player_id ?? 0;
    if (!arr.some((item) => (item.data?.player_id ?? 0) === pid)) {
      arr.push(v);
      candidatesByEp.set(ep, arr);
    }
  }

  const queue = Array.from(candidatesByEp.values()).map((arr) =>
    arr.sort(
      (a, b) => PREVIEW_PRIORITY(a.data?.player_id ?? 0) - PREVIEW_PRIORITY(b.data?.player_id ?? 0),
    ),
  );
  if (queue.length === 0) return;

  let cursor = 0;
  const concurrency = Math.min(3, queue.length);
  void Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < queue.length) {
        await waitIfPlaybackPriority();
        const candidates = queue[cursor++];
        if (candidates) await fetchSingleEpisodePreview(animeId, candidates);
      }
    }),
  );
}

const prefetchedContinuePreviewKeys = new Set<string>();

/**
 * Background episode-frame prefetcher for "Continue Watching" & History cards
 * that do not yet have a cached thumbnail (or whose cached thumbnail failed to load).
 */
export function prefetchContinueEpisodePreviews(
  entries: readonly { animeId: number; episodeNumber: string; videoId?: number }[],
  force = false,
): void {
  if (entries.length === 0) return;

  const epsByAnime = new Map<number, string[]>();
  for (const entry of entries) {
    const ep = entry.episodeNumber.trim();
    if (!entry.animeId || !ep) continue;
    const epKey = `${entry.animeId}:${ep}`;
    if (force) {
      invalidateEpisodePreview(entry.animeId, ep, entry.videoId);
      prefetchedContinuePreviewKeys.delete(epKey);
    } else if (
      getEpisodePreviewUrl(entry.animeId, ep, entry.videoId) ||
      prefetchedContinuePreviewKeys.has(epKey)
    ) {
      continue;
    }
    prefetchedContinuePreviewKeys.add(epKey);
    const list = epsByAnime.get(entry.animeId) ?? [];
    if (!list.includes(ep)) {
      list.push(ep);
      epsByAnime.set(entry.animeId, list);
    }
  }

  const tasks = Array.from(epsByAnime.entries());
  if (tasks.length === 0) return;

  let cursor = 0;
  const concurrency = Math.min(2, tasks.length);
  void Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < tasks.length) {
        await waitIfPlaybackPriority();
        const next = tasks[cursor++];
        if (!next) break;
        const [animeId, epNumbers] = next;
        try {
          const detail = await fetchAnimeDetail(animeId);
          const allVideos = detail.videos ?? [];
          if (allVideos.length > 0) {
            prefetchPreviewsForEpisodeNumbers(animeId, allVideos, epNumbers);
          }
        } catch {
          for (const ep of epNumbers) {
            prefetchedContinuePreviewKeys.delete(`${animeId}:${ep}`);
          }
        }
      }
    }),
  );
}

/**
 * Background prefetcher when opening an anime page:
 * 1. Immediately pre-warms CVH playlist (1 call per anime -> 150ms per episode).
 * 2. Resolves Episode 1 first with zero network contention (instant Play + real max quality).
 * 3. Loads initial episode thumbnails; further episodes load automatically on scroll.
 */
export function prefetchAnimeStreamsAndPreviews(
  animeId: number,
  allVideos: YaniAnimeVideo[],
  primaryFirstVideo?: YaniAnimeVideo | null,
  maxThumbEpisodes = 10,
  preferredQuality?: number,
): () => void {
  let cancelled = false;

  // Zero-cache DNS + TLS + HTTP/2/HTTP/3 preconnect for all player domains on this anime
  preconnectPlayersForVideos(allVideos);

  // Pre-warm CVH playlist once per anime in the background
  prewarmCvhPlaylistFromVideos(allVideos);

  // Silently pre-resolve Episode 1 (fast direct player -> ~0ms Play tap!)
  const firstStreamPromise =
    primaryFirstVideo && isDirectStreamPlayer(primaryFirstVideo)
      ? resolveVideoStream(primaryFirstVideo, animeId, {
          preferredQuality,
        }).catch(() => null)
      : Promise.resolve(null);

  const bestPerEpisode = new Map<string, YaniAnimeVideo>();
  for (const v of allVideos) {
    const p = PREVIEW_PRIORITY(v.data?.player_id ?? 0);
    if (p >= 99) continue;
    const ep = (v.number || String(v.index)).trim();
    const existing = bestPerEpisode.get(ep);
    if (!existing || p < PREVIEW_PRIORITY(existing.data?.player_id ?? 0)) {
      bestPerEpisode.set(ep, v);
    }
  }

  const ordered = Array.from(bestPerEpisode.entries())
    .sort((a, b) => {
      const na = parseFloat(a[0]);
      const nb = parseFloat(b[0]);
      if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
      return a[1].index - b[1].index;
    })
    .slice(0, maxThumbEpisodes)
    .map(([, v]) => v);

  // Find the 2nd episode in the same canonical dubbing (automatically picking best quality source)
  const secondVideo: YaniAnimeVideo | null = (() => {
    if (!primaryFirstVideo) return null;
    const targetDubKey = getCanonicalDubKey(primaryFirstVideo);
    const firstNum = (primaryFirstVideo.number || String(primaryFirstVideo.index)).trim();
    const sameDub = allVideos.filter(
      (v) => isDirectStreamPlayer(v) && getCanonicalDubKey(v) === targetDubKey,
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
    const idx = sorted.findIndex(([num]) => num === firstNum);
    if (idx < 0 || idx >= sorted.length - 1) return null;
    return pickBestVideoForQuality(sorted[idx + 1][1], preferredQuality ?? 0);
  })();

  void firstStreamPromise.then(async () => {
    if (cancelled) return;

    // Silently pre-resolve Episode 2 (URL + CDN TLS) in the background after Episode 1,
    // pausing if active video playback starts so it never contends for sockets or bandwidth.
    if (secondVideo && isDirectStreamPlayer(secondVideo)) {
      await waitIfPlaybackPriority();
      if (!cancelled) {
        void resolveVideoStream(secondVideo, animeId, { preferredQuality }).catch(() => {});
      }
    }

    if (cancelled) return;
    const concurrency = 2;
    let cursor = 0;

    async function worker() {
      while (!cancelled && cursor < ordered.length) {
        await waitIfPlaybackPriority();
        if (cancelled) break;
        const v = ordered[cursor++];
        if (!v) break;
        await fetchSingleEpisodePreview(animeId, v);
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  });

  return () => {
    cancelled = true;
  };
}

const prewarmedContinueKeys = new Set<string>();

/**
 * Silently pre-fetches anime detail + pre-resolves the exact resume/next episode stream
 * for a "Continue Watching" or History card so tapping it launches fullscreen in ~0ms.
 */
export function prewarmContinueWatchingEntry(params: {
  animeId: number;
  videoId?: number;
  episodeNumber?: string;
  watched?: boolean;
  preferredQuality?: number;
  resolveStream?: boolean;
}): void {
  const { animeId, videoId, episodeNumber, watched, preferredQuality, resolveStream = true } = params;
  if (!animeId) return;

  const key = `${animeId}:${videoId ?? 0}:${episodeNumber ?? ''}:${resolveStream ? 1 : 0}`;
  if (prewarmedContinueKeys.has(key)) return;
  prewarmedContinueKeys.add(key);

  void fetchAnimeDetail(animeId)
    .then((detail) => {
      const allVideos = detail.videos ?? [];
      const playable = filterPlayableVideos(allVideos);
      if (playable.length === 0) return;

      preconnectPlayersForVideos(playable);
      prewarmCvhPlaylistFromVideos(playable);

      if (episodeNumber && !getEpisodePreviewUrl(animeId, episodeNumber, videoId)) {
        prefetchPreviewsForEpisodeNumbers(animeId, allVideos, [episodeNumber]);
      }

      if (!resolveStream) return;

      const qPref = preferredQuality ?? 0;
      const savedExact = videoId && videoId > 0 ? allVideos.find((v) => v.video_id === videoId) : undefined;
      const savedDubKey = savedExact ? getCanonicalDubKey(savedExact) : '';

      let target: YaniAnimeVideo | null = null;
      if (!watched && savedExact && isDirectStreamPlayer(savedExact)) {
        target = savedExact;
      }
      if (!target && !watched && episodeNumber) {
        const epMatches = playable.filter(
          (v) => (v.number || String(v.index)).trim() === episodeNumber.trim(),
        );
        const sameDubEp = savedDubKey
          ? epMatches.filter((v) => getCanonicalDubKey(v) === savedDubKey)
          : [];
        target = pickBestVideoForQuality(sameDubEp.length > 0 ? sameDubEp : epMatches, qPref);
      }
      if (!target && watched) {
        const prevNum = parseFloat((savedExact?.number || episodeNumber || '').trim());
        const pool = savedDubKey
          ? playable.filter((v) => getCanonicalDubKey(v) === savedDubKey)
          : playable;
        const nextCandidates = pool.filter((v) => {
          const n = parseFloat((v.number || String(v.index)).trim());
          return !Number.isNaN(prevNum) && !Number.isNaN(n) && n > prevNum;
        });
        if (nextCandidates.length > 0) {
          nextCandidates.sort((a, b) => {
            const na = parseFloat((a.number || String(a.index)).trim());
            const nb = parseFloat((b.number || String(b.index)).trim());
            return na - nb;
          });
          const nextNum = (nextCandidates[0].number || String(nextCandidates[0].index)).trim();
          const sameEp = nextCandidates.filter(
            (v) => (v.number || String(v.index)).trim() === nextNum,
          );
          target = pickBestVideoForQuality(sameEp, qPref);
        }
      }
      if (!target || !isDirectStreamPlayer(target)) return;
      if (getCachedResolvedStream(target.video_id)) return;

      void resolveVideoStream(target, animeId, {
        preferredQuality: preferredQuality || undefined,
      }).catch(() => {});
    })
    .catch(() => {
      prewarmedContinueKeys.delete(key);
    });
}
