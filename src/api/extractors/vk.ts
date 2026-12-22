import {
  buildSkipsFromVideo,
  decodeWindows1251,
  DESKTOP_CHROME_UA,
  fetchWithTimeout,
  normalizeProtocol,
  parseHlsMasterVariants,
  parseQueryParams,
  type ExtractorCallbacks,
  type ResolvedStream,
  type StreamQuality,
  type TimelineThumbnails,
} from '@/api/extractors/common';
import { normalizeIframeUrl, type YaniAnimeVideo } from '@/api/yani';

import { resolveVkNative } from '../../../modules/local-hls-server';

function parseVkTimelineThumbs(raw?: string): TimelineThumbnails | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\\\//g, '/');
  const parts = cleaned.split('|');
  if (parts.length < 6) return undefined;
  const frameWidth = parseInt(parts[0], 10);
  const frameHeight = parseInt(parts[1], 10);
  const cols = parseInt(parts[2], 10);
  const rows = parseInt(parts[3], 10);
  const totalCount = parseInt(parts[4], 10);
  const urls = parts
    .slice(5)
    .join('|')
    .split(',')
    .map((u) => normalizeProtocol(u))
    .filter(Boolean);
  if (!frameWidth || !frameHeight || !cols || !rows || urls.length === 0) return undefined;
  return { type: 'sprite', frameWidth, frameHeight, cols, rows, totalCount, urls };
}

function extractVkVideoRef(iframeUrl: string): { key: string; hash?: string } | null {
  const q = parseQueryParams(iframeUrl);
  const hash = q.hash?.trim() || undefined;
  if (q.oid && q.id) {
    return { key: `${q.oid}_${q.id}`, hash };
  }
  if (q.id) {
    const clean = q.id.replace(/^video/i, '');
    if (clean.includes('_')) return { key: clean, hash };
  }
  const m = /video(-?\d+_\d+)/i.exec(iframeUrl);
  if (m?.[1]) return { key: m[1], hash };
  return null;
}

