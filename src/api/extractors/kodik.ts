import { Platform, Settings } from 'react-native';

import {
  buildSkipsFromVideo,
  decodeBase64,
  fetchWithTimeout,
  getOrigin,
  IOS_SAFARI_UA,
  normalizeProtocol,
  YUMMY_REFERER,
  type ExtractorCallbacks,
  type ResolvedStream,
  type StreamQuality,
} from '@/api/extractors/common';
import { normalizeIframeUrl, type YaniAnimeVideo } from '@/api/yani';

import { fetchKodikPreviewNative, resolveKodikNative } from '../../../modules/local-hls-server';

const KODIK_SIGNS_STORAGE_KEY = 'anipocket_kodik_signs_v1';
const SIGN_FALLBACK_TTL_MS = 6 * 60 * 60 * 1000;
const SIGN_SAFETY_MARGIN_MS = 15 * 60 * 1000;

interface KodikSignSession {
  origin: string;
  endpoint: string;
  d: string;
  d_sign: string;
  pd: string;
  pd_sign: string;
  ref: string;
  ref_sign: string;
  expiresAt: number;
}

const signCacheByOrigin = new Map<string, KodikSignSession>();
let cachedKodikEndpoint = '/ftor';
let storageLoaded = false;

function parseKodikSignExpiryMs(sign?: string): number {
  if (!sign) return Date.now() + SIGN_FALLBACK_TTL_MS;
  // Kodik signs end with `:YYMMDDHHMM` (e.g. `:2612220756` = 2026-12-22 07:56 UTC)
  const m = /:(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(sign.trim());
  if (!m) return Date.now() + SIGN_FALLBACK_TTL_MS;
  const year = 2000 + parseInt(m[1], 10);
  const month = parseInt(m[2], 10) - 1;
  const day = parseInt(m[3], 10);
  const hour = parseInt(m[4], 10);
  const minute = parseInt(m[5], 10);
  const ts = Date.UTC(year, month, day, hour, minute);
  if (!Number.isFinite(ts) || ts < Date.now() - 86_400_000) {
    return Date.now() + SIGN_FALLBACK_TTL_MS;
  }
  return ts;
}

function hydratePersistedSigns() {
  if (storageLoaded) return;
  storageLoaded = true;
  if (Platform.OS !== 'ios') return;
  try {
    const raw = Settings.get(KODIK_SIGNS_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw) return;
    const parsed = JSON.parse(raw) as KodikSignSession;
    if (
      parsed?.origin &&
      parsed.d_sign &&
      parsed.pd_sign &&
      parsed.ref_sign &&
      parsed.expiresAt > Date.now() + SIGN_SAFETY_MARGIN_MS
    ) {
      signCacheByOrigin.set(parsed.origin, parsed);
      if (parsed.endpoint?.startsWith('/')) {
        cachedKodikEndpoint = parsed.endpoint;
      }
    }
  } catch {
    // Ignore corrupted persisted cache
  }
}

function persistSignSession(session: KodikSignSession) {
  signCacheByOrigin.set(session.origin, session);
  if (Platform.OS !== 'ios') return;
  try {
    Settings.set({ [KODIK_SIGNS_STORAGE_KEY]: JSON.stringify(session) });
  } catch {
    // Ignore storage write errors
  }
}

function getValidSignSession(origin: string): KodikSignSession | null {
  hydratePersistedSigns();
  const session = signCacheByOrigin.get(origin);
  if (!session) return null;
  if (Date.now() + SIGN_SAFETY_MARGIN_MS >= session.expiresAt) {
    signCacheByOrigin.delete(origin);
    return null;
  }
  return session;
}

function parseKodikPathInfo(iframeUrl: string): { type: string; id: string; hash: string } | null {
  // Matches: https://kodikplayer.com/video/86165/1b0ce05ee81a5f5c815c6dbd2f40b7e7/720p?...
  //          https://kodik.info/seria/12345/abcdef0123456789/720p?...
  const m = /\/(video|seria)\/(\d+)\/([a-f0-9]{16,64})(?:\/|\?|$)/i.exec(iframeUrl);
  if (!m) return null;
  return {
    type: m[1].toLowerCase(),
    id: m[2],
    hash: m[3],
  };
}

function decodeKodikSrc(encoded: string): string | null {
  if (encoded.includes('m3u8') || encoded.startsWith('http') || encoded.startsWith('//')) {
    return normalizeProtocol(encoded);
  }
  // Try shift 18 first (current Kodik default), then auto-scan 0..25 if Kodik rotates it
  const shifts = [18, ...Array.from({ length: 26 }, (_, i) => i).filter((x) => x !== 18)];
  for (const shift of shifts) {
    let rot = '';
    for (let i = 0; i < encoded.length; i++) {
      const code = encoded.charCodeAt(i);
      if (code >= 97 && code <= 122) {
        rot += String.fromCharCode(((code - 97 + shift) % 26) + 97);
      } else if (code >= 65 && code <= 90) {
        rot += String.fromCharCode(((code - 65 + shift) % 26) + 65);
      } else {
        rot += encoded[i];
      }
    }
    try {
      const decoded = decodeBase64(rot);
      if (decoded.includes('.m3u8') || decoded.includes('.mp4')) {
        return normalizeProtocol(decoded);
      }
    } catch {
      // Continue trying shifts
    }
  }
  return null;
}

async function discoverKodikEndpoint(origin: string, html: string): Promise<string> {
  const pjsMatch = /(\/assets\/js\/app\.player_single\.[^'"]+)/.exec(html);
  if (!pjsMatch) return cachedKodikEndpoint;
  try {
    const jsRes = await fetchWithTimeout(
      `${origin}${pjsMatch[1]}`,
      { headers: { 'User-Agent': IOS_SAFARI_UA, Referer: `${origin}/` } },
      7000,
    );
    if (jsRes.ok) {
      const js = await jsRes.text();
      const epMatch = /type:\s*"POST",\s*url:\s*atob\("([^"]+)"\)/.exec(js);
      if (epMatch) {
        const decoded = decodeBase64(epMatch[1]).trim();
        if (decoded.startsWith('/')) {
          cachedKodikEndpoint = decoded;
        }
      }
    }
  } catch {
    // Keep existing endpoint
  }
  return cachedKodikEndpoint;
}

function parseKodikThumbnails(html: string): string[] {
  const thumbMatch = /thumbnails\s*=\s*(\[[^\]]+\])/.exec(html);
  if (!thumbMatch) return [];
  try {
    const parsed = JSON.parse(thumbMatch[1]) as string[];
    return parsed.map((u) => normalizeProtocol(u)).filter(Boolean);
  } catch {
    return [];
  }
}

async function fetchKodikIframeBootstrap(iframeUrl: string, origin: string) {
  const pageRes = await fetchWithTimeout(
    iframeUrl,
    {
      headers: {
        'User-Agent': IOS_SAFARI_UA,
        Referer: YUMMY_REFERER,
      },
    },
    9000,
  );
  if (!pageRes.ok) {
    throw new Error(`Kodik недоступен (HTTP ${pageRes.status})`);
  }
  const html = await pageRes.text();
  const thumbUrls = parseKodikThumbnails(html);

  const upMatch = /urlParams\s*=\s*'([^']+)'/.exec(html);
  const vType =
    /vInfo\.type\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1] ??
    /var\s+type\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1];
  const vHash = /vInfo\.hash\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1];
  const vId = /vInfo\.id\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1];

  if (!upMatch || !vType || !vHash || !vId) {
    throw new Error('Не удалось разобрать параметры Kodik');
  }

  const up = JSON.parse(upMatch[1]) as Record<string, string>;
  let decodedRef = up.ref ?? '';
  try {
    decodedRef = decodeURIComponent(decodedRef);
  } catch {
    // Keep raw
  }

  const expiresAt = Math.min(
    parseKodikSignExpiryMs(up.d_sign),
    parseKodikSignExpiryMs(up.pd_sign),
    parseKodikSignExpiryMs(up.ref_sign),
  );

  const session: KodikSignSession = {
    origin,
    endpoint: cachedKodikEndpoint,
    d: up.d ?? 'ru.yummyani.me',
    d_sign: up.d_sign ?? '',
    pd: up.pd ?? 'kodikplayer.com',
    pd_sign: up.pd_sign ?? '',
    ref: decodedRef,
    ref_sign: up.ref_sign ?? '',
    expiresAt,
  };
  persistSignSession(session);

  return {
    html,
    thumbUrls,
    session,
    vType,
    vHash,
    vId,
  };
}

