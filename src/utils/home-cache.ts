import { Platform, Settings } from 'react-native';

import type {
  YaniAnimeCard,
  YaniFeedCarouselItem,
  YaniFeedNewVideo,
  YaniScheduleItem,
} from '@/api/yani';

const HOME_SNAPSHOT_KEY = 'anipocket_home_snapshot_v2';
const POSTER_WIDTHS_KEY = 'anipocket_poster_widths_v1';
const MAX_CACHED_POSTER_WIDTHS = 80;

export interface HomeSnapshot {
  season?: number;
  heroItems: YaniFeedCarouselItem[];
  topAnime: YaniAnimeCard[];
  upcomingEpisodes: YaniScheduleItem[];
  recentVideos: YaniFeedNewVideo[];
}

function stripHeroItem(item: YaniFeedCarouselItem): YaniFeedCarouselItem {
  return {
    anime_id: item.anime_id,
    anime_url: item.anime_url,
    title: item.title,
    description: '',
    poster: item.poster,
    rating: item.rating,
  };
}

function stripTopItem(item: YaniAnimeCard): YaniAnimeCard {
  return {
    anime_id: item.anime_id,
    anime_url: item.anime_url,
    title: item.title,
    description: '',
    poster: item.poster,
    rating: item.rating,
    genres: item.genres?.slice(0, 2) ?? [],
    year: item.year,
    views: item.views,
    type: item.type,
  };
}

function stripScheduleItem(item: YaniScheduleItem): YaniScheduleItem {
  return {
    anime_id: item.anime_id,
    anime_url: item.anime_url,
    title: item.title,
    description: '',
    poster: item.poster,
    episodes: item.episodes,
  };
}

function stripRecentVideo(item: YaniFeedNewVideo): YaniFeedNewVideo {
  return {
    video_id: item.video_id,
    anime_id: item.anime_id,
    anime_url: item.anime_url,
    title: item.title,
    description: '',
    ep_title: item.ep_title,
    dub_title: item.dub_title,
    player_title: item.player_title,
    date: item.date,
    poster: item.poster,
  };
}

export function getSnapshotSignature(snapshot: HomeSnapshot): string {
  const heroSig = (snapshot.heroItems ?? [])
    .map((i) => `${i.anime_id}:${i.rating?.average ?? 0}:${i.poster?.mega ?? i.poster?.fullsize ?? ''}`)
    .join('|');
  const topSig = (snapshot.topAnime ?? [])
    .map((i) => `${i.anime_id}:${i.rating?.average ?? 0}`)
    .join('|');
  const upSig = (snapshot.upcomingEpisodes ?? [])
    .map((i) => `${i.anime_id}:${i.episodes?.next_date ?? 0}:${i.episodes?.aired ?? 0}`)
    .join('|');
  const recSig = (snapshot.recentVideos ?? [])
    .map((i) => `${i.video_id}:${i.ep_title}`)
    .join('|');
  return `${snapshot.season ?? 0}#${heroSig}#${topSig}#${upSig}#${recSig}`;
}

export function readHomeSnapshot(): HomeSnapshot | null {
  if (Platform.OS !== 'ios') return null;
  try {
    const raw = Settings.get(HOME_SNAPSHOT_KEY);
    if (typeof raw !== 'string' || !raw) return null;
    const parsed = JSON.parse(raw) as HomeSnapshot;
    if (!Array.isArray(parsed?.heroItems) || parsed.heroItems.length === 0) {
      return null;
    }
    return {
      season: parsed.season,
      heroItems: parsed.heroItems,
      topAnime: Array.isArray(parsed.topAnime) ? parsed.topAnime : [],
      upcomingEpisodes: Array.isArray(parsed.upcomingEpisodes) ? parsed.upcomingEpisodes : [],
      recentVideos: Array.isArray(parsed.recentVideos) ? parsed.recentVideos : [],
    };
  } catch {
    return null;
  }
}

export function writeHomeSnapshot(snapshot: HomeSnapshot): void {
  if (Platform.OS !== 'ios' || snapshot.heroItems.length === 0) return;
  try {
    const compact: HomeSnapshot = {
      season: snapshot.season,
      heroItems: (snapshot.heroItems ?? []).map(stripHeroItem),
      topAnime: (snapshot.topAnime ?? []).map(stripTopItem),
      upcomingEpisodes: (snapshot.upcomingEpisodes ?? []).map(stripScheduleItem),
      recentVideos: (snapshot.recentVideos ?? []).map(stripRecentVideo),
    };
    Settings.set({ [HOME_SNAPSHOT_KEY]: JSON.stringify(compact) });
  } catch {
    // Ignore persistence quota/serialization issues
  }
}

export function readPosterWidths(): Record<string, number> {
  if (Platform.OS !== 'ios') return {};
  try {
    const raw = Settings.get(POSTER_WIDTHS_KEY);
    if (typeof raw !== 'string' || !raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writePosterWidths(widths: Record<string, number>): void {
  if (Platform.OS !== 'ios') return;
  try {
    const entries = Object.entries(widths);
    const trimmed =
      entries.length > MAX_CACHED_POSTER_WIDTHS
        ? Object.fromEntries(entries.slice(-MAX_CACHED_POSTER_WIDTHS))
        : widths;
    Settings.set({ [POSTER_WIDTHS_KEY]: JSON.stringify(trimmed) });
  } catch {
    // Ignore persistence errors
  }
}
