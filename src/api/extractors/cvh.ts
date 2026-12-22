import {
  buildSkipsFromVideo,
  fetchWithTimeout,
  IOS_SAFARI_UA,
  normalizeProtocol,
  parseHlsMasterVariants,
  parseQueryParams,
  YUMMY_ORIGIN,
  YUMMY_REFERER,
  type ExtractorCallbacks,
  type ResolvedStream,
  type StreamQuality,
} from '@/api/extractors/common';
import { normalizeIframeUrl, type YaniAnimeVideo } from '@/api/yani';

import {
  hasNativeStreamResolvers,
  prewarmCvhNative,
  resolveCvhNative,
} from '../../../modules/local-hls-server';

interface CvhPlaylistItem {
  cvhId?: string;
  vkId?: string;
  voiceStudio?: string;
  voiceType?: string;
  episode?: number;
  season?: number;
}

interface CvhCachedPlaylist {
  items: CvhPlaylistItem[];
  fetchedAt: number;
}

const CVH_PLAYLIST_TTL_MS = 15 * 60 * 1000;
const cvhPlaylistCache = new Map<string, CvhCachedPlaylist>();
const cvhPlaylistInflight = new Map<string, Promise<CvhPlaylistItem[]>>();

export async function fetchCvhPlaylist(cvhAnimeId: string): Promise<CvhPlaylistItem[]> {
  const cached = cvhPlaylistCache.get(cvhAnimeId);
  if (cached && Date.now() - cached.fetchedAt < CVH_PLAYLIST_TTL_MS) {
    return cached.items;
  }

  const inflight = cvhPlaylistInflight.get(cvhAnimeId);
  if (inflight) return inflight;

  const task = (async () => {
    const res = await fetchWithTimeout(
      `https://plapi.cdnvideohub.com/api/v1/player/sv/playlist?pub=745&aggr=mali&id=${encodeURIComponent(cvhAnimeId)}`,
      {
        headers: {
          'User-Agent': IOS_SAFARI_UA,
          Accept: 'application/json',
          Origin: YUMMY_ORIGIN,
          Referer: YUMMY_REFERER,
        },
      },
      9000,
    );
    if (!res.ok) {
      throw new Error(`CVH плейлист недоступен (HTTP ${res.status})`);
    }
    const json = (await res.json()) as { items?: CvhPlaylistItem[] };
    const items = Array.isArray(json.items) ? json.items : [];
    if (items.length > 0) {
      cvhPlaylistCache.set(cvhAnimeId, { items, fetchedAt: Date.now() });
    }
    return items;
  })().finally(() => {
    cvhPlaylistInflight.delete(cvhAnimeId);
  });

  cvhPlaylistInflight.set(cvhAnimeId, task);
  return task;
}

/**
 * Silently pre-warms the CVH playlist for an anime so tapping any CVH episode
 * resolves its direct `.m3u8` in 1 single ~150ms API call.
 */
export function prewarmCvhPlaylistFromVideos(videos: YaniAnimeVideo[]): void {
  const firstCvh = videos.find(
    (v) => v.data?.player_id === 3 || v.iframe_url?.includes('iframeCVH'),
  );
  if (!firstCvh) return;
  const q = parseQueryParams(normalizeIframeUrl(firstCvh.iframe_url));
  if (!q.anime_id) return;
  if (hasNativeStreamResolvers()) {
    prewarmCvhNative(q.anime_id);
    return;
  }
  if (cvhPlaylistCache.has(q.anime_id) || cvhPlaylistInflight.has(q.anime_id)) return;
  void fetchCvhPlaylist(q.anime_id).catch(() => {});
}

