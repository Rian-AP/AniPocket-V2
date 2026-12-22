import type { YaniAnimeVideo } from '@/api/yani';

export const IOS_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
export const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const YUMMY_ORIGIN = 'https://ru.yummyani.me';
export const YUMMY_REFERER = 'https://ru.yummyani.me/';

export type StreamContentType = 'hls' | 'progressive';

export interface StreamQuality {
  label: string;
  height: number; // 0 = Auto ABR
  url: string;
  contentType: StreamContentType;
  headers?: Record<string, string>;
  /** For Aksor lazy conversion of secondary qualities */
  mpdUrl?: string;
}

export type TimelineThumbnails =
  | {
      type: 'frames';
      urls: string[];
    }
  | {
      type: 'sprite';
      frameWidth: number;
      frameHeight: number;
      cols: number;
      rows: number;
      totalCount: number;
      urls: string[];
    };

export interface SkipInterval {
  start: number;
  end: number;
}

export interface ResolvedStream {
  videoId: number;
  playerId: number;
  playerName: string;
  qualities: StreamQuality[];
  defaultQualityIndex: number;
  previewImageUrl?: string;
  timelineThumbnails?: TimelineThumbnails;
  durationSec?: number;
  skips?: {
    opening?: SkipInterval;
    ending?: SkipInterval;
  };
  /** Set when a balancer does not expose a playable direct HLS .m3u8 stream */
  unsupportedDirectHlsReason?: string;
  iframeUrl: string;
  resolvedAt: number;
}

export interface ExtractorCallbacks {
  onPreview?: (animeId: number | undefined, episodeNumber: string | undefined, videoId: number, url?: string) => void;
  onUpdateStream?: (videoId: number, updated: ResolvedStream) => void;
}

export async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = 9000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Сервер плеера не отвечает (таймаут соединения)');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeProtocol(url?: string | null): string {
  if (!url) return '';
  const s = url.trim().replace(/\\\//g, '/');
  if (!s) return '';
  if (s.startsWith('//')) return `https:${s}`;
  return s;
}

export function getOrigin(url: string, fallback = 'https://kodikplayer.com'): string {
  const m = /^(https?:\/\/[^/]+)/i.exec(url);
  return m?.[1] ?? fallback;
}

export function parseQueryParams(url: string): Record<string, string> {
  const qIdx = url.indexOf('?');
  if (qIdx < 0) return {};
  const query = url.slice(qIdx + 1).split('#')[0];
  const out: Record<string, string> = {};
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const k = eq >= 0 ? pair.slice(0, eq) : pair;
    const v = eq >= 0 ? pair.slice(eq + 1) : '';
    try {
      out[decodeURIComponent(k.replace(/\+/g, ' '))] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      out[k] = v;
    }
  }
  return out;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function decodeBase64(input: string): string {
  const cleaned = input.replace(/[^A-Za-z0-9+/=]/g, '');
  const padded =
    cleaned.length % 4 === 0 ? cleaned : cleaned + '='.repeat(4 - (cleaned.length % 4));
  let out = '';
  for (let i = 0; i < padded.length; i += 4) {
    const c1 = BASE64_CHARS.indexOf(padded[i]);
    const c2 = BASE64_CHARS.indexOf(padded[i + 1]);
    const c3 = BASE64_CHARS.indexOf(padded[i + 2]);
    const c4 = BASE64_CHARS.indexOf(padded[i + 3]);
    if (c1 < 0 || c2 < 0) break;
    const n = (c1 << 18) | (c2 << 12) | ((c3 < 0 ? 0 : c3) << 6) | (c4 < 0 ? 0 : c4);
    out += String.fromCharCode((n >> 16) & 255);
    if (c3 >= 0) out += String.fromCharCode((n >> 8) & 255);
    if (c4 >= 0) out += String.fromCharCode(n & 255);
  }
  return out;
}

// Pure-JS Windows-1251 decoder (Hermes on iOS only guarantees UTF-8 in TextDecoder)
const CP1251_HIGH =
  'ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—\u0098™љ›њќћџ\u00A0ЎўЈ¤Ґ¦§Ё©Є«¬\u00AD®Ї°±Ііґµ¶·ё№є»јЅѕї' +
  'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюя';