async function postKodikFtor(
  origin: string,
  endpoint: string,
  iframeUrl: string,
  session: KodikSignSession,
  vType: string,
  vId: string,
  vHash: string,
): Promise<Response> {
  const body = new URLSearchParams({
    d: session.d,
    d_sign: session.d_sign,
    pd: session.pd,
    pd_sign: session.pd_sign,
    ref: session.ref,
    ref_sign: session.ref_sign,
    bad_user: 'true',
    cdn_is_working: 'true',
    type: vType,
    hash: vHash,
    id: vId,
  }).toString();

  return fetchWithTimeout(
    `${origin}${endpoint}`,
    {
      method: 'POST',
      headers: {
        'User-Agent': IOS_SAFARI_UA,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: origin,
        Referer: iframeUrl,
        Accept: 'application/json, text/javascript, */*; q=0.01',
      },
      body,
    },
    8000,
  );
}

function parseKodikLinksToQualities(
  rawLinks: Record<string, { src: string; type?: string }[]>,
  origin: string,
): StreamQuality[] {
  const qualities: StreamQuality[] = [];
  const sortedKeys = Object.keys(rawLinks)
    .map((k) => ({ key: k, num: parseInt(k, 10) || 0 }))
    .sort((a, b) => b.num - a.num);

  for (const { key, num } of sortedKeys) {
    const first = rawLinks[key]?.[0];
    if (!first?.src) continue;
    const decoded = decodeKodikSrc(first.src);
    if (!decoded) continue;
    qualities.push({
      label: `${num || key}p`,
      height: num,
      url: decoded,
      contentType: decoded.includes('.m3u8') ? 'hls' : 'progressive',
      headers: {
        Referer: `${origin}/`,
        'User-Agent': IOS_SAFARI_UA,
      },
    });
  }
  return qualities;
}

