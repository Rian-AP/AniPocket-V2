import { Image } from 'expo-image';

import { selectHdHeroItems } from '@/api/poster-quality';
import {
  fetchFeed,
  fetchTopAnime,
  getBestPosterUrl,
  type YaniAnimeCard,
  type YaniFeedNewVideo,
  type YaniScheduleItem,
} from '@/api/yani';
import { SEARCH_CATEGORIES } from '@/constants/search-categories';
import {
  type HomeSnapshot,
  writeHomeSnapshot,
} from '@/utils/home-cache';

const HERO_ITEMS_LIMIT = 8;
const MIN_HERO_POSTER_WIDTH = 1000;
const SHELF_ITEMS_LIMIT = 14;

let inFlightBootstrap: Promise<HomeSnapshot> | null = null;

function selectUpcomingEpisodes(schedule: YaniScheduleItem[] = []): YaniScheduleItem[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const seen = new Set<number>();

  return schedule
    .filter((item) => (item.episodes?.next_date ?? 0) > nowSec - 1800)
    .sort((a, b) => (a.episodes?.next_date ?? 0) - (b.episodes?.next_date ?? 0))
    .filter((item) => {
      if (seen.has(item.anime_id)) return false;
      seen.add(item.anime_id);
      return true;
    })
    .slice(0, SHELF_ITEMS_LIMIT);
}

function deduplicateRecentVideos(videos: YaniFeedNewVideo[] = []): YaniFeedNewVideo[] {
  const seen = new Set<number>();
  const unique: YaniFeedNewVideo[] = [];

  for (const video of videos) {
    if (seen.has(video.anime_id)) continue;
    seen.add(video.anime_id);
    unique.push(video);
    if (unique.length >= SHELF_ITEMS_LIMIT) break;
  }
  return unique;
}

async function fetchAndPrepareHome(
  signal?: AbortSignal,
  skipFirstPosterWait = false,
): Promise<HomeSnapshot> {
  // Start both API calls in parallel, but DO NOT block Hero probing on fetchTopAnime
  const topPromise = fetchTopAnime(10, signal).catch(() => [] as YaniAnimeCard[]);
  const feedData = await fetchFeed(signal);
  if (signal?.aborted) {
    throw new Error('Aborted');
  }

  let firstPosterPromise: Promise<unknown> | null = null;

  const selectedHero = await selectHdHeroItems(
    feedData.top_carousel?.items ?? [],
    HERO_ITEMS_LIMIT,
    MIN_HERO_POSTER_WIDTH,
    {
      signal,
      onFirstHdFound: (firstItem) => {
        // Overlap full-res prefetch of slide #1 with the rest of the probes & topAnime
        const url = getBestPosterUrl(firstItem.poster);
        if (url && !skipFirstPosterWait) {
          firstPosterPromise = Image.prefetch([url], 'memory-disk').catch(() => false);
        }
      },
    },
  );
  if (signal?.aborted) {
    throw new Error('Aborted');
  }

  // Fallback if onFirstHdFound didn't trigger a prefetch
  if (!firstPosterPromise && !skipFirstPosterWait && selectedHero[0]) {
    const firstUrl = getBestPosterUrl(selectedHero[0].poster);
    if (firstUrl) {
      firstPosterPromise = Image.prefetch([firstUrl], 'memory-disk').catch(() => false);
    }
  }

  const [topAnime] = await Promise.all([
    topPromise,
    firstPosterPromise ?? Promise.resolve(),
  ]);
  if (signal?.aborted) {
    throw new Error('Aborted');
  }

  const upcomingEpisodes = selectUpcomingEpisodes(feedData.schedule);
  const recentVideos = deduplicateRecentVideos(feedData.new_videos);

  const snapshot: HomeSnapshot = {
    season: feedData.top_carousel?.season,
    heroItems: selectedHero,
    topAnime,
    upcomingEpisodes,
    recentVideos,
  };

  writeHomeSnapshot(snapshot);

  // Warm next Hero posters + visible shelf posters + Search category covers silently in background
  const bgUrls = [
    ...selectedHero.slice(1, 4).map((i) => getBestPosterUrl(i.poster)),
    ...topAnime.slice(0, 4).map((i) => getBestPosterUrl(i.poster)),
    ...upcomingEpisodes.slice(0, 3).map((i) => getBestPosterUrl(i.poster)),
    ...recentVideos.slice(0, 3).map((i) => getBestPosterUrl(i.poster)),
    ...SEARCH_CATEGORIES.map((c) => c.posterUrl ?? ''),
  ].filter(Boolean);
  if (bgUrls.length > 0) {
    void Image.prefetch(bgUrls, 'memory-disk').catch(() => false);
  }

  return snapshot;
}

/**
 * Kicks off Home API + HD poster pipeline immediately at JS bundle startup,
 * before React Navigation / HomeScreen even finish mounting.
 */
export function warmHomeBootstrap(hasCachedSnapshot: boolean): void {
  if (!inFlightBootstrap) {
    inFlightBootstrap = fetchAndPrepareHome(undefined, hasCachedSnapshot).finally(() => {
      inFlightBootstrap = null;
    });
  }
}

/**
 * Returns the in-flight bootstrap promise if one is running, or starts a fresh fetch.
 */
export function loadHomeData(options?: {
  signal?: AbortSignal;
  hasCachedSnapshot?: boolean;
  force?: boolean;
}): Promise<HomeSnapshot> {
  if (!options?.force && inFlightBootstrap) {
    return inFlightBootstrap;
  }
  const promise = fetchAndPrepareHome(options?.signal, Boolean(options?.hasCachedSnapshot)).finally(
    () => {
      if (inFlightBootstrap === promise) {
        inFlightBootstrap = null;
      }
    },
  );
  inFlightBootstrap = promise;
  return promise;
}