export function decodeWindows1251(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += b < 0x80 ? String.fromCharCode(b) : (CP1251_HIGH[b - 0x80] ?? '?');
  }
  return out;
}

export function buildSkipsFromVideo(video: YaniAnimeVideo): ResolvedStream['skips'] {
  const op = video.skips?.opening;
  const ed = video.skips?.ending;
  const opening =
    op && op.length > 0 ? { start: Math.max(0, op.time), end: op.time + op.length } : undefined;
  const ending =
    ed && ed.length > 0 ? { start: Math.max(0, ed.time), end: ed.time + ed.length } : undefined;
  if (!opening && !ending) return undefined;
  return { opening, ending };
}

export function normalizeStandardHeight(height: number): number {
  if (height >= 2000) return 2160;
  if (height >= 1350) return 1440;
  if (height >= 1000) return 1080;
  if (height >= 680) return 720;
  if (height >= 440) return 480;
  if (height >= 320) return 360;
  return height;
}

export function formatQualityBadge(height: number): string {
  if (height >= 2160) return '4K';
  if (height >= 1440) return '2K';
  if (height > 0) return `${height}p`;
  return 'Авто';
}

export function getMaxQualityHeight(stream?: ResolvedStream | null): number {
  if (!stream?.qualities?.length) return 0;
  let max = 0;
  for (const q of stream.qualities) {
    if (q.height > max) max = q.height;
  }
  return max;
}

/**
 * Fetches an HLS master `.m3u8` and extracts individual quality variants.
 * Marks every entry with `contentType: 'hls'` so Apple's AVPlayer plays even
 * extension-less variant URLs (such as OK/VK CDN `/video/` paths).
 */
export async function parseHlsMasterVariants(
  masterUrl: string,
  headers?: Record<string, string>,
): Promise<StreamQuality[]> {
  const autoEntry: StreamQuality = {
    label: 'Авто',
    height: 0,
    url: masterUrl,
    contentType: 'hls',
    headers,
  };
  try {
    const res = await fetchWithTimeout(masterUrl, { headers }, 7000);
    if (!res.ok) return [autoEntry];
    const text = await res.text();
    if (!text.includes('#EXT-X-STREAM-INF')) return [autoEntry];

    const lines = text.split(/\r?\n/);
    const baseDir = masterUrl.slice(0, masterUrl.lastIndexOf('/') + 1);
    const origin = getOrigin(masterUrl);
    const byHeight = new Map<number, { quality: StreamQuality; bandwidth: number }>();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
      const resMatch = /RESOLUTION=(\d+)x(\d+)/i.exec(line);
      const rawHeight = resMatch ? parseInt(resMatch[2], 10) : 0;
      const bwMatch = /BANDWIDTH=(\d+)/i.exec(line);
      const bandwidth = bwMatch ? parseInt(bwMatch[1], 10) : 0;

      // Find next non-comment line
      let nextUrl = '';
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j]?.trim() ?? '';
        if (!candidate) continue;
        if (candidate.startsWith('#')) break;
        nextUrl = candidate;
        break;
      }
      if (!nextUrl || rawHeight <= 0) continue;

      const normHeight = normalizeStandardHeight(rawHeight);
      if (normHeight < 240) continue;

      let resolved = nextUrl;
      if (nextUrl.startsWith('//')) resolved = `https:${nextUrl}`;
      else if (nextUrl.startsWith('/')) resolved = `${origin}${nextUrl}`;
      else if (!/^https?:\/\//i.test(nextUrl)) resolved = `${baseDir}${nextUrl.replace(/^\.\//, '')}`;

      const prev = byHeight.get(normHeight);
      if (!prev || bandwidth > prev.bandwidth) {
        byHeight.set(normHeight, {
          bandwidth,
          quality: {
            label: formatQualityBadge(normHeight),
            height: normHeight,
            url: resolved,
            contentType: 'hls',
            headers,
          },
        });
      }
    }

    const variants = Array.from(byHeight.values())
      .map((v) => v.quality)
      .sort((a, b) => b.height - a.height);

    return variants.length > 0 ? [autoEntry, ...variants] : [autoEntry];
  } catch {
    return [autoEntry];
  }
}