/**
 * Fastest working Kodik `.m3u8` extractor:
 * - Fast path (1 RTT, ~220ms): reuses cached domain-level HMAC signs (`d_sign`/`pd_sign`/`ref_sign`,
 *   valid ~24h and persisted in NSUserDefaults) with `type/id/hash` parsed straight from `iframe_url`
 *   to hit `POST /ftor` directly without downloading the 18 KB iframe HTML.
 * - Self-healing fallback: automatically refreshes signs from iframe HTML (and discovers rotated
 *   endpoint from `app.player_single.*.js` on 404) if cached signs expire or return empty links.
 */
export async function extractKodikStream(
  video: YaniAnimeVideo,
  animeId: number | undefined,
  callbacks: ExtractorCallbacks,
): Promise<ResolvedStream> {
  const iframeUrl = normalizeIframeUrl(video.iframe_url);
  const origin = getOrigin(iframeUrl, 'https://kodikplayer.com');

  // Native Swift off-JS-thread resolver (HTTP/2+HTTP/3 keep-alive + UserDefaults signs)
  const nativeRes = await resolveKodikNative({ iframeUrl });
  if (nativeRes && nativeRes.qualities.length > 0) {
    if (nativeRes.previewImageUrl) {
      callbacks.onPreview?.(animeId, video.number, video.video_id, nativeRes.previewImageUrl);
    }
    return {
      videoId: video.video_id,
      playerId: 4,
      playerName: 'Kodik',
      qualities: nativeRes.qualities,
      defaultQualityIndex: 0,
      previewImageUrl: nativeRes.previewImageUrl,
      timelineThumbnails: nativeRes.thumbnails?.length
        ? { type: 'frames', urls: nativeRes.thumbnails }
        : undefined,
      durationSec: video.duration > 0 ? video.duration : undefined,
      skips: buildSkipsFromVideo(video),
      iframeUrl,
      resolvedAt: Date.now(),
    };
  }

  let thumbUrls: string[] = [];
  let qualities: StreamQuality[] = [];

  // 1-RTT Fast Path: reuse valid cached signs + path-extracted {type, id, hash}
  const cachedSession = getValidSignSession(origin);
  const pathInfo = parseKodikPathInfo(iframeUrl);

  if (cachedSession && pathInfo) {
    try {
      const fastRes = await postKodikFtor(
        origin,
        cachedSession.endpoint || cachedKodikEndpoint,
        iframeUrl,
        cachedSession,
        pathInfo.type,
        pathInfo.id,
        pathInfo.hash,
      );
      if (fastRes.ok) {
        const json = (await fastRes.json()) as {
          links?: Record<string, { src: string; type?: string }[]>;
        };
        qualities = parseKodikLinksToQualities(json.links ?? {}, origin);
      } else if (fastRes.status === 404 || fastRes.status === 403 || fastRes.status === 400) {
        signCacheByOrigin.delete(origin);
      }
    } catch {
      // Fall through to full bootstrap
    }
  }

  // Fallback / initial bootstrap path (2 RTTs): fetch iframe HTML, refresh & persist ~24h signs
  if (qualities.length === 0) {
    const boot = await fetchKodikIframeBootstrap(iframeUrl, origin);
    thumbUrls = boot.thumbUrls;

    let ftorRes = await postKodikFtor(
      origin,
      cachedKodikEndpoint,
      iframeUrl,
      boot.session,
      boot.vType,
      boot.vId,
      boot.vHash,
    );

    if (ftorRes.status === 404) {
      const discovered = await discoverKodikEndpoint(origin, boot.html);
      boot.session.endpoint = discovered;
      persistSignSession(boot.session);
      ftorRes = await postKodikFtor(
        origin,
        discovered,
        iframeUrl,
        boot.session,
        boot.vType,
        boot.vId,
        boot.vHash,
      );
    }

    if (!ftorRes.ok) {
      throw new Error(`Kodik поток недоступен (HTTP ${ftorRes.status})`);
    }

    const json = (await ftorRes.json()) as {
      links?: Record<string, { src: string; type?: string }[]>;
    };
    qualities = parseKodikLinksToQualities(json.links ?? {}, origin);
  }

  if (qualities.length === 0) {
    throw new Error('Kodik не вернул видеопоток');
  }

  const previewImageUrl =
    thumbUrls[Math.min(2, Math.floor(thumbUrls.length / 2))] ?? thumbUrls[0];
  if (previewImageUrl) {
    callbacks.onPreview?.(animeId, video.number, video.video_id, previewImageUrl);
  }

  return {
    videoId: video.video_id,
    playerId: 4,
    playerName: 'Kodik',
    qualities,
    defaultQualityIndex: 0,
    previewImageUrl,
    timelineThumbnails: thumbUrls.length > 0 ? { type: 'frames', urls: thumbUrls } : undefined,
    durationSec: video.duration > 0 ? video.duration : undefined,
    skips: buildSkipsFromVideo(video),
    iframeUrl,
    resolvedAt: Date.now(),
  };
}