function extractVkErrorMessage(raw: string): string | null {
  // VK `al_video.php` error payload: `{"payload":["8",["\"Изъято по обращению правообладателя\"","false","\"\""]]...}`
  const m = /"payload"\s*:\s*\[\s*"?8"?\s*,\s*\[\s*"([^"]+)"/.exec(raw);
  if (!m?.[1]) return null;
  const cleaned = m[1]
    .replace(/\\"/g, '"')
    .replace(/^"+|"+$/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || null;
}

async function fetchVkAlVideo(
  host: 'https://vkvideo.ru' | 'https://vk.com',
  vkKey: string,
  hash?: string,
): Promise<string | null> {
  const params = new URLSearchParams({
    act: 'show',
    al: '1',
    video: vkKey,
    module: 'video',
  });
  if (hash) {
    params.set('hash', hash);
  }

  const res = await fetchWithTimeout(
    `${host}/al_video.php`,
    {
      method: 'POST',
      headers: {
        'User-Agent': DESKTOP_CHROME_UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: host,
        Referer: `${host}/video${vkKey}`,
      },
      body: params.toString(),
    },
    8000,
  );
  if (!res.ok) return null;

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('1251')) {
    const buf = await res.arrayBuffer();
    return decodeWindows1251(new Uint8Array(buf));
  }
  return res.text();
}

/**
 * Fastest working VK `.m3u8` extractor (1 RTT, ~300ms):
 * - Calls `POST https://vkvideo.ru/al_video.php` (with automatic `vk.com` fallback),
 *   forwarding both `module=video` and optional `hash` (unlocking unlisted trailers/episodes).
 * - Returns direct OK CDN HLS `video.m3u8` (`contentType: 'hls'`) + MP4 fallback URLs.
 * - Detects DMCA/copyright takedowns (`Изъято по обращению правообладателя`) immediately
 *   with a clear Russian message instead of opening a broken WebView modal.
 */
export async function extractVkStream(
  video: YaniAnimeVideo,
  animeId: number | undefined,
  callbacks: ExtractorCallbacks,
): Promise<ResolvedStream> {
  const iframeUrl = normalizeIframeUrl(video.iframe_url);

  // Native Swift VK resolver: hedged vkvideo.ru/vk.com + native Windows-1251 decoding off JS thread
  const nativeRes = await resolveVkNative({ iframeUrl });
  if (nativeRes) {
    if (nativeRes.previewImageUrl) {
      callbacks.onPreview?.(animeId, video.number, video.video_id, nativeRes.previewImageUrl);
    }
    if (nativeRes.dmcaError) {
      throw new Error(`VK: ${nativeRes.dmcaError}`);
    }
    if (nativeRes.qualities.length > 0) {
      const timelineThumbnails = parseVkTimelineThumbs(nativeRes.timelineThumbsRaw);
      const stream: ResolvedStream = {
        videoId: video.video_id,
        playerId: 8,
        playerName: 'VK',
        qualities: nativeRes.qualities,
        defaultQualityIndex: 0,
        previewImageUrl: nativeRes.previewImageUrl,
        timelineThumbnails,
        durationSec: video.duration > 0 ? video.duration : undefined,
        skips: buildSkipsFromVideo(video),
        iframeUrl,
        resolvedAt: Date.now(),
      };
      if (nativeRes.hlsUrl) {
        void parseHlsMasterVariants(nativeRes.hlsUrl, { 'User-Agent': DESKTOP_CHROME_UA }).then(
          (variants) => {
            if (variants.length > 1) {
              callbacks.onUpdateStream?.(video.video_id, { ...stream, qualities: variants });
            }
          },
        );
      }
      return stream;
    }
    if (nativeRes.softError) {
      throw new Error(`VK: ${nativeRes.softError}`);
    }
    return {
      videoId: video.video_id,
      playerId: 8,
      playerName: 'VK',
      qualities: [],
      defaultQualityIndex: 0,
      skips: buildSkipsFromVideo(video),
      unsupportedDirectHlsReason:
        'VK не вернул открытый HLS (.m3u8) поток для этого видео (возможно, видео приватное или требует авторизации VK).',
      iframeUrl,
      resolvedAt: Date.now(),
    };
  }

  const vkRef = extractVkVideoRef(iframeUrl);

  let lastVkError: string | null = null;

  if (vkRef) {
    const tryHost = async (
      host: 'https://vkvideo.ru' | 'https://vk.com',
    ): Promise<{ stream?: ResolvedStream; dmcaError?: string; softError?: string }> => {
      const raw = await fetchVkAlVideo(host, vkRef.key, vkRef.hash);
      if (!raw) return {};

      const hlsMatch =
        /"hls"\s*:\s*"([^"]+)"/.exec(raw) ?? /"hls_ondemand"\s*:\s*"([^"]+)"/.exec(raw);
      const previewMatch =
        /"first_frame_800"\s*:\s*"([^"]+)"/.exec(raw) ?? /"jpg"\s*:\s*"([^"]+)"/.exec(raw);
      const thumbsMatch = /"timeline_thumbs"\s*:\s*"([^"]+)"/.exec(raw);

      const hlsUrl = normalizeProtocol(hlsMatch?.[1]);
      const previewImageUrl = normalizeProtocol(previewMatch?.[1]);
      const timelineThumbnails = parseVkTimelineThumbs(thumbsMatch?.[1]);

      if (previewImageUrl) {
        callbacks.onPreview?.(animeId, video.number, video.video_id, previewImageUrl);
      }

      const headers = { 'User-Agent': DESKTOP_CHROME_UA };

      if (hlsUrl) {
        const stream: ResolvedStream = {
          videoId: video.video_id,
          playerId: 8,
          playerName: 'VK',
          qualities: [
            {
              label: 'Авто',
              height: 0,
              url: hlsUrl,
              contentType: 'hls',
              headers,
            },
          ],
          defaultQualityIndex: 0,
          previewImageUrl,
          timelineThumbnails,
          durationSec: video.duration > 0 ? video.duration : undefined,
          skips: buildSkipsFromVideo(video),
          iframeUrl,
          resolvedAt: Date.now(),
        };
        void parseHlsMasterVariants(hlsUrl, headers).then((variants) => {
          if (variants.length > 1) {
            callbacks.onUpdateStream?.(video.video_id, { ...stream, qualities: variants });
          }
        });
        return { stream };
      }

      const mp4Qualities: StreamQuality[] = [];
      const mp4Keys: [string, number][] = [
        ['url1080', 1080],
        ['url720', 720],
        ['url480', 480],
        ['url360', 360],
        ['url240', 240],
      ];
      for (const [k, h] of mp4Keys) {
        const m = new RegExp(`"${k}"\\s*:\\s*"([^"]+)"`).exec(raw);
        const u = normalizeProtocol(m?.[1]);
        if (u) {
          mp4Qualities.push({
            label: `${h}p`,
            height: h,
            url: u,
            contentType: 'progressive',
            headers,
          });
        }
      }
      if (mp4Qualities.length > 0) {
        return {
          stream: {
            videoId: video.video_id,
            playerId: 8,
            playerName: 'VK',
            qualities: mp4Qualities,
            defaultQualityIndex: 0,
            previewImageUrl,
            timelineThumbnails,
            durationSec: video.duration > 0 ? video.duration : undefined,
            skips: buildSkipsFromVideo(video),
            iframeUrl,
            resolvedAt: Date.now(),
          },
        };
      }

      const errMsg = extractVkErrorMessage(raw);
      if (errMsg) {
        if (/изъят|правовлад|removed|copyright|удален|доступ/i.test(errMsg)) {
          return { dmcaError: errMsg };
        }
        return { softError: errMsg };
      }
      return {};
    };

    // Hedged host race: start vkvideo.ru immediately; if no answer in 1.2s (or fast failure), race vk.com in parallel
    const winner = await new Promise<{ stream?: ResolvedStream; dmcaError?: string; softError?: string }>((resolve) => {
      let settled = false;
      let startedSecond = false;
      let finishedCount = 0;
      let lastSoft: string | undefined;

      const finish = (res: { stream?: ResolvedStream; dmcaError?: string; softError?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(hedgeTimer);
        resolve(res);
      };

      const launchHost = (host: 'https://vkvideo.ru' | 'https://vk.com') => {
        void tryHost(host)
          .then((res) => {
            if (settled) return;
            if (res.stream || res.dmcaError) {
              finish(res);
              return;
            }
            if (res.softError) lastSoft = res.softError;
            finishedCount += 1;
            if (!startedSecond) {
              startedSecond = true;
              clearTimeout(hedgeTimer);
              launchHost('https://vk.com');
            } else if (finishedCount >= 2) {
              finish({ softError: lastSoft });
            }
          })
          .catch(() => {
            if (settled) return;
            finishedCount += 1;
            if (!startedSecond) {
              startedSecond = true;
              clearTimeout(hedgeTimer);
              launchHost('https://vk.com');
            } else if (finishedCount >= 2) {
              finish({ softError: lastSoft });
            }
          });
      };

      const hedgeTimer = setTimeout(() => {
        if (!settled && !startedSecond) {
          startedSecond = true;
          launchHost('https://vk.com');
        }
      }, 1200);

      launchHost('https://vkvideo.ru');
    });

    if (winner.stream) return winner.stream;
    if (winner.dmcaError) throw new Error(`VK: ${winner.dmcaError}`);
    if (winner.softError) lastVkError = winner.softError;
  }

  if (lastVkError) {
    throw new Error(`VK: ${lastVkError}`);
  }

  return {
    videoId: video.video_id,
    playerId: 8,
    playerName: 'VK',
    qualities: [],
    defaultQualityIndex: 0,
    skips: buildSkipsFromVideo(video),
    unsupportedDirectHlsReason:
      'VK не вернул открытый HLS (.m3u8) поток для этого видео (возможно, видео приватное или требует авторизации VK).',
    iframeUrl,
    resolvedAt: Date.now(),
  };
}
