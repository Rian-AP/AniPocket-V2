import { convertAksorMpdToLocalHls } from '@/api/aksor-hls';
import {
  buildSkipsFromVideo,
  fetchWithTimeout,
  IOS_SAFARI_UA,
  normalizeProtocol,
  type ResolvedStream,
  type StreamQuality,
} from '@/api/extractors/common';
import { normalizeIframeUrl, type YaniAnimeVideo } from '@/api/yani';

import {
  resolveAksorNative,
  resolveAksorQualityNative,
} from '../../../modules/local-hls-server';

interface AksorVideoResponse {
  id: string;
  opening_start?: number;
  opening_length?: number;
  ending_start?: number;
  ending_length?: number;
  qualities?: {
    q4k?: string | null;
    q2k?: string | null;
    q1080?: string | null;
    q720?: string | null;
    q480?: string | null;
    q360?: string | null;
  };
}

const aksorConvertInflight = new Map<string, Promise<string>>();

export async function resolveAksorQualityUrl(
  videoId: number,
  quality: StreamQuality,
): Promise<string> {
  if (quality.url) return quality.url;
  if (!quality.mpdUrl) throw new Error('Aksor MPD URL отсутствует');

  const inflightKey = `${videoId}:${quality.label}:${quality.mpdUrl}`;
  const existing = aksorConvertInflight.get(inflightKey);
  if (existing) return existing;

  const task = (async () => {
    const nativeUrl = await resolveAksorQualityNative({
      videoId,
      label: quality.label,
      mpdUrl: quality.mpdUrl!,
    });
    if (nativeUrl) {
      quality.url = nativeUrl;
      quality.contentType = 'hls';
      return nativeUrl;
    }

    const res = await fetchWithTimeout(
      quality.mpdUrl!,
      {
        headers: {
          'User-Agent': IOS_SAFARI_UA,
          Referer: 'https://player.aksor.tv/',
        },
      },
      9000,
    );
    if (!res.ok) {
      throw new Error(`Aksor поток недоступен (HTTP ${res.status})`);
    }
    const mpdXml = await res.text();
    const localHls = await convertAksorMpdToLocalHls(
      `v${videoId}_${quality.label}`,
      quality.mpdUrl!,
      mpdXml,
    );
    if (!localHls) {
      throw new Error('Не удалось преобразовать Aksor DASH в HLS');
    }
    quality.url = localHls;
    quality.contentType = 'hls';
    return localHls;
  })().finally(() => {
    aksorConvertInflight.delete(inflightKey);
  });

  aksorConvertInflight.set(inflightKey, task);
  return task;
}

function pickInitialAksorIndex(qualities: StreamQuality[], preferredHeight?: number): number {
  if (!preferredHeight || preferredHeight <= 0) return 0;
  const exactIdx = qualities.findIndex((q) => q.height === preferredHeight);
  if (exactIdx >= 0) return exactIdx;
  const notHigherIdx = qualities.findIndex((q) => q.height > 0 && q.height <= preferredHeight);
  return notHigherIdx >= 0 ? notHigherIdx : 0;
}

/**
 * Fastest working Aksor `.m3u8` extractor on iOS:
 * - Aksor CDN serves fMP4 MPEG-DASH `.mpd` (H.264 `avc1` + AAC `mp4a.40.2`, no server `.m3u8`).
 * - Single JSON API call (`GET /api/video/{id}`, ~150ms keep-alive) + single `.mpd` fetch (~450ms)
 *   converted in <1ms to native HLS v7 fMP4 on loopback `LocalHlsServer` (`127.0.0.1`).
 * - AVPlayer fetches `.m4s` segments directly from CDN in hardware with zero transcoding.
 */
