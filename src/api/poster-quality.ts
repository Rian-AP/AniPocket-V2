import { Image as RNImage } from 'react-native';

import { getBestPosterUrl, type YaniFeedCarouselItem } from '@/api/yani';
import { readPosterWidths, writePosterWidths } from '@/utils/home-cache';

import { probeImageWidthsNative } from '../../modules/local-hls-server';

export interface ImageDimensions {
  width: number;
  height: number;
}

const dimensionCache = new Map<string, ImageDimensions | null>();
let hydratedFromDisk = false;

function ensureHydrated() {
  if (hydratedFromDisk) return;
  hydratedFromDisk = true;
  const saved = readPosterWidths();
  for (const [url, width] of Object.entries(saved)) {
    if (typeof width === 'number' && width > 0) {
      dimensionCache.set(url, { width, height: 0 });
    }
  }
}

function persistDimensionCache() {
  const widths: Record<string, number> = {};
  for (const [url, dims] of dimensionCache.entries()) {
    if (dims && dims.width > 0) {
      widths[url] = dims.width;
    }
  }
  writePosterWidths(widths);
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

/**
 * Parses JPEG / PNG / WebP dimensions directly from the header chunk
 * without decoding or downloading the full image file.
 * On static.yani.tv, JPEG SOF sits at ~byte 149, so a 2KB Range fetch succeeds in 1 RTT.
 */
function parseImageDimensionsFromBytes(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at bytes 16..23
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return {
      width: readUint32BE(bytes, 16),
      height: readUint32BE(bytes, 20),
    };
  }

  // JPEG: FF D8
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      while (i < bytes.length && bytes[i] === 0xff) i++;
      if (i >= bytes.length) break;

      const marker = bytes[i];
      i++;

      if (
        marker === 0xd8 ||
        marker === 0xd9 ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        continue;
      }

      if (i + 2 > bytes.length) break;
      const segmentLength = readUint16BE(bytes, i);
      if (segmentLength < 2) break;

      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) {
        if (i + 7 > bytes.length) break;
        const height = readUint16BE(bytes, i + 3);
        const width = readUint16BE(bytes, i + 5);
        if (width > 0 && height > 0) {
          return { width, height };
        }
        break;
      }

      i += segmentLength;
    }
    return null;
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      return { width, height };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits =
        bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { width, height };
    }
  }

  return null;
}

function getSizeViaRNImage(url: string): Promise<ImageDimensions | null> {
  return new Promise((resolve) => {
    RNImage.getSize(
      url,
      (width, height) => resolve({ width, height }),
      () => resolve(null),
    );
  });
}

async function fetchRangeDims(
  url: string,
  endByte: number,
  signal?: AbortSignal,
): Promise<ImageDimensions | null> {
  const res = await fetch(url, {
    headers: { Range: `bytes=0-${endByte}` },
    signal,
  });
  if (res.ok || res.status === 206) {
    const buffer = await res.arrayBuffer();
    return parseImageDimensionsFromBytes(new Uint8Array(buffer));
  }
  return null;
}

export async function probeImageDimensions(
  url: string,
  signal?: AbortSignal,
): Promise<ImageDimensions | null> {
  if (!url) return null;
  ensureHydrated();
  if (dimensionCache.has(url)) {
    return dimensionCache.get(url) ?? null;
  }

  try {
    // Fast 2KB header fetch (32x smaller than 64KB; JPEG SOF is at byte ~149 on static.yani.tv)
    const fast = await fetchRangeDims(url, 2047, signal);
    if (fast) {
      dimensionCache.set(url, fast);
      return fast;
    }

    // Rare fallback: image with large EXIF/ICC profile past 2KB
    const wide = await fetchRangeDims(url, 65535, signal);
    if (wide) {
      dimensionCache.set(url, wide);
      return wide;
    }
  } catch {
    if (signal?.aborted) return null;
  }

  const fallback = await getSizeViaRNImage(url);
  dimensionCache.set(url, fallback);
  return fallback;
}

