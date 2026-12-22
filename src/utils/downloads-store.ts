import { useMemo, useSyncExternalStore } from 'react';
import { Alert, Platform, Settings } from 'react-native';

import {
  ensureLocalOfflineServer,
  cancelOfflineDownloadNative,
  deleteAllOfflineDownloadsNative,
  deleteOfflineDownloadNative,
  getOfflineStorageStatsNative,
  hasNativeOfflineDownloader,
  pauseOfflineDownloadNative,
  resolveCompletedDownloadNative,
  startOfflineDownloadNative,
  subscribeNativeDownloadUpdates,
  type NativeOfflineDownloadUpdate,
} from '../../modules/local-hls-server';
import {
  getCanonicalDubKey,
  getEpisodePreviewUrl,
  isDirectStreamPlayer,
  pickBestVideoForQuality,
  resolveAksorQualityUrl,
  resolveVideoStream,
  type ResolvedStream,
  type SkipInterval,
  type StreamQuality,
} from '@/api/stream-extractor';
import type { YaniAnimeDetail, YaniAnimeVideo } from '@/api/yani';
import { readAppPreferences } from '@/utils/auth-storage';
import { formatDubLabel } from '@/utils/format-date';
import { getAppNetworkState } from '@/utils/network-status';
import { getPlaybackPreferences } from '@/utils/playback-preferences';

const DOWNLOADS_STORAGE_KEY = 'anipocket_downloads_v1';
const OFFLINE_ANIME_STORAGE_KEY = 'anipocket_offline_anime_v1';
const MAX_CONCURRENT_DOWNLOADS = 2;

export type DownloadStatus =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed';

export interface DownloadedEpisode {
  /** Stable unique ID: `${animeId}_${episodeNumber}_${dubbingKey}` */
  id: string;
  /** Sanitized filesystem folder name */
  safeId?: string;
  animeId: number;
  animeUrl?: string;
  animeTitle: string;
  posterUri: string;
  localPosterUri?: string;
  previewUri?: string;
  localPreviewUri?: string;
  episodeNumber: string;
  episodeIndex: number;
  videoId: number;
  dubbing: string;
  dubbingKey: string;
  qualityLabel: string;
  qualityHeight: number;
  duration: number;
  skips?: {
    opening?: SkipInterval;
    ending?: SkipInterval;
  };
  contentType: 'hls' | 'progressive';
  entryFile?: string;
  localFileUri?: string;
  status: DownloadStatus;
  progress: number;
  bytesDownloaded: number;
  totalBytes: number;
  error?: string;
  createdAt: number;
  completedAt?: number;
  /** Saved source video payload so Pause -> Resume or Retry can re-resolve seamlessly */
  sourceVideo: YaniAnimeVideo;
  /** Optional fallback video candidates for the same episode & dubbing */
  fallbackVideos?: YaniAnimeVideo[];
}

export interface DownloadedAnimeGroup {
  animeId: number;
  animeUrl?: string;
  animeTitle: string;
  posterUri: string;
  episodes: DownloadedEpisode[];
  completedCount: number;
  activeCount: number;
  totalBytes: number;
  dubbings: string[];
  latestAt: number;
}

export interface OfflineAnimeSnapshot {
  animeId: number;
  animeUrl?: string;
  title: string;
  posterUri: string;
  description?: string;
  year?: number;
  rating?: number;
  genres?: { id: number; title: string }[];
  typeName?: string;
  statusTitle?: string;
  episodesCount?: number;
  episodesAired?: number;
  duration?: number;
  savedAt: number;
}

