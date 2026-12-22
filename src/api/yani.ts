import { fetchYaniJsonNative } from '../../modules/local-hls-server';

const API_BASE = 'https://api.yani.tv';

async function fetchYaniEnvelope<T>(
  path: string,
  signal?: AbortSignal,
): Promise<YaniApiEnvelope<T>> {
  if (signal?.aborted) {
    throw new Error('Aborted');
  }
  // Prefer shared native Swift HTTP/2+HTTP/3 URLSession when available
  const nativeJson = await fetchYaniJsonNative<YaniApiEnvelope<T>>(path).catch(() => null);
  if (signal?.aborted) {
    throw new Error('Aborted');
  }
  if (nativeJson) {
    return nativeJson;
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Lang: 'ru',
    },
    signal,
  });
  if (!res.ok) {
    throw new Error(`YummyAnime API error: HTTP ${res.status}`);
  }
  return (await res.json()) as YaniApiEnvelope<T>;
}

export interface YaniPoster {
  small: string;
  medium: string;
  big: string;
  huge: string;
  fullsize: string;
  mega: string;
}

export interface YaniRating {
  average: number;
  counters: number;
}

export interface YaniFeedCarouselItem {
  anime_id: number;
  anime_url: string;
  title: string;
  description: string;
  poster: YaniPoster;
  rating: YaniRating;
}

export interface YaniFeedNewVideo {
  video_id: number;
  anime_id: number;
  anime_url: string;
  title: string;
  description: string;
  ep_title: string;
  dub_title: string;
  player_title: string;
  date: number;
  poster: YaniPoster;
}

export interface YaniFeedShortItem {
  anime_id: number;
  anime_url: string;
  title: string;
  description: string;
  poster: YaniPoster;
}

export interface YaniScheduleEpisodes {
  aired: number;
  count: number;
  next_date: number;
  prev_date: number;
}

export interface YaniScheduleItem {
  anime_id: number;
  anime_url: string;
  title: string;
  description: string;
  poster: YaniPoster;
  episodes: YaniScheduleEpisodes;
}

export interface YaniGenreRef {
  id: number;
  title: string;
  alias: string;
  url: string;
}

export interface YaniAnimeType {
  value: number;
  name: string;
  shortname: string;
  alias: string;
}

export interface YaniMinAge {
  value: number;
  title: string;
  title_long?: string;
}

export interface YaniAnimeCard {
  anime_id: number;
  anime_url: string;
  title: string;
  description: string;
  poster: YaniPoster;
  rating: YaniRating;
  genres: YaniGenreRef[];
  year: number;
  views: number;
  type: YaniAnimeType;
  min_age?: YaniMinAge;
}

export interface YaniFeedResponse {
  top_carousel: {
    season: number;
    year: number;
    items: YaniFeedCarouselItem[];
  };
  new_videos: YaniFeedNewVideo[];
  new: YaniFeedShortItem[];
  announcements: YaniFeedShortItem[];
  schedule: YaniScheduleItem[];
}

interface YaniApiEnvelope<T> {
  response: T;
  error?: string;
}

/**
 * Normalizes YummyAnime URLs:
 * - trims surrounding whitespace (including Unicode thin spaces like \u2009)
 * - converts protocol-relative `//...` URLs to `https://...`
 */
export function normalizeYaniUrl(url?: string | null): string {
  if (!url) return '';
  const cleaned = url.trim();
  if (cleaned.startsWith('//')) {
    return `https:${cleaned}`;
  }
  return cleaned;
}

/**
 * Picks the highest-resolution poster URL available (`mega` / `fullsize`, up to ~1131x1696px).
 */
export function getBestPosterUrl(poster?: Partial<YaniPoster> | null): string {
  if (!poster) return '';
  return normalizeYaniUrl(
    poster.mega || poster.fullsize || poster.huge || poster.big || poster.medium || poster.small,
  );
}

const SEASON_GENITIVE: Record<number, string> = {
  1: 'зимнего',
  2: 'весеннего',
  3: 'летнего',
  4: 'осеннего',
};

export function getSeasonCarouselTitle(season?: number): string {
  const seasonWord = season ? SEASON_GENITIVE[season] : undefined;
  return seasonWord ? `Аниме ${seasonWord} сезона` : 'Аниме сезона';
}

export async function fetchFeed(signal?: AbortSignal): Promise<YaniFeedResponse> {
  const json = await fetchYaniEnvelope<YaniFeedResponse>('/feed', signal);
  if (!json?.response) {
    throw new Error(json?.error || 'Пустой ответ от api.yani.tv/feed');
  }
  return json.response;
}