function matchCvhItem(
  items: CvhPlaylistItem[],
  dubbingCode: string,
  dubbingName: string,
  episodeStr: string,
  seasonStr?: string,
): CvhPlaylistItem | undefined {
  const epNum = parseInt(episodeStr, 10);
  const seasonNum = seasonStr ? parseInt(seasonStr, 10) : NaN;

  let pool = items;
  if (!Number.isNaN(epNum)) {
    const epMatches = items.filter((it) => it.episode === undefined || it.episode === epNum);
    if (epMatches.length > 0) pool = epMatches;
  }
  if (!Number.isNaN(seasonNum)) {
    const seasonMatches = pool.filter((it) => it.season === seasonNum);
    if (seasonMatches.length > 0) pool = seasonMatches;
  }

  const norm = (s?: string) => (s ?? '').toLowerCase().replace(/[^a-zа-яё0-9]/gi, '');
  const targetCode = norm(dubbingCode);
  const targetName = norm(dubbingName.replace(/^Озвучка\s+/i, ''));
  const wantSub = /субтитр|sub/i.test(dubbingCode) || /субтитр|sub/i.test(dubbingName);

  // 1. Exact studio match
  const exact = pool.find((it) => {
    const st = norm(it.voiceStudio);
    if (!st) return false;
    return st === targetCode || st === targetName;
  });
  if (exact) return exact;

  // 2. Partial studio match
  const partial = pool.find((it) => {
    const st = norm(it.voiceStudio);
    if (!st) return false;
    return (
      (targetCode && (st.includes(targetCode) || targetCode.includes(st))) ||
      (targetName && (st.includes(targetName) || targetName.includes(st)))
    );
  });
  if (partial) return partial;

  // 3. Subtitle match
  if (wantSub) {
    const subItem = pool.find(
      (it) =>
        /субтитр|sub/i.test(it.voiceType ?? '') || /субтитр|sub/i.test(it.voiceStudio ?? ''),
    );
    if (subItem) return subItem;
  }

  return pool[0];
}

interface CvhVideoApiResponse {
  duration?: number;
  thumbUrl?: string;
  sources?: {
    hlsUrl?: string;
    mpeg4kUrl?: string | null;
    mpeg2kUrl?: string | null;
    mpegQhdUrl?: string | null;
    mpegFullHdUrl?: string | null;
    mpegHighUrl?: string | null;
    mpegMediumUrl?: string | null;
    mpegLowUrl?: string | null;
    mpegLowestUrl?: string | null;
    mpegTinyUrl?: string | null;
  };
}

/**
 * Fastest working CVH `.m3u8` extractor:
 * - Playlist fetched once per anime (in-flight deduplicated & cached 15 min).
 * - Episode stream resolved via 1 single `GET /api/v1/player/sv/video/{vkId}` (~150ms)
 *   returning direct OK CDN adaptive HLS `video.m3u8` (`contentType: 'hls'`).
 * - Background non-blocking variant parsing populates concrete `1080p`/`720p`/`480p`/`360p`
 *   qualities (all marked `contentType: 'hls'` so extension-less `/video/` URLs play natively).
 */