export function makeDownloadId(animeId: number, episodeNumber: string, dubbingKey: string): string {
  const safeEp = episodeNumber.trim().replace(/[^a-zA-Z0-9._-]/g, '_') || '0';
  const asciiDub = dubbingKey
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 18);
  // Deterministic FNV-1a 32-bit hash ensures Cyrillic / Unicode dub names stay pure ASCII & unique
  let hash = 0x811c9dc5;
  for (let i = 0; i < dubbingKey.length; i++) {
    hash ^= dubbingKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hashHex = (hash >>> 0).toString(16).padStart(8, '0');
  return `a${animeId}_e${safeEp}_${asciiDub ? `${asciiDub}_` : ''}${hashHex}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 МБ';
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes >= gb) {
    return `${(bytes / gb).toFixed(2).replace('.', ',')} ГБ`;
  }
  if (bytes >= mb) {
    const val = bytes / mb;
    return `${val >= 100 ? Math.round(val) : val.toFixed(1).replace('.', ',')} МБ`;
  }
  return `${Math.max(1, Math.round(bytes / kb))} КБ`;
}

export interface DownloadsSnapshot {
  items: DownloadedEpisode[];
  activeItems: DownloadedEpisode[];
  completedItems: DownloadedEpisode[];
  groupedByAnime: DownloadedAnimeGroup[];
  totalBytes: number;
  isDownloadingAny: boolean;
}

// ---------------------------------------------------------------------------
// Module-level persistent state
// ---------------------------------------------------------------------------
let store: Record<string, DownloadedEpisode> = {};
let animeSnapshots: Record<number, OfflineAnimeSnapshot> = {};
let hydrated = false;
let nativeEventsBound = false;
const listeners = new Set<() => void>();
const resolvingIds = new Set<string>();
let cachedSnapshot: DownloadsSnapshot = {
  items: [],
  activeItems: [],
  completedItems: [],
  groupedByAnime: [],
  totalBytes: 0,
  isDownloadingAny: false,
};

function rebuildSnapshot(): DownloadsSnapshot {
  const items = Object.values(store).sort((a, b) => b.createdAt - a.createdAt);
  const activeItems = items.filter((e) => e.status !== 'completed');
  const completedItems = items.filter((e) => e.status === 'completed');

  const groupMap = new Map<number, DownloadedAnimeGroup>();
  for (const ep of completedItems) {
    let grp = groupMap.get(ep.animeId);
    if (!grp) {
      grp = {
        animeId: ep.animeId,
        animeUrl: ep.animeUrl,
        animeTitle: ep.animeTitle,
        posterUri: ep.localPosterUri || ep.posterUri,
        episodes: [],
        completedCount: 0,
        activeCount: 0,
        totalBytes: 0,
        dubbings: [],
        latestAt: ep.completedAt ?? ep.createdAt,
      };
      groupMap.set(ep.animeId, grp);
    }
    grp.episodes.push(ep);
    grp.completedCount += 1;
    grp.totalBytes += ep.totalBytes || ep.bytesDownloaded || 0;
    if (ep.dubbing && !grp.dubbings.includes(ep.dubbing)) {
      grp.dubbings.push(ep.dubbing);
    }
    if ((ep.completedAt ?? ep.createdAt) > grp.latestAt) {
      grp.latestAt = ep.completedAt ?? ep.createdAt;
    }
    if (!grp.posterUri && (ep.localPosterUri || ep.posterUri)) {
      grp.posterUri = ep.localPosterUri || ep.posterUri;
    }
  }

  for (const grp of groupMap.values()) {
    grp.episodes.sort((a, b) => a.episodeIndex - b.episodeIndex);
    grp.activeCount = activeItems.filter((a) => a.animeId === grp.animeId).length;
  }

  const groupedByAnime = Array.from(groupMap.values()).sort((a, b) => b.latestAt - a.latestAt);
  const totalBytes = completedItems.reduce(
    (sum, e) => sum + (e.totalBytes || e.bytesDownloaded || 0),
    0,
  );

  cachedSnapshot = {
    items,
    activeItems,
    completedItems,
    groupedByAnime,
    totalBytes,
    isDownloadingAny: activeItems.some(
      (e) => e.status === 'downloading' || e.status === 'resolving' || e.status === 'queued',
    ),
  };
  return cachedSnapshot;
}

function notify() {
  rebuildSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

function subscribeDownloads(listener: () => void): () => void {
  hydrate();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getDownloadsSnapshot(): DownloadsSnapshot {
  hydrate();
  return cachedSnapshot;
}

function compactVideoForStorage(v: YaniAnimeVideo): YaniAnimeVideo {
  return {
    video_id: v.video_id,
    iframe_url: v.iframe_url,
    number: v.number,
    index: v.index,
    duration: v.duration,
    date: v.date,
    skips: v.skips,
    data: {
      player_id: v.data?.player_id,
      player: v.data?.player,
      dubbing: v.data?.dubbing,
    },
  } as YaniAnimeVideo;
}

function persistStore() {
  if (Platform.OS !== 'ios') return;
  try {
    // Store minimal video payloads so NSUserDefaults stays tiny even for large seasons
    const compact: Record<string, DownloadedEpisode> = {};
    for (const [k, v] of Object.entries(store)) {
      compact[k] = {
        ...v,
        sourceVideo: compactVideoForStorage(v.sourceVideo),
        fallbackVideos:
          v.status === 'completed'
            ? undefined
            : v.fallbackVideos?.slice(0, 2).map(compactVideoForStorage),
      };
    }
    Settings.set({ [DOWNLOADS_STORAGE_KEY]: JSON.stringify(compact) });
  } catch {
    // Ignore persistence errors
  }
}

function persistAnimeSnapshots() {
  if (Platform.OS !== 'ios') return;
  try {
    Settings.set({ [OFFLINE_ANIME_STORAGE_KEY]: JSON.stringify(animeSnapshots) });
  } catch {
    // Ignore persistence errors
  }
}

function bindNativeEvents() {
  if (nativeEventsBound) return;
  nativeEventsBound = true;
  subscribeNativeDownloadUpdates(handleNativeUpdate);
}

function hydrate() {
  if (hydrated) return;
  hydrated = true;
  bindNativeEvents();

  if (Platform.OS === 'ios') {
    try {
      const raw = Settings.get(DOWNLOADS_STORAGE_KEY);
      if (typeof raw === 'string' && raw) {
        const parsed = JSON.parse(raw) as Record<string, DownloadedEpisode>;
        if (parsed && typeof parsed === 'object') {
          store = parsed;
        }
      }
    } catch {
      store = {};
    }

    try {
      const rawSnap = Settings.get(OFFLINE_ANIME_STORAGE_KEY);
      if (typeof rawSnap === 'string' && rawSnap) {
        const parsed = JSON.parse(rawSnap) as Record<number, OfflineAnimeSnapshot>;
        if (parsed && typeof parsed === 'object') {
          animeSnapshots = parsed;
        }
      }
    } catch {
      animeSnapshots = {};
    }

    // Reconcile persisted items against real disk completion markers
    if (hasNativeOfflineDownloader()) {
      let changed = false;
      for (const [id, entry] of Object.entries(store)) {
        if (entry.status === 'completed') {
          const verified = resolveCompletedDownloadNative(id);
          if (verified) {
            if (
              entry.localFileUri !== verified.localFileUri ||
              entry.safeId !== verified.safeId ||
              entry.totalBytes !== verified.totalBytes
            ) {
              store[id] = {
                ...entry,
                safeId: verified.safeId,
                contentType: verified.contentType,
                entryFile: verified.entryFile,
                localFileUri: verified.localFileUri,
                localPosterUri: verified.localPosterUri || entry.localPosterUri,
                localPreviewUri: verified.localPreviewUri || entry.localPreviewUri,
                totalBytes: verified.totalBytes || entry.totalBytes,
                bytesDownloaded: verified.totalBytes || entry.bytesDownloaded,
              };
              changed = true;
            }
          } else {
            // Folder was purged externally -> remove stale entry
            delete store[id];
            changed = true;
          }
        } else if (
          entry.status === 'downloading' ||
          entry.status === 'resolving' ||
          entry.status === 'queued'
        ) {
          // App restarted mid-download -> mark as paused so user can resume cleanly
          store[id] = { ...entry, status: 'paused' };
          changed = true;
        }
      }
      if (changed) persistStore();
    }
  }
  rebuildSnapshot();
}

let lastOutOfSpaceAlertAt = 0;

function isOutOfSpaceError(rawError?: string): boolean {
  if (!rawError) return false;
  const lower = rawError.toLowerCase();
  return (
    lower.includes('out of space') ||
    lower.includes('no space') ||
    lower.includes('недостаточно места') ||
    // iOS Data.write(.atomic) throws "The folder “v_00003.ts” doesn’t exist." when volume is 100% full
    (lower.includes('the folder') && (lower.includes('.ts') || lower.includes('.m4s')) && lower.includes('exist'))
  );
}

function formatDownloadError(rawError?: string): string {
  if (!rawError) return 'Ошибка загрузки';
  if (isOutOfSpaceError(rawError)) {
    return 'Недостаточно места на устройстве';
  }
  const lower = rawError.toLowerCase();
  if (lower.includes('timed out')) {
    return 'Сервер не ответил (таймаут)';
  }
  return rawError;
}

function handleNativeUpdate(update: NativeOfflineDownloadUpdate) {
  hydrate();
  const entry = store[update.downloadId];
  if (!entry) return;
  if (update.status !== 'downloading') {
    console.log('[Downloads] native update:', update.downloadId, update.status, update.error ?? '');
  }

  if (update.status === 'cancelled') {
    delete store[update.downloadId];
    persistStore();
    notify();
    pumpQueue();
    return;
  }

  const outOfSpace = update.status === 'failed' && isOutOfSpaceError(update.error);
  const friendlyError = update.status === 'failed' ? formatDownloadError(update.error) : undefined;

  const next: DownloadedEpisode = {
    ...entry,
    status: update.status,
    progress:
      update.status === 'completed'
        ? 1
        : typeof update.progress === 'number'
          ? Math.max(0, Math.min(0.99, update.progress))
          : entry.progress,
    bytesDownloaded:
      typeof update.bytesDownloaded === 'number' && update.bytesDownloaded >= 0
        ? update.bytesDownloaded
        : entry.bytesDownloaded,
    totalBytes:
      typeof update.totalBytes === 'number' && update.totalBytes > 0
        ? update.totalBytes
        : entry.totalBytes,
    contentType: update.contentType ?? entry.contentType,
    safeId: update.safeId ?? entry.safeId,
    entryFile: update.entryFile ?? entry.entryFile,
    localFileUri: update.localFileUri ?? entry.localFileUri,
    localPosterUri: update.localPosterUri ?? entry.localPosterUri,
    localPreviewUri: update.localPreviewUri ?? entry.localPreviewUri,
    error: friendlyError,
    completedAt: update.status === 'completed' ? Date.now() : entry.completedAt,
  };

  store[update.downloadId] = next;

  // If device ran out of disk space, immediately pause all remaining queued/active downloads
  // instead of cascading failures across the whole season!
  if (outOfSpace) {
    for (const [id, item] of Object.entries(store)) {
      if (id === update.downloadId) continue;
      if (item.status === 'downloading') {
        pauseOfflineDownloadNative(id);
        store[id] = { ...item, status: 'paused', error: 'Недостаточно места на устройстве' };
      } else if (item.status === 'queued' || item.status === 'resolving') {
        store[id] = { ...item, status: 'paused', error: 'Недостаточно места на устройстве' };
      }
    }
    persistStore();
    notify();

    const now = Date.now();
    if (now - lastOutOfSpaceAlertAt > 4000) {
      lastOutOfSpaceAlertAt = now;
      Alert.alert(
        'Недостаточно места на iPhone',
        'Загрузка приостановлена — на устройстве закончилась свободная память. Освободите место или удалите часть скачанных серий.',
      );
    }
    return;
  }

  // Persist on state transitions (not every 200ms progress tick)
  if (update.status !== 'downloading') {
    persistStore();
  }

  notify();

  if (update.status === 'completed' || update.status === 'failed' || update.status === 'paused') {
    pumpQueue();
  }
}

// ---------------------------------------------------------------------------
// Stream selection & download queue pump
// ---------------------------------------------------------------------------

function pickDownloadQuality(
  qualities: StreamQuality[],
  targetHeight: number,
): StreamQuality | undefined {
  if (qualities.length === 0) return undefined;

  // Prefer progressive single-file MP4 when available at the requested quality (faster + plays directly via file://)
  const progressive = qualities
    .filter((q) => q.contentType === 'progressive' && q.height > 0 && Boolean(q.url))
    .sort((a, b) => b.height - a.height);

  if (progressive.length > 0) {
    if (targetHeight <= 0) return progressive[0];
    const exact = progressive.find((q) => q.height === targetHeight);
    if (exact) return exact;
    const under = progressive.find((q) => q.height <= targetHeight);
    if (under) return under;
    return progressive[progressive.length - 1];
  }

  // Otherwise pick the best concrete HLS quality (or Auto master playlist with targetHeight hint)
  const concrete = qualities
    .filter((q) => q.height > 0)
    .sort((a, b) => b.height - a.height);
  if (concrete.length > 0) {
    if (targetHeight <= 0) return concrete[0];
    const exact = concrete.find((q) => q.height === targetHeight);
    if (exact) return exact;
    const under = concrete.find((q) => q.height <= targetHeight);
    if (under) return under;
    return concrete[concrete.length - 1];
  }

  return qualities[0];
}

function getEffectiveDownloadTargetHeight(): number {
  const appPrefs = readAppPreferences();
  if (appPrefs.downloadQuality > 0) {
    return appPrefs.downloadQuality;
  }
  return getPlaybackPreferences().globalQuality;
}

function pumpQueue() {
  hydrate();
  const all = Object.values(store);
  const activeCount = all.filter(
    (e) => e.status === 'downloading' || e.status === 'resolving',
  ).length;
  if (activeCount >= MAX_CONCURRENT_DOWNLOADS) return;

  const queued = all
    .filter((e) => e.status === 'queued')
    .sort((a, b) => a.createdAt - b.createdAt);

  const slots = MAX_CONCURRENT_DOWNLOADS - activeCount;
  for (const item of queued.slice(0, slots)) {
    void startResolvingAndDownloading(item.id);
  }
}

async function startResolvingAndDownloading(downloadId: string) {
  if (resolvingIds.has(downloadId)) return;
  const entry = store[downloadId];
  if (!entry || (entry.status !== 'queued' && entry.status !== 'paused' && entry.status !== 'failed')) {
    return;
  }

  resolvingIds.add(downloadId);
  store[downloadId] = { ...entry, status: 'resolving', error: undefined };
  notify();

  const targetHeight = getEffectiveDownloadTargetHeight();
  const candidates: YaniAnimeVideo[] = [];
  const seen = new Set<number>();
  const rawPool = [entry.sourceVideo, ...(entry.fallbackVideos ?? [])];

  // Order candidates using our unified quality-aware fast-player selector
  let remaining = rawPool.filter((v) => isDirectStreamPlayer(v));
  while (remaining.length > 0) {
    const best = pickBestVideoForQuality(remaining, targetHeight, seen);
    if (!best) break;
    candidates.push(best);
    seen.add(best.video_id);
    remaining = remaining.filter((v) => v.video_id !== best.video_id);
  }

  let lastError = 'Не удалось получить видеопоток для загрузки';

  try {
    for (const candidate of candidates) {
      // Check if cancelled or paused while resolving
      const current = store[downloadId];
      if (!current || current.status !== 'resolving') {
        return;
      }

      try {
        const stream = await resolveVideoStream(candidate, entry.animeId, {
          preferredQuality: targetHeight || undefined,
        });
        if (!stream || stream.qualities.length === 0) {
          lastError = stream?.unsupportedDirectHlsReason || 'Источник недоступен';
          continue;
        }

        const chosen = pickDownloadQuality(stream.qualities, targetHeight);
        if (!chosen) continue;

        let finalUrl = chosen.url;
        if (!finalUrl && chosen.mpdUrl) {
          const resolvedUrl = await resolveAksorQualityUrl(candidate.video_id, chosen);
          if (resolvedUrl) finalUrl = resolvedUrl;
        }
        if (!finalUrl) continue;

        const latest = store[downloadId];
        if (!latest || latest.status !== 'resolving') {
          return;
        }

        const previewUrl =
          latest.previewUri ||
          stream.previewImageUrl ||
          getEpisodePreviewUrl(entry.animeId, entry.episodeNumber, candidate.video_id);

        store[downloadId] = {
          ...latest,
          videoId: candidate.video_id,
          sourceVideo: candidate,
          previewUri: previewUrl || latest.previewUri,
          qualityLabel: chosen.height > 0 ? `${chosen.height}p` : chosen.label || 'HD',
          qualityHeight: chosen.height || targetHeight || 1080,
          contentType: chosen.contentType,
          skips: stream.skips ?? latest.skips,
          status: 'downloading',
          error: undefined,
        };
        persistStore();
        notify();

        console.log('[Downloads] start native:', downloadId, chosen.contentType, chosen.label);
        await startOfflineDownloadNative({
          downloadId,
          url: finalUrl,
          contentType: chosen.contentType,
          headers: chosen.headers,
          targetHeight: targetHeight || undefined,
          posterUrl: latest.posterUri || undefined,
          previewUrl: previewUrl || undefined,
        });
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Ошибка источника';
      }
    }

    const after = store[downloadId];
    if (after && after.status === 'resolving') {
      store[downloadId] = {
        ...after,
        status: 'failed',
        error: lastError,
      };
      persistStore();
      notify();
      pumpQueue();
    }
  } finally {
    resolvingIds.delete(downloadId);
  }
}

// ---------------------------------------------------------------------------
// Public Actions
// ---------------------------------------------------------------------------

export function saveOfflineAnimeSnapshot(
  detail: YaniAnimeDetail | null | undefined,
  fallback?: { animeId: number; animeUrl?: string; title: string; posterUri: string },
): void {
  hydrate();
  const animeId = detail?.anime_id ?? fallback?.animeId;
  if (!animeId) return;

  animeSnapshots[animeId] = {
    animeId,
    animeUrl: detail?.anime_url ?? fallback?.animeUrl ?? animeSnapshots[animeId]?.animeUrl,
    title: detail?.title || fallback?.title || animeSnapshots[animeId]?.title || 'Аниме',
    posterUri: fallback?.posterUri || animeSnapshots[animeId]?.posterUri || '',
    description: detail?.description ?? animeSnapshots[animeId]?.description,
    year: detail?.year ?? animeSnapshots[animeId]?.year,
    rating: detail?.rating?.average ?? animeSnapshots[animeId]?.rating,
    genres: detail?.genres?.map((g) => ({ id: g.id, title: g.title })) ?? animeSnapshots[animeId]?.genres,
    typeName: detail?.type?.name || detail?.type?.shortname || animeSnapshots[animeId]?.typeName,
    statusTitle: detail?.anime_status?.title ?? animeSnapshots[animeId]?.statusTitle,
    episodesCount: detail?.episodes?.count ?? animeSnapshots[animeId]?.episodesCount,
    episodesAired: detail?.episodes?.aired ?? animeSnapshots[animeId]?.episodesAired,
    duration: detail?.duration ?? animeSnapshots[animeId]?.duration,
    savedAt: Date.now(),
  };
  persistAnimeSnapshots();
}

export function getOfflineAnimeSnapshot(animeId: number): OfflineAnimeSnapshot | null {
  hydrate();
  return animeSnapshots[animeId] ?? null;
}

export function buildOfflineAnimeDetail(animeId: number): YaniAnimeDetail | null {
  hydrate();
  const episodes = Object.values(store)
    .filter((e) => e.animeId === animeId && e.status === 'completed')
    .sort((a, b) => a.episodeIndex - b.episodeIndex);
  // Never return an empty-episodes offline stub when no completed downloads exist
  if (episodes.length === 0) return null;
  const snap = animeSnapshots[animeId];

  const firstEp = episodes[0];
  const poster = firstEp?.localPosterUri || snap?.posterUri || firstEp?.posterUri || '';
  const videos: YaniAnimeVideo[] = episodes.map((ep) => ({
    ...ep.sourceVideo,
    video_id: ep.videoId,
    number: ep.episodeNumber,
    index: ep.episodeIndex,
    duration: ep.duration || ep.sourceVideo.duration,
    skips: {
      opening: ep.skips?.opening
        ? { time: ep.skips.opening.start, length: ep.skips.opening.end - ep.skips.opening.start }
        : ep.sourceVideo.skips?.opening ?? null,
      ending: ep.skips?.ending
        ? { time: ep.skips.ending.start, length: ep.skips.ending.end - ep.skips.ending.start }
        : ep.sourceVideo.skips?.ending ?? null,
    },
  }));

  return {
    anime_id: animeId,
    anime_url: snap?.animeUrl || firstEp?.animeUrl || '',
    title: snap?.title || firstEp?.animeTitle || 'Аниме',
    description: snap?.description || 'Скачанные серии доступны без интернета.',
    poster: {
      small: poster,
      medium: poster,
      big: poster,
      huge: poster,
      fullsize: poster,
    },
    year: snap?.year || 0,
    rating: { average: snap?.rating || 0, counters: 0 },
    genres: (snap?.genres ?? []).map((g) => ({ id: g.id, title: g.title, url: '' })),
    type: { name: snap?.typeName || 'Аниме', shortname: snap?.typeName || 'ТВ', value: 1 },
    anime_status: {
      title: snap?.statusTitle || 'Оффлайн',
      class: 'released',
      alias: 'released',
      value: 0,
    },
    episodes: {
      count: snap?.episodesCount || episodes.length,
      aired: snap?.episodesAired || episodes.length,
    },
    duration: snap?.duration || 24,
    videos,
  } as unknown as YaniAnimeDetail;
}

function checkCanStartDownload(silent = false): boolean {
  if (!hasNativeOfflineDownloader()) {
    if (!silent) {
      Alert.alert(
        'Требуется пересборка',
        'Нативный модуль загрузок ещё не встроен в сборку приложения.',
      );
    }
    return false;
  }

  const net = getAppNetworkState();
  if (net.isOffline) {
    if (!silent) {
      Alert.alert(
        net.manualOfflineMode ? 'Включён оффлайн-режим' : 'Нет интернета',
        net.manualOfflineMode
          ? 'Выключите «Оффлайн-режим» в настройках, чтобы скачивать новые серии.'
          : 'Подключитесь к сети, чтобы скачать серии.',
      );
    }
    return false;
  }

  const prefs = readAppPreferences();
  if (prefs.wifiOnlyDownloads && !net.isWifi && net.isCellular) {
    if (!silent) {
      Alert.alert(
        'Только по Wi-Fi',
        'В настройках включена загрузка только по Wi-Fi. Подключитесь к Wi-Fi или отключите ограничение в «Настройки → Загрузки и оффлайн».',
      );
    }
    return false;
  }

  return true;
}

export interface EnqueueEpisodeDownloadParams {
  animeId: number;
  animeUrl?: string;
  animeTitle: string;
  posterUri: string;
  previewUri?: string;
  episodeNumber: string;
  episodeIndex: number;
  video: YaniAnimeVideo;
  fallbackVideos?: YaniAnimeVideo[];
  detail?: YaniAnimeDetail | null;
  silent?: boolean;
}

export function enqueueEpisodeDownload(params: EnqueueEpisodeDownloadParams): string | null {
  hydrate();
  if (!checkCanStartDownload(params.silent)) return null;

  const rawDub = params.video.data?.dubbing?.trim() || 'Оригинал';
  const dubbingKey = getCanonicalDubKey(params.video);
  const id = makeDownloadId(params.animeId, params.episodeNumber, dubbingKey);

  saveOfflineAnimeSnapshot(params.detail, {
    animeId: params.animeId,
    animeUrl: params.animeUrl,
    title: params.animeTitle,
    posterUri: params.posterUri,
  });

  const existing = store[id];
  if (existing && (existing.status === 'completed' || existing.status === 'downloading' || existing.status === 'resolving' || existing.status === 'queued')) {
    return id;
  }

  const targetH = getEffectiveDownloadTargetHeight();
  store[id] = {
    id,
    animeId: params.animeId,
    animeUrl: params.animeUrl,
    animeTitle: params.animeTitle,
    posterUri: params.posterUri,
    previewUri:
      params.previewUri ||
      getEpisodePreviewUrl(params.animeId, params.episodeNumber, params.video.video_id),
    episodeNumber: params.episodeNumber.trim(),
    episodeIndex: params.episodeIndex,
    videoId: params.video.video_id,
    dubbing: formatDubLabel(rawDub) || rawDub,
    dubbingKey,
    qualityLabel: targetH > 0 ? `${targetH}p` : 'HD',
    qualityHeight: targetH,
    duration: params.video.duration || 0,
    skips: existing?.skips,
    contentType: 'hls',
    status: 'queued',
    progress: existing?.status === 'paused' ? existing.progress : 0,
    bytesDownloaded: existing?.status === 'paused' ? existing.bytesDownloaded : 0,
    totalBytes: existing?.status === 'paused' ? existing.totalBytes : 0,
    createdAt: existing?.createdAt ?? Date.now(),
    sourceVideo: params.video,
    fallbackVideos: params.fallbackVideos,
  };

  persistStore();
  notify();
  pumpQueue();
  return id;
}

export function enqueueSeasonDownload(params: {
  animeId: number;
  animeUrl?: string;
  animeTitle: string;
  posterUri: string;
  detail?: YaniAnimeDetail | null;
  episodes: {
    episodeNumber: string;
    episodeIndex: number;
    video: YaniAnimeVideo;
    fallbackVideos?: YaniAnimeVideo[];
    previewUri?: string;
  }[];
}): number {
  hydrate();
  if (!checkCanStartDownload(false)) return 0;

  saveOfflineAnimeSnapshot(params.detail, {
    animeId: params.animeId,
    animeUrl: params.animeUrl,
    title: params.animeTitle,
    posterUri: params.posterUri,
  });

  let added = 0;
  for (const ep of params.episodes) {
    const dubKey = getCanonicalDubKey(ep.video);
    const id = makeDownloadId(params.animeId, ep.episodeNumber, dubKey);
    const existing = store[id];
    if (existing && existing.status !== 'failed' && existing.status !== 'paused') {
      continue;
    }
    const res = enqueueEpisodeDownload({
      animeId: params.animeId,
      animeUrl: params.animeUrl,
      animeTitle: params.animeTitle,
      posterUri: params.posterUri,
      previewUri: ep.previewUri,
      episodeNumber: ep.episodeNumber,
      episodeIndex: ep.episodeIndex,
      video: ep.video,
      fallbackVideos: ep.fallbackVideos,
      detail: params.detail,
      silent: true,
    });
    if (res) added += 1;
  }
  return added;
}

export function pauseDownload(downloadId: string): void {
  hydrate();
  const entry = store[downloadId];
  if (!entry) return;
  if (entry.status === 'queued' || entry.status === 'resolving') {
    store[downloadId] = { ...entry, status: 'paused' };
    persistStore();
    notify();
    pumpQueue();
    return;
  }
  if (entry.status === 'downloading') {
    pauseOfflineDownloadNative(downloadId);
    store[downloadId] = { ...entry, status: 'paused' };
    persistStore();
    notify();
    pumpQueue();
  }
}

export function resumeDownload(downloadId: string): void {
  hydrate();
  const entry = store[downloadId];
  if (!entry) return;
  if (entry.status !== 'paused' && entry.status !== 'failed') return;
  if (!checkCanStartDownload(false)) return;

  store[downloadId] = { ...entry, status: 'queued', error: undefined };
  persistStore();
  notify();
  pumpQueue();
}

export function cancelDownload(downloadId: string): void {
  hydrate();
  cancelOfflineDownloadNative(downloadId);
  delete store[downloadId];
  persistStore();
  notify();
  pumpQueue();
}

export function cancelAllActiveDownloads(): void {
  hydrate();
  for (const [id, entry] of Object.entries(store)) {
    if (entry.status !== 'completed') {
      cancelOfflineDownloadNative(id);
      delete store[id];
    }
  }
  persistStore();
  notify();
}

export function pauseAnimeDownloads(animeId: number): void {
  hydrate();
  let changed = false;
  for (const [id, entry] of Object.entries(store)) {
    if (entry.animeId !== animeId) continue;
    if (entry.status === 'downloading') {
      pauseOfflineDownloadNative(id);
      store[id] = { ...entry, status: 'paused' };
      changed = true;
    } else if (entry.status === 'queued' || entry.status === 'resolving') {
      store[id] = { ...entry, status: 'paused' };
      changed = true;
    }
  }
  if (changed) {
    persistStore();
    notify();
    pumpQueue();
  }
}

export function resumeAnimeDownloads(animeId: number): void {
  hydrate();
  if (!checkCanStartDownload(false)) return;
  let changed = false;
  for (const [id, entry] of Object.entries(store)) {
    if (entry.animeId !== animeId) continue;
    if (entry.status === 'paused' || entry.status === 'failed') {
      store[id] = { ...entry, status: 'queued', error: undefined };
      changed = true;
    }
  }
  if (changed) {
    persistStore();
    notify();
    pumpQueue();
  }
}

export function cancelAnimeActiveDownloads(animeId: number): void {
  hydrate();
  let changed = false;
  for (const [id, entry] of Object.entries(store)) {
    if (entry.animeId === animeId && entry.status !== 'completed') {
      cancelOfflineDownloadNative(id);
      delete store[id];
      changed = true;
    }
  }
  if (changed) {
    persistStore();
    notify();
    pumpQueue();
  }
}

export function removeDownload(downloadId: string): void {
  hydrate();
  const entry = store[downloadId];
  deleteOfflineDownloadNative(downloadId);
  delete store[downloadId];

  // Clean up anime snapshot if no downloads left for that anime
  if (entry) {
    const stillHas = Object.values(store).some((e) => e.animeId === entry.animeId);
    if (!stillHas) {
      delete animeSnapshots[entry.animeId];
      persistAnimeSnapshots();
    }
  }
  persistStore();
  notify();
  pumpQueue();
}

export function removeAnimeDownloads(animeId: number): void {
  hydrate();
  for (const [id, entry] of Object.entries(store)) {
    if (entry.animeId === animeId) {
      deleteOfflineDownloadNative(id);
      delete store[id];
    }
  }
  delete animeSnapshots[animeId];
  persistAnimeSnapshots();
  persistStore();
  notify();
  pumpQueue();
}

export function clearAllDownloads(): void {
  hydrate();
  deleteAllOfflineDownloadsNative();
  store = {};
  animeSnapshots = {};
  persistAnimeSnapshots();
  persistStore();
  notify();
}

// ---------------------------------------------------------------------------
// Offline-first stream resolver for AppleTVVideoPlayer
// ---------------------------------------------------------------------------

export function findCompletedEpisodeDownload(
  animeId: number,
  episodeNumber: string,
  dubbingOrKey?: string | null,
  videoId?: number,
): DownloadedEpisode | undefined {
  hydrate();
  const epClean = episodeNumber.trim();
  const targetDubKey = dubbingOrKey ? getCanonicalDubKey(dubbingOrKey) : '';

  const completed = Object.values(store).filter(
    (e) => e.status === 'completed' && e.animeId === animeId && e.episodeNumber.trim() === epClean,
  );
  if (completed.length === 0) return undefined;

  if (targetDubKey) {
    const exactDub = completed.find((e) => e.dubbingKey === targetDubKey);
    if (exactDub) return exactDub;
  }
  if (videoId && videoId > 0) {
    const exactVid = completed.find((e) => e.videoId === videoId);
    if (exactVid) return exactVid;
  }
  return completed[0];
}

/**
 * Returns a ready-to-play `ResolvedStream` pointing to local disk storage:
 * - Progressive `.mp4`: direct `file://` URI (0ms, zero server needed)
 * - HLS `.m3u8`: loopback `http://127.0.0.1:<port>/offline/<safeId>/<entryFile>` (works in Airplane Mode!)
 */
export async function getOfflineResolvedStream(
  animeId: number,
  episodeNumber: string,
  videoId?: number,
  dubbingLabel?: string,
): Promise<ResolvedStream | null> {
  const match = findCompletedEpisodeDownload(animeId, episodeNumber, dubbingLabel, videoId);
  if (!match) return null;

  const diskInfo = resolveCompletedDownloadNative(match.id);
  if (!diskInfo) {
    // Disk file disappeared -> clean stale record
    removeDownload(match.id);
    return null;
  }

  let playbackUrl = diskInfo.localFileUri;
  if (diskInfo.contentType === 'hls') {
    const baseUrl = await ensureLocalOfflineServer();
    if (!baseUrl) return null;
    playbackUrl = `${baseUrl}/offline/${encodeURIComponent(diskInfo.safeId)}/${encodeURIComponent(diskInfo.entryFile)}`;
  }

  const label = match.qualityHeight > 0 ? `${match.qualityHeight}p` : match.qualityLabel || 'Оффлайн';
  return {
    videoId: match.videoId,
    playerId: match.sourceVideo?.data?.player_id ?? 0,
    playerName: 'Оффлайн',
    iframeUrl: match.sourceVideo?.iframe_url ?? '',
    qualities: [
      {
        label,
        height: match.qualityHeight || 1080,
        url: playbackUrl,
        contentType: diskInfo.contentType,
      },
    ],
    defaultQualityIndex: 0,
    previewImageUrl: diskInfo.localPreviewUri || match.localPreviewUri || match.previewUri,
    skips: match.skips,
    resolvedAt: Date.now(),
  };
}

export function getOfflineStorageSummary(): { totalBytes: number; count: number } {
  hydrate();
  const stats = getOfflineStorageStatsNative();
  if (stats.totalBytes > 0 || stats.downloadCount > 0) {
    return { totalBytes: stats.totalBytes, count: stats.downloadCount };
  }
  const completed = Object.values(store).filter((e) => e.status === 'completed');
  return {
    totalBytes: completed.reduce((sum, e) => sum + (e.totalBytes || e.bytesDownloaded || 0), 0),
    count: completed.length,
  };
}

// ---------------------------------------------------------------------------
// Reactive React Hooks (useSyncExternalStore — 100% React Compiler safe)
// ---------------------------------------------------------------------------

export function useDownloads(): DownloadsSnapshot {
  return useSyncExternalStore(
    subscribeDownloads,
    getDownloadsSnapshot,
    getDownloadsSnapshot,
  );
}

export function useAnimeDownloadsMap(animeId: number): Record<string, DownloadedEpisode> {
  const { items } = useDownloads();
  return useMemo(() => {
    const map: Record<string, DownloadedEpisode> = {};
    for (const item of items) {
      if (item.animeId !== animeId) continue;
      const epKey = `${item.episodeNumber.trim()}::${item.dubbingKey}`;
      map[epKey] = item;
      // Also index by plain episodeNumber (prefer completed over active/failed)
      const existingPlain = map[item.episodeNumber.trim()];
      if (!existingPlain || (item.status === 'completed' && existingPlain.status !== 'completed')) {
        map[item.episodeNumber.trim()] = item;
      }
    }
    return map;
  }, [animeId, items]);
}
