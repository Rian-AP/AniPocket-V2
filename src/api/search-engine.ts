import {
  fetchAnimeByQuery,
  fetchTop100Anime,
  searchAnime,
  type YaniAnimeCard,
} from '@/api/yani';
import { readAppPreferences } from '@/utils/auth-storage';
import { readHomeSnapshot } from '@/utils/home-cache';

export function isAdultAnime(item: YaniAnimeCard): boolean {
  const value = item.min_age?.value ?? 0;
  const title = (item.min_age?.title ?? '').toUpperCase();
  return value >= 5 || title.includes('18+') || title.includes('RX') || title.includes('R+');
}

export function applyAdultFilter(items: YaniAnimeCard[]): YaniAnimeCard[] {
  if (!readAppPreferences().hideAdultContent) return items;
  return items.filter((item) => !isAdultAnime(item));
}

let localIndex: YaniAnimeCard[] = [];
let indexWarmed = false;
let indexPromise: Promise<void> | null = null;

function mergeIntoLocalIndex(cards: YaniAnimeCard[]) {
  if (!cards.length) return;
  const map = new Map<number, YaniAnimeCard>();
  for (const item of localIndex) {
    map.set(item.anime_id, item);
  }
  for (const item of cards) {
    if (!map.has(item.anime_id)) {
      map.set(item.anime_id, item);
    }
  }
  localIndex = Array.from(map.values());
}

/**
 * Seeds the in-memory instant search index from cached Home snapshot + Top-100 catalog
 * so 1-2 character queries ("в", "а", "на") return real anime immediately at 0ms like Apple TV.
 */
export function warmSearchIndex(): void {
  if (localIndex.length === 0) {
    const snap = readHomeSnapshot();
    if (snap?.topAnime?.length) {
      mergeIntoLocalIndex(snap.topAnime);
    }
  }

  if (indexWarmed || indexPromise) return;
  indexPromise = fetchTop100Anime()
    .then((top100) => {
      mergeIntoLocalIndex(top100);
      indexWarmed = true;
    })
    .catch(() => {
      // Non-critical: index stays seeded with whatever is available
    })
    .finally(() => {
      indexPromise = null;
    });
}

const CJK_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

function hasJapaneseChars(text: string): boolean {
  return CJK_REGEX.test(text);
}

/**
 * Synchronous local search matching Russian title + Latin/Romaji slug (`anime_url`),
 * ranking prefix matches > word-boundary matches > substring matches.
 */
export function searchLocalIndex(query: string, limit = 16): YaniAnimeCard[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const prefix: YaniAnimeCard[] = [];
  const wordStart: YaniAnimeCard[] = [];
  const contains: YaniAnimeCard[] = [];

  for (const item of localIndex) {
    const title = item.title.toLowerCase();
    const slug = (item.anime_url ?? '').toLowerCase().replace(/-/g, ' ');

    if (title.startsWith(q) || slug.startsWith(q)) {
      prefix.push(item);
    } else if (
      title.includes(` ${q}`) ||
      title.includes(`«${q}`) ||
      title.includes(`-${q}`) ||
      slug.includes(` ${q}`)
    ) {
      wordStart.push(item);
    } else if (title.includes(q) || slug.includes(q)) {
      contains.push(item);
    }
  }

  return applyAdultFilter([...prefix, ...wordStart, ...contains]).slice(0, limit);
}

/**
 * Smart 3-tier multilingual YummyAnime search (Russian, English, Romaji, Japanese Kanji & Kana):
 * - 1 char: instant local Top-100 match (API rejects < 2 chars)
 * - 2 chars: merges instant local match with `GET /anime?q=...&sort=top` (supports 2-kanji JP like "鬼滅", "進撃")
 * - 3+ chars: full relevance-ranked `GET /search?q=...` (natively supports RU / EN / Romaji / Kanji / Kana)
 */
export async function smartSearchAnime(
  query: string,
  signal?: AbortSignal,
): Promise<{ items: YaniAnimeCard[]; isDefinitive: boolean }> {
  const q = query.trim();
  if (!q) return { items: [], isDefinitive: false };

  if (q.length === 1) {
    if (!indexWarmed && indexPromise) {
      await indexPromise;
    }
    return { items: searchLocalIndex(q, 20), isDefinitive: false };
  }

  if (q.length === 2) {
    const [local, remote] = await Promise.all([
      Promise.resolve(searchLocalIndex(q, 12)),
      fetchAnimeByQuery(`q=${encodeURIComponent(q)}&sort=top`, 24, signal).catch(
        () => [] as YaniAnimeCard[],
      ),
    ]);
    const seen = new Set<number>();
    const merged: YaniAnimeCard[] = [];
    for (const item of [...local, ...remote]) {
      if (seen.has(item.anime_id)) continue;
      seen.add(item.anime_id);
      merged.push(item);
    }
    // 2 Japanese kanji/kana characters form a real word (e.g. "鬼滅", "進撃")
    return { items: applyAdultFilter(merged).slice(0, 24), isDefinitive: hasJapaneseChars(q) };
  }

  const remote = await searchAnime(q, 24, signal);
  return { items: applyAdultFilter(remote), isDefinitive: true };
}

/**
 * Builds an Apple TV autocomplete suggestion from the best matching title.
 */
export function buildSearchSuggestion(
  query: string,
  items: YaniAnimeCard[],
): { prefix: string; suffix: string; full: string } | null {
  const q = query.trim();
  if (!q || items.length === 0) return null;

  const lowerQ = q.toLowerCase();
  const prefixMatch = items.find((item) => item.title.toLowerCase().startsWith(lowerQ));
  const best = prefixMatch ?? items[0];
  if (!best) return null;

  const full = best.title;
  if (full.toLowerCase() === lowerQ) return null;

  if (full.toLowerCase().startsWith(lowerQ)) {
    return {
      prefix: full.slice(0, q.length),
      suffix: full.slice(q.length),
      full,
    };
  }

  return {
    prefix: '',
    suffix: full,
    full,
  };
}