/**
 * Lightweight preview frame fetch for Kodik episodes without invoking `POST /ftor`.
 * As a bonus, also seeds the ~24h Kodik sign cache if empty!
 */
export async function fetchKodikPreviewOnly(
  iframeUrl: string,
): Promise<string | undefined> {
  // Fast path: native Swift URLSession (shared HTTP/2+3 pool + native sign cache)
  const nativeThumb = await fetchKodikPreviewNative(iframeUrl).catch(() => undefined);
  if (nativeThumb !== undefined) {
    return nativeThumb ?? undefined;
  }

  const origin = getOrigin(iframeUrl, 'https://kodikplayer.com');
  const res = await fetchWithTimeout(
    iframeUrl,
    { headers: { 'User-Agent': IOS_SAFARI_UA, Referer: YUMMY_REFERER } },
    7000,
  );
  if (!res.ok) return undefined;
  const html = await res.text();

  // Opportunistically seed sign cache if not populated yet (makes subsequent Play 1-RTT!)
  if (!getValidSignSession(origin)) {
    const upMatch = /urlParams\s*=\s*'([^']+)'/.exec(html);
    if (upMatch) {
      try {
        const up = JSON.parse(upMatch[1]) as Record<string, string>;
        let decodedRef = up.ref ?? '';
        try {
          decodedRef = decodeURIComponent(decodedRef);
        } catch {
          // Keep raw
        }
        if (up.d_sign && up.pd_sign && up.ref_sign) {
          persistSignSession({
            origin,
            endpoint: cachedKodikEndpoint,
            d: up.d ?? 'ru.yummyani.me',
            d_sign: up.d_sign,
            pd: up.pd ?? 'kodikplayer.com',
            pd_sign: up.pd_sign,
            ref: decodedRef,
            ref_sign: up.ref_sign,
            expiresAt: Math.min(
              parseKodikSignExpiryMs(up.d_sign),
              parseKodikSignExpiryMs(up.pd_sign),
              parseKodikSignExpiryMs(up.ref_sign),
            ),
          });
        }
      } catch {
        // Ignore malformed urlParams
      }
    }
  }

  const thumbs = parseKodikThumbnails(html);
  return thumbs[Math.min(2, Math.floor(thumbs.length / 2))] ?? thumbs[0];
}