export async function extractAksorStream(
  video: YaniAnimeVideo,
  preferredHeight?: number,
): Promise<ResolvedStream> {
  const iframeUrl = normalizeIframeUrl(video.iframe_url);
  const baseSkips = buildSkipsFromVideo(video);

  // Native Swift Aksor resolver: API + MPD XML -> Local HLS v7 directly inside LocalHlsServer (0 XML over bridge)
  const nativeRes = await resolveAksorNative({
    iframeUrl,
    videoId: video.video_id,
    preferredQuality: preferredHeight,
  });
  if (nativeRes && nativeRes.qualities.length > 0) {
    const skips =
      baseSkips || nativeRes.skips
        ? {
            opening: baseSkips?.opening ?? nativeRes.skips?.opening,
            ending: baseSkips?.ending ?? nativeRes.skips?.ending,
          }
        : undefined;
    return {
      videoId: video.video_id,
      playerId: 1,
      playerName: 'Aksor',
      qualities: nativeRes.qualities,
      defaultQualityIndex: nativeRes.defaultQualityIndex,
      durationSec: video.duration > 0 ? video.duration : undefined,
      skips,
      iframeUrl,
      resolvedAt: Date.now(),
    };
  }

  const idMatch = /\/video\/([a-zA-Z0-9_-]+)/.exec(iframeUrl);
  const aksorId = idMatch?.[1];
  if (!aksorId) {
    throw new Error('Aksor: некорректный ID видео');
  }

  const res = await fetchWithTimeout(
    `https://player.aksor.tv/api/video/${encodeURIComponent(aksorId)}`,
    {
      headers: {
        'User-Agent': IOS_SAFARI_UA,
        Accept: 'application/json',
        Referer: 'https://player.aksor.tv/',
      },
    },
    9000,
  );
  if (!res.ok) {
    throw new Error(`Aksor API ошибка (HTTP ${res.status})`);
  }

  const data = (await res.json()) as AksorVideoResponse;
  const qMap = data.qualities ?? {};
  const candidates: [string, number, string | null | undefined][] = [
    ['4K', 2160, qMap.q4k],
    ['2K', 1440, qMap.q2k],
    ['1080p', 1080, qMap.q1080],
    ['720p', 720, qMap.q720],
    ['480p', 480, qMap.q480],
    ['360p', 360, qMap.q360],
  ];

  const qualities: StreamQuality[] = [];
  for (const [label, height, rawUrl] of candidates) {
    const clean = normalizeProtocol(rawUrl);
    if (!clean) continue;
    const isMpd = clean.toLowerCase().includes('.mpd');
    const isM3u8 = clean.toLowerCase().includes('.m3u8');
    qualities.push({
      label,
      height,
      url: isMpd ? '' : clean,
      contentType: isMpd || isM3u8 ? 'hls' : 'progressive',
      mpdUrl: isMpd ? clean : undefined,
      headers: { Referer: 'https://player.aksor.tv/' },
    });
  }

  if (qualities.length === 0) {
    throw new Error('Aksor не вернул доступных качеств');
  }

  // Convert the target (user-preferred or highest) quality MPD -> local HLS v7 immediately
  const targetIdx = pickInitialAksorIndex(qualities, preferredHeight);
  const target = qualities[targetIdx];
  if (target && !target.url && target.mpdUrl) {
    await resolveAksorQualityUrl(video.video_id, target);
  }

  const aksorOpening =
    (data.opening_length ?? 0) > 0
      ? {
          start: data.opening_start ?? 0,
          end: (data.opening_start ?? 0) + (data.opening_length ?? 0),
        }
      : undefined;
  const aksorEnding =
    (data.ending_length ?? 0) > 0
      ? {
          start: data.ending_start ?? 0,
          end: (data.ending_start ?? 0) + (data.ending_length ?? 0),
        }
      : undefined;

  const skips =
    baseSkips || aksorOpening || aksorEnding
      ? {
          opening: baseSkips?.opening ?? aksorOpening,
          ending: baseSkips?.ending ?? aksorEnding,
        }
      : undefined;

  return {
    videoId: video.video_id,
    playerId: 1,
    playerName: 'Aksor',
    qualities,
    defaultQualityIndex: targetIdx,
    durationSec: video.duration > 0 ? video.duration : undefined,
    skips,
    iframeUrl,
    resolvedAt: Date.now(),
  };
}