export async function extractCvhStream(
  video: YaniAnimeVideo,
  animeId: number | undefined,
  callbacks: ExtractorCallbacks,
): Promise<ResolvedStream> {
  const iframeUrl = normalizeIframeUrl(video.iframe_url);
  const q = parseQueryParams(iframeUrl);
  const cvhAnimeId = q.anime_id;
  if (!cvhAnimeId) {
    throw new Error('CVH: отсутствует anime_id');
  }

  // Native Swift off-JS-thread resolver (shared HTTP/2+HTTP/3 pool + playlist deduplication)
  const nativeRes = await resolveCvhNative({
    iframeUrl,
    dubbing: video.data?.dubbing,
    episode: video.number,
    season: q.season,
  });
  if (nativeRes && nativeRes.qualities.length > 0) {
    if (nativeRes.previewImageUrl) {
      callbacks.onPreview?.(animeId, video.number, video.video_id, nativeRes.previewImageUrl);
    }
    const headers = {
      'User-Agent': IOS_SAFARI_UA,
      Referer: YUMMY_REFERER,
    };
    const stream: ResolvedStream = {
      videoId: video.video_id,
      playerId: 3,
      playerName: 'CVH',
      qualities: nativeRes.qualities,
      defaultQualityIndex: 0,
      previewImageUrl: nativeRes.previewImageUrl,
      durationSec: nativeRes.durationSec || (video.duration > 0 ? video.duration : undefined),
      skips: buildSkipsFromVideo(video),
      iframeUrl,
      resolvedAt: Date.now(),
    };
    if (nativeRes.hlsUrl) {
      void parseHlsMasterVariants(nativeRes.hlsUrl, headers).then((variants) => {
        if (variants.length > 1) {
          callbacks.onUpdateStream?.(video.video_id, { ...stream, qualities: variants });
        }
      });
    }
    return stream;
  }

  const items = await fetchCvhPlaylist(cvhAnimeId);
  const matched = matchCvhItem(
    items,
    q.dubbing_code ?? '',
    q.dubbing ?? video.data?.dubbing ?? '',
    q.episode ?? video.number ?? '1',
    q.season,
  );
  if (!matched?.vkId) {
    throw new Error('CVH: серия не найдена в плейлисте');
  }

  const vidRes = await fetchWithTimeout(
    `https://plapi.cdnvideohub.com/api/v1/player/sv/video/${encodeURIComponent(matched.vkId)}`,
    {
      headers: {
        'User-Agent': IOS_SAFARI_UA,
        Accept: 'application/json',
        Origin: YUMMY_ORIGIN,
        Referer: YUMMY_REFERER,
      },
    },
    9000,
  );
  if (!vidRes.ok) {
    throw new Error(`CVH видео недоступно (HTTP ${vidRes.status})`);
  }

  const data = (await vidRes.json()) as CvhVideoApiResponse;
  const hlsUrl = normalizeProtocol(data.sources?.hlsUrl);
  const previewImageUrl = normalizeProtocol(data.thumbUrl);
  if (previewImageUrl) {
    callbacks.onPreview?.(animeId, video.number, video.video_id, previewImageUrl);
  }

  const headers = {
    'User-Agent': IOS_SAFARI_UA,
    Referer: YUMMY_REFERER,
  };

  const qualities: StreamQuality[] = [];
  if (hlsUrl) {
    // Return adaptive HLS immediately (0ms extra roundtrip!), then parse variants in background
    qualities.push({
      label: 'Авто',
      height: 0,
      url: hlsUrl,
      contentType: 'hls',
      headers,
    });
  } else {
    // Real CVH progressive MP4 keys (sorted highest -> lowest)
    const mp4Candidates: [string, number, string | null | undefined][] = [
      ['4K', 2160, data.sources?.mpeg4kUrl],
      ['2K', 1440, data.sources?.mpeg2kUrl ?? data.sources?.mpegQhdUrl],
      ['1080p', 1080, data.sources?.mpegFullHdUrl],
      ['720p', 720, data.sources?.mpegHighUrl],
      ['480p', 480, data.sources?.mpegMediumUrl],
      ['360p', 360, data.sources?.mpegLowUrl],
      ['240p', 240, data.sources?.mpegLowestUrl],
    ];
    for (const [label, height, u] of mp4Candidates) {
      const clean = normalizeProtocol(u);
      if (clean) {
        qualities.push({
          label,
          height,
          url: clean,
          contentType: 'progressive',
          headers,
        });
      }
    }
  }

  if (qualities.length === 0) {
    throw new Error('CVH не вернул поток');
  }

  const stream: ResolvedStream = {
    videoId: video.video_id,
    playerId: 3,
    playerName: 'CVH',
    qualities,
    defaultQualityIndex: 0,
    previewImageUrl,
    durationSec: data.duration || (video.duration > 0 ? video.duration : undefined),
    skips: buildSkipsFromVideo(video),
    iframeUrl,
    resolvedAt: Date.now(),
  };

  // Background non-blocking variant inspection to populate concrete qualities (1080p/720p/...)
  if (hlsUrl) {
    void parseHlsMasterVariants(hlsUrl, headers).then((variants) => {
      if (variants.length > 1) {
        callbacks.onUpdateStream?.(video.video_id, { ...stream, qualities: variants });
      }
    });
  }

  return stream;
}