export interface SelectHdHeroOptions {
  signal?: AbortSignal;
  /** Fired as soon as the guaranteed #1 HD item (in ranking order) is known, allowing overlapping prefetch. */
  onFirstHdFound?: (item: YaniFeedCarouselItem) => void;
}

/**
 * Selects up to `limit` high-DPI posters (`width >= minWidth`) from `top_carousel`
 * while preserving original ranking order.
 * Probes the first 18 candidates in a single parallel 2KB burst (1 RTT instead of multiple batches)
 * and fires `onFirstHdFound` immediately so hero #1 can prefetch in parallel.
 */
export async function selectHdHeroItems(
  items: YaniFeedCarouselItem[],
  limit = 8,
  minWidth = 1000,
  options?: SelectHdHeroOptions,
): Promise<YaniFeedCarouselItem[]> {
  if (items.length <= limit) {
    if (items[0]) options?.onFirstHdFound?.(items[0]);
    return items;
  }

  ensureHydrated();
  const signal = options?.signal;
  const onFirstHdFound = options?.onFirstHdFound;

  const hdItems: YaniFeedCarouselItem[] = [];
  const mediumItems: YaniFeedCarouselItem[] = [];
  const fallbackItems: YaniFeedCarouselItem[] = [];

  const initialCacheSize = dimensionCache.size;
  let notifiedFirst = false;

  const probeBatch = async (batch: YaniFeedCarouselItem[], trackFirstHd: boolean) => {
    const resolvedWidths: (number | undefined)[] = new Array(batch.length).fill(undefined);

    const checkEarlyFirst = () => {
      if (!trackFirstHd || notifiedFirst || !onFirstHdFound) return;
      for (let i = 0; i < batch.length; i++) {
        const w = resolvedWidths[i];
        if (w === undefined) return; // Earlier higher-ranked item hasn't settled yet
        if (w >= minWidth) {
          notifiedFirst = true;
          onFirstHdFound(batch[i]);
          return;
        }
      }
    };

    // Native Swift ImageIO batch burst: probes all uncached URLs in parallel over HTTP/2+HTTP/3
    const uncachedUrls = batch
      .map((item) => getBestPosterUrl(item.poster))
      .filter((u) => Boolean(u) && !dimensionCache.has(u));
    if (uncachedUrls.length > 0 && !signal?.aborted) {
      const nativeWidths = await probeImageWidthsNative(uncachedUrls).catch(() => null);
      if (nativeWidths) {
        for (const [url, width] of Object.entries(nativeWidths)) {
          if (width > 0) {
            dimensionCache.set(url, { width, height: 0 });
          }
        }
      }
    }

    const results = await Promise.all(
      batch.map(async (item, idx) => {
        const url = getBestPosterUrl(item.poster);
        const dims = await probeImageDimensions(url, signal);
        const width = dims?.width ?? 0;
        resolvedWidths[idx] = width;
        checkEarlyFirst();
        return { item, width };
      }),
    );

    for (const { item, width } of results) {
      if (width >= minWidth) {
        hdItems.push(item);
      } else if (width >= 800) {
        mediumItems.push(item);
      } else {
        fallbackItems.push(item);
      }
    }
  };

  // Single 18-item parallel burst covers >= 8 HD posters in 1 RTT in the vast majority of seasons
  const PRIMARY_BURST = 18;
  await probeBatch(items.slice(0, PRIMARY_BURST), true);

  if (!signal?.aborted && hdItems.length < limit && items.length > PRIMARY_BURST) {
    await probeBatch(items.slice(PRIMARY_BURST), !notifiedFirst);
  }

  if (dimensionCache.size !== initialCacheSize) {
    persistDimensionCache();
  }

  const selected = [...hdItems, ...mediumItems, ...fallbackItems].slice(0, limit);
  if (!notifiedFirst && selected[0]) {
    onFirstHdFound?.(selected[0]);
  }
  return selected;
}