export async function fetchTopAnime(
  limit = 10,
  signal?: AbortSignal,
): Promise<YaniAnimeCard[]> {
  const json = await fetchYaniEnvelope<YaniAnimeCard[]>(`/anime?sort=top&limit=${limit}`, signal);
  return json?.response ?? [];
}

export async function searchAnime(
  query: string,
  limit = 24,
  signal?: AbortSignal,
): Promise<YaniAnimeCard[]> {
  const q = query.trim();
  if (!q) return [];

  const json = await fetchYaniEnvelope<YaniAnimeCard[]>(
    `/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    signal,
  );
  return json?.response ?? [];
}

export async function fetchAnimeByQuery(
  queryParams: string,
  limit = 24,
  signal?: AbortSignal,
): Promise<YaniAnimeCard[]> {
  const json = await fetchYaniEnvelope<YaniAnimeCard[]>(
    `/anime?${queryParams}&limit=${limit}`,
    signal,
  );
  return json?.response ?? [];
}

let cachedTop100: YaniAnimeCard[] | null = null;
let inFlightTop100: Promise<YaniAnimeCard[]> | null = null;

export function getCachedTop100(): YaniAnimeCard[] | null {
  return cachedTop100;
}

/**
 * Fetches Top-100 ranked anime with shared in-memory deduplication & caching
 * (reused across Top-100 screen and Search instant index).
 */
export async function fetchTop100Anime(force = false): Promise<YaniAnimeCard[]> {
  if (!force && cachedTop100 && cachedTop100.length > 0) {
    return cachedTop100;
  }
  if (!force && inFlightTop100) {
    return inFlightTop100;
  }

  inFlightTop100 = fetchTopAnime(100)
    .then((items) => {
      if (items.length > 0) {
        cachedTop100 = items;
      }
      return items;
    })
    .finally(() => {
      inFlightTop100 = null;
    });

  return inFlightTop100;
}

let cachedSchedule: YaniScheduleItem[] | null = null;
let inFlightSchedule: Promise<YaniScheduleItem[]> | null = null;

export function getCachedSchedule(): YaniScheduleItem[] | null {
  return cachedSchedule;
}

/**
 * Fetches full ongoing release schedule (`GET /anime/schedule`, ~300 items) with in-memory cache.
 */
export async function fetchSchedule(force = false): Promise<YaniScheduleItem[]> {
  if (!force && cachedSchedule && cachedSchedule.length > 0) {
    return cachedSchedule;
  }
  if (!force && inFlightSchedule) {
    return inFlightSchedule;
  }

  inFlightSchedule = fetchYaniEnvelope<YaniScheduleItem[]>('/anime/schedule')
    .then((json) => {
      const items = json?.response ?? [];
      if (items.length > 0) {
        cachedSchedule = items;
      }
      return items;
    })
    .finally(() => {
      inFlightSchedule = null;
    });

  return inFlightSchedule;
}

export interface YaniVideoSkipRange {
  time: number;
  length: number;
}

export interface YaniAnimeVideo {
  video_id: number;
  iframe_url: string;
  number: string;
  index: number;
  date: number;
  views: number;
  duration: number;
  data: {
    player_id: number;
    player: string;
    dubbing: string;
  };
  skips?: {
    opening?: YaniVideoSkipRange | null;
    ending?: YaniVideoSkipRange | null;
  };
}

export interface YaniAnimeTrailer {
  trailer_id: number;
  anime_id: number;
  dubbing?: string;
  number?: string;
  iframe_url: string;
  player?: string;
}

export interface YaniViewingOrderItem {
  anime_id: number;
  anime_url: string;
  title: string;
  poster: YaniPoster;
  year: number;
  rating?: number;
  type?: YaniAnimeType;
  anime_status?: {
    value: number;
    title: string;
    alias: string;
  };
  data?: {
    text?: string;
    index?: number;
  };
}

export interface YaniStudioRef {
  id: number;
  title: string;
  url?: string;
  uri?: string;
}

export interface YaniCreatorRef {
  id: number;
  title: string;
  url?: string;
}

export interface YaniDetailRating {
  average: number;
  counters: number;
  kp_rating?: number;
  shikimori_rating?: number;
  myanimelist_rating?: number;
  worldart_rating?: number;
  anidub_rating?: number;
}

export interface YaniAnimeDetail {
  anime_id: number;
  anime_url: string;
  title: string;
  other_titles?: string[];
  description: string;
  poster: YaniPoster;
  year: number;
  season: number;
  duration: number;
  views: number;
  min_age?: YaniMinAge;
  anime_status?: {
    value: number;
    title: string;
    alias: string;
  };
  type?: YaniAnimeType;
  rating: YaniDetailRating;
  genres?: YaniGenreRef[];
  studios?: YaniStudioRef[];
  creators?: YaniCreatorRef[];
  original?: string;
  episodes?: YaniScheduleEpisodes;
  viewing_order?: YaniViewingOrderItem[];
  trailers_count?: number;
  videos?: YaniAnimeVideo[];
}

/**
 * Normalizes YummyAnime video/trailer iframe URLs (trims thin Unicode spaces like `\u2009`
 * found in VK direct URLs and prepends `https:` for protocol-relative `//` URLs).
 */
export function normalizeIframeUrl(url?: string | null): string {
  if (!url) return '';
  const cleaned = url.trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('//')) return `https:${cleaned}`;
  return cleaned;
}

export function getSeasonLabel(season?: number): string {
  switch (season) {
    case 1:
      return 'Зима';
    case 2:
      return 'Весна';
    case 3:
      return 'Лето';
    case 4:
      return 'Осень';
    default:
      return '';
  }
}

const animeDetailCache = new Map<number, YaniAnimeDetail>();
const animeDetailInflight = new Map<number, Promise<YaniAnimeDetail>>();

export function getCachedAnimeDetail(animeId: number): YaniAnimeDetail | undefined {
  return animeDetailCache.get(animeId);
}

const animeRecsInflight = new Map<number, Promise<YaniAnimeCard[]>>();
const animeTrailersInflight = new Map<number, Promise<YaniAnimeTrailer[]>>();

export async function fetchAnimeDetail(
  animeId: number,
  options?: { force?: boolean; signal?: AbortSignal },
): Promise<YaniAnimeDetail> {
  if (!options?.force) {
    const cached = animeDetailCache.get(animeId);
    if (cached) return cached;
    const inflight = animeDetailInflight.get(animeId);
    if (inflight) return inflight;
  }

  // Never tie a globally shared in-flight request to a single screen's AbortSignal;
  // otherwise unmounting one screen aborts the shared promise for another screen.
  const req = fetchYaniEnvelope<YaniAnimeDetail>(`/anime/${animeId}?need_videos=true`)
    .then((json) => {
      if (!json?.response) {
        throw new Error('Тайтл не найден');
      }
      animeDetailCache.set(animeId, json.response);
      return json.response;
    })
    .finally(() => {
      if (animeDetailInflight.get(animeId) === req) {
        animeDetailInflight.delete(animeId);
      }
    });

  animeDetailInflight.set(animeId, req);
  return req;
}

export async function fetchAnimeRecommendations(
  animeId: number,
  limit = 16,
  _signal?: AbortSignal,
): Promise<YaniAnimeCard[]> {
  const inflight = animeRecsInflight.get(animeId);
  if (inflight) return inflight;

  const req = fetchYaniEnvelope<YaniAnimeCard[]>(
    `/anime/${animeId}/recommendations?limit=${limit}`,
  )
    .then((json) => (Array.isArray(json?.response) ? json.response : []))
    .catch(() => [] as YaniAnimeCard[])
    .finally(() => {
      if (animeRecsInflight.get(animeId) === req) {
        animeRecsInflight.delete(animeId);
      }
    });

  animeRecsInflight.set(animeId, req);
  return req;
}

export async function fetchAnimeTrailers(
  animeId: number,
  _signal?: AbortSignal,
): Promise<YaniAnimeTrailer[]> {
  const inflight = animeTrailersInflight.get(animeId);
  if (inflight) return inflight;

  const req = fetchYaniEnvelope<YaniAnimeTrailer[]>(`/anime/${animeId}/trailers`)
    .then((json) => (Array.isArray(json?.response) ? json.response : []))
    .catch(() => [] as YaniAnimeTrailer[])
    .finally(() => {
      if (animeTrailersInflight.get(animeId) === req) {
        animeTrailersInflight.delete(animeId);
      }
    });

  animeTrailersInflight.set(animeId, req);
  return req;
}

/**
 * Predictive zero-cache warmup triggered on finger touch (`onPressIn`) or right before
 * `router.push` so the entire ~350–450ms tap + iOS slide animation overlaps with the network RTT.
 */
export function prefetchAnimePage(animeId: number): void {
  if (!animeId || Number.isNaN(animeId)) return;
  void fetchAnimeDetail(animeId).catch(() => {});
  void fetchAnimeRecommendations(animeId, 16).catch(() => {});
  void fetchAnimeTrailers(animeId).catch(() => {});
}
