import { useEffect, useState } from 'react';
import { Platform, Settings } from 'react-native';

import type { PreferredQuality } from '@/components/apple-tv-video-player';
import { formatDubLabel } from '@/utils/format-date';

const STORAGE_KEY = 'anipocket_playback_prefs_v1';
const MAX_PER_ANIME = 300;
const prefListeners = new Set<() => void>();

function notifyPrefListeners(): void {
  for (const listener of prefListeners) {
    listener();
  }
}

export interface AnimePlaybackChoice {
  dubbing?: string;
  updatedAt: number;
}

export interface PlaybackPreferences {
  globalDubbing?: string;
  globalQuality: PreferredQuality;
  perAnime: Record<string, AnimePlaybackChoice>;
}

const VALID_QUALITIES = new Set<number>([0, 360, 480, 720, 1080, 1440, 2160]);

function normalizeQuality(val: unknown): PreferredQuality {
  return typeof val === 'number' && VALID_QUALITIES.has(val) ? (val as PreferredQuality) : 0;
}

/**
 * Canonical dubbing key that cleanly merges cross-player naming variants
 * (e.g. "Озвучка AniLibria.TV" and "AniLibria" -> "voice:anilibria")
 * while keeping voice dubs and subtitles strictly separate.
 */
export function normalizeDubKey(raw?: string | null): string {
  if (!raw) return '';
  const isSub = /субтитр|\bsub(?:s|titles)?\b/i.test(raw);
  let cleaned = (formatDubLabel(raw) || raw)
    .toLowerCase()
    .replace(/^(?:озвучка|дубляж|субтитры)\s+/i, '')
    .replace(/\((?:russian|рус(?:ский)?|субтитры|sub(?:s)?|озвучка|дубляж|mvo|dvo|avo)\)/gi, ' ')
    .replace(/\.(?:tv|org|net|ru|com|me|top)\b/gi, '')
    .replace(/[^a-zа-яё0-9]+/gi, ' ')
    .trim();
  if (!cleaned) {
    cleaned = raw.trim().toLowerCase();
  }
  return `${isSub ? 'sub' : 'voice'}:${cleaned}`;
}

function readFromStorage(): PlaybackPreferences {
  const empty: PlaybackPreferences = { globalQuality: 0, perAnime: {} };
  if (Platform.OS !== 'ios') return empty;
  try {
    const raw = Settings.get(STORAGE_KEY);
    if (typeof raw !== 'string' || !raw) return empty;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;

    const perAnime: Record<string, AnimePlaybackChoice> = {};
    if (parsed.perAnime && typeof parsed.perAnime === 'object') {
      for (const [k, v] of Object.entries(parsed.perAnime as Record<string, unknown>)) {
        if (!v || typeof v !== 'object') continue;
        const item = v as Partial<AnimePlaybackChoice>;
        perAnime[k] = {
          dubbing: typeof item.dubbing === 'string' && item.dubbing ? item.dubbing : undefined,
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
        };
      }
    }

    return {
      globalDubbing:
        typeof parsed.globalDubbing === 'string' && parsed.globalDubbing
          ? parsed.globalDubbing
          : undefined,
      globalQuality: normalizeQuality(parsed.globalQuality),
      perAnime,
    };
  } catch {
    return empty;
  }
}

let cachedPrefs: PlaybackPreferences = readFromStorage();

function persistPrefs(next: PlaybackPreferences): void {
  // Trim oldest per-anime entries if above cap
  const entries = Object.entries(next.perAnime);
  if (entries.length > MAX_PER_ANIME) {
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    next = {
      ...next,
      perAnime: Object.fromEntries(entries.slice(0, MAX_PER_ANIME)),
    };
  }
  cachedPrefs = next;
  notifyPrefListeners();
  if (Platform.OS !== 'ios') return;
  try {
    Settings.set({ [STORAGE_KEY]: JSON.stringify(next) });
  } catch {
    // Ignore NSUserDefaults write errors
  }
}

export function subscribePlaybackPreferences(listener: () => void): () => void {
  prefListeners.add(listener);
  return () => {
    prefListeners.delete(listener);
  };
}

export function usePreferredQuality(): [PreferredQuality, (q: PreferredQuality) => void] {
  const [quality, setQuality] = useState<PreferredQuality>(() => cachedPrefs.globalQuality);

  useEffect(() => {
    setQuality(cachedPrefs.globalQuality);
    return subscribePlaybackPreferences(() => {
      setQuality(cachedPrefs.globalQuality);
    });
  }, []);

  return [quality, savePreferredQuality];
}

export function getPlaybackPreferences(): PlaybackPreferences {
  return cachedPrefs;
}

export function getAnimePlaybackChoice(animeId: number): AnimePlaybackChoice | undefined {
  if (!animeId) return undefined;
  return cachedPrefs.perAnime[String(animeId)];
}

export function savePreferredDubbing(animeId: number, dubbing: string): void {
  const clean = dubbing.trim();
  if (!clean) return;
  const now = Date.now();
  const key = String(animeId);
  const prevEntry = animeId ? cachedPrefs.perAnime[key] : undefined;
  persistPrefs({
    ...cachedPrefs,
    globalDubbing: clean,
    perAnime: animeId
      ? {
          ...cachedPrefs.perAnime,
          [key]: { ...prevEntry, dubbing: clean, updatedAt: now },
        }
      : cachedPrefs.perAnime,
  });
}

export function savePreferredQuality(quality: PreferredQuality): void {
  persistPrefs({
    ...cachedPrefs,
    globalQuality: normalizeQuality(quality),
  });
}
