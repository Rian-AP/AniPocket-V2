import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Settings } from 'react-native';

import { getBestPosterUrl, normalizeYaniUrl, type YaniPoster } from '@/api/yani';
import {
  type AuthSession,
  readAuthSession,
  subscribeAuthSession,
} from '@/utils/auth-storage';

const API_BASE = 'https://api.yani.tv';
const LEGACY_WATCHED_KEY = 'anipocket_watched_episodes_v1';
const GUEST_HISTORY_KEY = 'anipocket_watch_history_guest_v1';
const MAX_STORED_ENTRIES = 600;
/** Minimum playback seconds before a newly opened episode is persisted to history (prevents misclick pollution). */
export const MIN_WATCH_RECORD_SEC = 15;

export interface WatchHistoryEntry {
  key: string; // `${animeId}:${episodeNumber}`
  animeId: number;
  animeUrl: string;
  animeTitle: string;
  posterUri: string;
  previewUri?: string;
  videoId: number;
  /** All known YummyAnime video_ids for this episode (across players/dubs) for clean deletion */
  videoIds?: number[];
  episodeNumber: string;
  dubbing?: string;
  player?: string;
  currentTime: number;
  duration: number;
  watched: boolean;
  updatedAt: number; // unix seconds
  /** True when only manually marked watched or explicitly dismissed from Continue Watching */
  dismissedFromContinue?: boolean;
}

export interface RecordWatchProgressInput {
  animeId: number;
  animeUrl?: string;
  animeTitle: string;
  posterUri: string;
  previewUri?: string;
  videoId: number;
  episodeNumber: string;
  dubbing?: string;
  player?: string;
  currentTime: number;
  duration: number;
  forceWatched?: boolean;
  syncRemote?: boolean;
}

export interface ManualWatchedInput {
  animeId: number;
  animeUrl?: string;
  animeTitle?: string;
  posterUri?: string;
  previewUri?: string;
  videoId?: number;
  episodeNumber: string;
  dubbing?: string;
  player?: string;
  duration?: number;
}

interface WatchHistoryState {
  entries: Record<string, WatchHistoryEntry>;
  syncing: boolean;
  accountId: number | null;
}

type Listener = (state: WatchHistoryState) => void;
const listeners = new Set<Listener>();

export function makeEpisodeKey(animeId: number, episodeNumber: string): string {
  return `${animeId}:${episodeNumber.trim()}`;
}

export function isProgressWatched(currentTime: number, duration: number): boolean {
  if (duration <= 0) return false;
  const ratio = currentTime / duration;
  const remaining = duration - currentTime;
  return ratio >= 0.88 || (duration >= 180 && remaining <= 45);
}

export function hasMeaningfulWatchProgress(entry?: WatchHistoryEntry | null): boolean {
  if (!entry) return false;
  return entry.watched || entry.currentTime >= MIN_WATCH_RECORD_SEC;
}

export function getResumeTimeSeconds(entry?: WatchHistoryEntry | null): number {
  if (!entry || entry.watched) return 0;
  if (entry.currentTime < MIN_WATCH_RECORD_SEC) return 0;
  if (entry.duration > 0 && entry.currentTime >= entry.duration * 0.92) return 0;
  return Math.floor(entry.currentTime);
}

export function getProgressRatio(entry?: WatchHistoryEntry | null): number {
  if (!entry) return 0;
  if (entry.watched) return 1;
  if (entry.duration <= 0 || entry.currentTime <= 0) return 0;
  return Math.max(0, Math.min(1, entry.currentTime / entry.duration));
}

function storageKeyForAccount(accountId: number | null): string {
  return accountId ? `anipocket_watch_history_u_${accountId}_v1` : GUEST_HISTORY_KEY;
}

function deletedStorageKeyForAccount(accountId: number | null): string {
  return accountId
    ? `anipocket_watch_deleted_u_${accountId}_v1`
    : 'anipocket_watch_deleted_guest_v1';
}

interface DeletionState {
  deletedAt: Record<string, number>;
  clearedBefore: number;
  pendingVideoIds: number[];
}

function readDeletionState(accountId: number | null): DeletionState {
  const empty: DeletionState = { deletedAt: {}, clearedBefore: 0, pendingVideoIds: [] };
  if (Platform.OS !== 'ios') return empty;
  try {
    const raw = Settings.get(deletedStorageKeyForAccount(accountId));
    if (typeof raw !== 'string' || !raw) return empty;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    const deletedAt: Record<string, number> = {};
    if (parsed.deletedAt && typeof parsed.deletedAt === 'object') {
      for (const [k, v] of Object.entries(parsed.deletedAt as Record<string, unknown>)) {
        if (typeof v === 'number' && v > 0) deletedAt[k] = v;
      }
    }
    const clearedBefore = typeof parsed.clearedBefore === 'number' ? parsed.clearedBefore : 0;
    const pendingVideoIds: number[] = Array.isArray(parsed.pendingVideoIds)
      ? Array.from(
          new Set<number>(
            (parsed.pendingVideoIds as unknown[]).filter(
              (id): id is number => typeof id === 'number' && id > 0,
            ),
          ),
        )
      : [];
    return { deletedAt, clearedBefore, pendingVideoIds };
  } catch {
    return empty;
  }
}

function writeDeletionState(accountId: number | null, del: DeletionState): void {
  if (Platform.OS !== 'ios') return;
  try {
    // Cap tombstone map to latest 600 keys so NSUserDefaults stays tiny
    const entries = Object.entries(del.deletedAt);
    const trimmedDeletedAt =
      entries.length > MAX_STORED_ENTRIES
        ? Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_STORED_ENTRIES))
        : del.deletedAt;
    Settings.set({
      [deletedStorageKeyForAccount(accountId)]: JSON.stringify({
        deletedAt: trimmedDeletedAt,
        clearedBefore: del.clearedBefore,
        pendingVideoIds: del.pendingVideoIds.slice(0, 300),
      }),
    });
  } catch {
    // Ignore NSUserDefaults write errors
  }
}

function collectEntryVideoIds(entry?: WatchHistoryEntry | null, extraId?: number): number[] {
  const set = new Set<number>();
  if (entry?.videoId && entry.videoId > 0) set.add(entry.videoId);
  for (const id of entry?.videoIds ?? []) {
    if (typeof id === 'number' && id > 0) set.add(id);
  }
  if (extraId && extraId > 0) set.add(extraId);
  return Array.from(set);
}

function parseEpisodeNumber(rawTitle?: string | null, screenshotEpisode?: string | null): string {
  const fromShot = screenshotEpisode?.trim();
  if (fromShot) return fromShot;
  const clean = (rawTitle ?? '').trim();
  if (!clean) return '1';
  const match = /(\d+(?:\.\d+)?)/.exec(clean);
  return match ? match[1] : clean;
}

function readStoredEntries(accountId: number | null): Record<string, WatchHistoryEntry> {
  if (Platform.OS !== 'ios') return {};
  const result: Record<string, WatchHistoryEntry> = {};

  try {
    const raw = Settings.get(storageKeyForAccount(accountId));
    if (typeof raw === 'string' && raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (
            item &&
            typeof item.animeId === 'number' &&
            typeof item.episodeNumber === 'string' &&
            item.episodeNumber.trim()
          ) {
            const ep = item.episodeNumber.trim();
            const key = makeEpisodeKey(item.animeId, ep);
            result[key] = {
              key,
              animeId: item.animeId,
              animeUrl: typeof item.animeUrl === 'string' ? item.animeUrl : '',
              animeTitle: typeof item.animeTitle === 'string' ? item.animeTitle : '',
              posterUri: typeof item.posterUri === 'string' ? item.posterUri : '',
              previewUri: typeof item.previewUri === 'string' ? item.previewUri : undefined,
              videoId: typeof item.videoId === 'number' ? item.videoId : 0,
              videoIds: Array.isArray(item.videoIds)
                ? item.videoIds.filter((id: unknown): id is number => typeof id === 'number' && id > 0)
                : typeof item.videoId === 'number' && item.videoId > 0
                  ? [item.videoId]
                  : undefined,
              episodeNumber: ep,
              dubbing: typeof item.dubbing === 'string' ? item.dubbing : undefined,
              player: typeof item.player === 'string' ? item.player : undefined,
              currentTime: typeof item.currentTime === 'number' ? item.currentTime : 0,
              duration: typeof item.duration === 'number' ? item.duration : 0,
              watched: Boolean(item.watched),
              updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
              dismissedFromContinue: Boolean(item.dismissedFromContinue),
            };
          }
        }
      }
    }
  } catch {
    // Ignore corrupted storage
  }

  // One-time seamless import from legacy `anipocket_watched_episodes_v1`
  try {
    const legacyRaw = Settings.get(LEGACY_WATCHED_KEY);
    if (typeof legacyRaw === 'string' && legacyRaw) {
      const parsed = JSON.parse(legacyRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [aidStr, eps] of Object.entries(parsed)) {
          const aid = Number(aidStr);
          if (!aid || !Array.isArray(eps)) continue;
          for (const epVal of eps) {
            if (typeof epVal !== 'string' || !epVal.trim()) continue;
            const ep = epVal.trim();
            const key = makeEpisodeKey(aid, ep);
            if (!result[key]) {
              result[key] = {
                key,
                animeId: aid,
                animeUrl: '',
                animeTitle: '',
                posterUri: '',
                videoId: 0,
                episodeNumber: ep,
                currentTime: 0,
                duration: 0,
                watched: true,
                updatedAt: 0,
                dismissedFromContinue: true,
              };
            }
          }
        }
      }
      // Clear legacy key after one-time import so unmarked episodes never resurrect
      Settings.set({ [LEGACY_WATCHED_KEY]: '' });
    }
  } catch {
    // Ignore legacy read errors
  }

  return result;
}

function writeStoredEntries(accountId: number | null, entries: Record<string, WatchHistoryEntry>): void {
  if (Platform.OS !== 'ios') return;
  try {
    const list = Object.values(entries)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_STORED_ENTRIES);
    Settings.set({ [storageKeyForAccount(accountId)]: JSON.stringify(list) });
  } catch {
    // Ignore NSUserDefaults write errors
  }
}

const initialSession = readAuthSession();
let state: WatchHistoryState = {
  entries: readStoredEntries(initialSession?.user.id ?? null),
  syncing: false,
  accountId: initialSession?.user.id ?? null,
};
let deletionState: DeletionState = readDeletionState(initialSession?.user.id ?? null);

let inflightSync: Promise<void> | null = null;
const lastRemotePushAt = new Map<number, number>();

function persistDeletionState(next: DeletionState) {
  deletionState = next;
  writeDeletionState(state.accountId, next);
}

function clearDeletionTombstone(key: string) {
  if (!deletionState.deletedAt[key]) return;
  const nextDeletedAt = { ...deletionState.deletedAt };
  delete nextDeletedAt[key];
  persistDeletionState({ ...deletionState, deletedAt: nextDeletedAt });
}

function setState(next: Partial<WatchHistoryState>) {
  state = { ...state, ...next };
  for (const listener of listeners) {
    listener(state);
  }
}

function commitEntries(entries: Record<string, WatchHistoryEntry>) {
  writeStoredEntries(state.accountId, entries);
  setState({ entries });
}

// ---------------------------------------------------------------------------
// Official YummyAnime VideoWatches REST API (`api.yani.tv`)
// ---------------------------------------------------------------------------
async function apiPutVideoWatch(
  token: string,
  videoId: number,
  payload: { time: number; duration: number; date: number },
): Promise<void> {
  if (videoId <= 0) return;
  const body: Record<string, number> = {
    time: Math.max(0, Math.floor(payload.time)),
    date: Math.max(1, Math.floor(payload.date)),
  };
  if (payload.duration > 0) {
    body.duration = Math.floor(payload.duration);
  }
  await fetch(`${API_BASE}/video/${videoId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  }).catch(() => {});
}

async function apiDeleteVideoWatch(token: string, videoId: number): Promise<boolean> {
  if (videoId <= 0) return true;
  try {
    const res = await fetch(`${API_BASE}/video/${videoId}`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        Lang: 'ru',
        Authorization: `Bearer ${token}`,
      },
    });
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

async function apiDeleteVideoWatches(token: string, videoIds: number[]): Promise<number[]> {
  const clean = Array.from(new Set(videoIds.filter((id) => id > 0)));
  if (clean.length === 0) return [];

  // Prefer single-ID DELETE (no body) for small lists — 100% reliable across URLSession & proxies
  if (clean.length <= 5) {
    const results = await Promise.all(
      clean.map(async (id) => ({ id, ok: await apiDeleteVideoWatch(token, id) })),
    );
    return results.filter((r) => !r.ok).map((r) => r.id);
  }

  try {
    const res = await fetch(`${API_BASE}/video`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Lang: 'ru',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ video_ids: clean }),
    });
    if (res.ok) return [];
  } catch {
    // Fall through to individual deletes
  }

  // Fallback: delete individually in chunks of 6 if batch DELETE with JSON body was rejected
  const failed: number[] = [];
  for (let i = 0; i < clean.length; i += 6) {
    const chunk = clean.slice(i, i + 6);
    const results = await Promise.all(
      chunk.map(async (id) => ({ id, ok: await apiDeleteVideoWatch(token, id) })),
    );
    for (const r of results) {
      if (!r.ok) failed.push(r.id);
    }
  }
  return failed;
}

async function flushPendingRemoteDeletes(token: string): Promise<void> {
  const pending = deletionState.pendingVideoIds;
  if (pending.length === 0) return;
  const failed = await apiDeleteVideoWatches(token, pending);
  const stillPending = new Set(failed);
  const remaining = deletionState.pendingVideoIds.filter((id) => stillPending.has(id));
  if (remaining.length !== deletionState.pendingVideoIds.length) {
    persistDeletionState({ ...deletionState, pendingVideoIds: remaining });
  }
}

function enqueueRemoteDeletes(videoIds: number[]): void {
  const clean = videoIds.filter((id) => id > 0);
  if (clean.length === 0) return;
  const merged = Array.from(new Set([...deletionState.pendingVideoIds, ...clean]));
  persistDeletionState({ ...deletionState, pendingVideoIds: merged });
  const session = readAuthSession();
  if (session?.token) {
    void flushPendingRemoteDeletes(session.token);
  }
}

async function apiPostBatchVideoWatches(
  token: string,
  entries: WatchHistoryEntry[],
): Promise<void> {
  const videos = entries
    .filter((e) => e.videoId > 0)
    .slice(0, 100)
    .map((e) => ({
      video_id: e.videoId,
      videoId: e.videoId,
      time: Math.max(0, Math.floor(e.watched && e.duration > 0 ? e.duration : e.currentTime)),
      date: e.updatedAt > 0 ? Math.floor(e.updatedAt) : Math.floor(Date.now() / 1000),
    }));
  if (videos.length === 0) return;
  await fetch(`${API_BASE}/video`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ videos }),
  }).catch(() => {});
}

interface RawYummyWatchItem {
  date?: number;
  created_at?: number;
  end_time?: number;
  time?: number;
  anime_url?: string;
  poster?: YaniPoster;
  video_id?: number;
  title?: string;
  anime_id?: number;
  ep_title?: string;
  number?: string;
  duration?: number;
  screenshot?: {
    episode?: string;
    sizes?: {
      small?: string;
      full?: string;
    };
  };
}

function parseRawWatchItem(raw: RawYummyWatchItem): WatchHistoryEntry | null {
  const animeId = typeof raw.anime_id === 'number' ? raw.anime_id : 0;
  const videoId = typeof raw.video_id === 'number' ? raw.video_id : 0;
  if (animeId <= 0) return null;

  const epNum = parseEpisodeNumber(raw.number || raw.ep_title, raw.screenshot?.episode);
  const currentTime = Math.max(
    0,
    typeof raw.end_time === 'number'
      ? raw.end_time
      : typeof raw.time === 'number'
        ? raw.time
        : 0,
  );
  const duration = Math.max(0, typeof raw.duration === 'number' ? raw.duration : 0);
  const updatedAt = Math.max(
    0,
    typeof raw.date === 'number' && raw.date > 0
      ? raw.date
      : typeof raw.created_at === 'number'
        ? raw.created_at
        : 0,
  );
  const screenshotRaw = raw.screenshot?.sizes?.full || raw.screenshot?.sizes?.small;
  const previewUri = screenshotRaw ? normalizeYaniUrl(screenshotRaw) : undefined;
  const posterUri = raw.poster ? getBestPosterUrl(raw.poster) : '';

  return {
    key: makeEpisodeKey(animeId, epNum),
    animeId,
    animeUrl: typeof raw.anime_url === 'string' ? raw.anime_url : '',
    animeTitle: typeof raw.title === 'string' ? raw.title : '',
    posterUri,
    previewUri,
    videoId,
    videoIds: videoId > 0 ? [videoId] : undefined,
    episodeNumber: epNum,
    currentTime,
    duration,
    watched: isProgressWatched(currentTime, duration),
    updatedAt,
    dismissedFromContinue: false,
  };
}

async function fetchYummyEndpointArray(
  path: string,
  token: string,
): Promise<RawYummyWatchItem[]> {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      headers: {
        Accept: 'application/json',
        Lang: 'ru',
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return [];
    const json = await res.json().catch(() => null);
    const payload = json?.response;
    if (Array.isArray(payload)) return payload as RawYummyWatchItem[];
    if (payload && typeof payload === 'object') {
      if (Array.isArray(payload.items)) return payload.items as RawYummyWatchItem[];
      if (Array.isArray(payload.watches)) return payload.watches as RawYummyWatchItem[];
    }
    return [];
  } catch {
    return [];
  }
}

export async function syncWatchHistoryFromYummy(force = false): Promise<void> {
  const session = readAuthSession();
  if (!session?.token) return;
  if (inflightSync && !force) return inflightSync;

  const task = (async () => {
    setState({ syncing: true });
    try {
      // Flush any locally deleted video_ids BEFORE fetching cloud history so they never bounce back
      await flushPendingRemoteDeletes(session.token);

      const [lastWatches, fullHistory] = await Promise.all([
        fetchYummyEndpointArray('/video/last-watches', session.token),
        fetchYummyEndpointArray('/video/watch-history?limit=100&offset=0', session.token),
      ]);

      const merged = { ...state.entries };
      const allRemote = [...fullHistory, ...lastWatches];
      const staleServerVideoIds: number[] = [];

      for (const raw of allRemote) {
        const parsed = parseRawWatchItem(raw);
        if (!parsed) continue;

        // Respect local deletion tombstones & full-clear timestamp; also purge stale copies on server
        const deletedAt = Math.max(
          deletionState.deletedAt[parsed.key] ?? 0,
          deletionState.clearedBefore,
        );
        if (deletedAt > 0 && parsed.updatedAt <= deletedAt + 5) {
          if (parsed.videoId > 0) staleServerVideoIds.push(parsed.videoId);
          continue;
        }

        const existing = merged[parsed.key];
        if (!existing) {
          merged[parsed.key] = parsed;
          continue;
        }
        const remoteIsNewer = parsed.updatedAt > existing.updatedAt;
        const combinedVideoIds = collectEntryVideoIds(existing, parsed.videoId);
        merged[parsed.key] = {
          ...existing,
          animeUrl: parsed.animeUrl || existing.animeUrl,
          animeTitle: parsed.animeTitle || existing.animeTitle,
          posterUri: parsed.posterUri || existing.posterUri,
          previewUri: existing.previewUri || parsed.previewUri,
          videoId: remoteIsNewer && parsed.videoId > 0 ? parsed.videoId : existing.videoId || parsed.videoId,
          videoIds: combinedVideoIds.length > 0 ? combinedVideoIds : undefined,
          currentTime: remoteIsNewer ? parsed.currentTime : existing.currentTime,
          duration: Math.max(existing.duration, parsed.duration),
          watched: remoteIsNewer ? parsed.watched : existing.watched || parsed.watched,
          updatedAt: Math.max(existing.updatedAt, parsed.updatedAt),
          dismissedFromContinue:
            remoteIsNewer && parsed.updatedAt > existing.updatedAt + 30
              ? false
              : existing.dismissedFromContinue,
        };
      }

      if (staleServerVideoIds.length > 0) {
        enqueueRemoteDeletes(staleServerVideoIds);
      }

      if (readAuthSession()?.user.id === session.user.id) {
        commitEntries(merged);
      }
    } finally {
      setState({ syncing: false });
      inflightSync = null;
    }
  })();

  inflightSync = task;
  return task;
}

// ---------------------------------------------------------------------------
// Public Mutations
// ---------------------------------------------------------------------------
export function getWatchEntry(animeId: number, episodeNumber: string): WatchHistoryEntry | undefined {
  return state.entries[makeEpisodeKey(animeId, episodeNumber)];
}

export function recordWatchProgress(input: RecordWatchProgressInput): void {
  const ep = input.episodeNumber.trim();
  if (!input.animeId || !ep) return;

  const key = makeEpisodeKey(input.animeId, ep);
  const existing = state.entries[key];
  const duration = Math.max(0, input.duration || existing?.duration || 0);
  const currentTime = Math.max(0, input.currentTime);
  const watched = Boolean(input.forceWatched) || isProgressWatched(currentTime, duration);

  // Never pollute Continue Watching / History on accidental misclicks (<15s on a brand-new episode)
  if (!watched && !existing && currentTime < MIN_WATCH_RECORD_SEC) {
    return;
  }

  let latestForAnime = 0;
  for (const e of Object.values(state.entries)) {
    if (e.animeId === input.animeId && e.updatedAt > latestForAnime) {
      latestForAnime = e.updatedAt;
    }
  }
  const nowSec = Math.max(Math.floor(Date.now() / 1000), latestForAnime + 1);

  clearDeletionTombstone(key);
  const videoId = input.videoId > 0 ? input.videoId : existing?.videoId ?? 0;
  const combinedVideoIds = collectEntryVideoIds(existing, videoId);
  const nextEntry: WatchHistoryEntry = {
    key,
    animeId: input.animeId,
    animeUrl: input.animeUrl || existing?.animeUrl || '',
    animeTitle: input.animeTitle || existing?.animeTitle || '',
    posterUri: input.posterUri || existing?.posterUri || '',
    previewUri: input.previewUri || existing?.previewUri,
    videoId,
    videoIds: combinedVideoIds.length > 0 ? combinedVideoIds : undefined,
    episodeNumber: ep,
    dubbing: input.dubbing || existing?.dubbing,
    player: input.player || existing?.player,
    currentTime: watched && duration > 0 ? duration : currentTime,
    duration,
    watched,
    updatedAt: nowSec,
    dismissedFromContinue: false,
  };

  commitEntries({ ...state.entries, [key]: nextEntry });

  if (input.syncRemote && nextEntry.videoId > 0) {
    const session = readAuthSession();
    if (session?.token) {
      const lastPush = lastRemotePushAt.get(nextEntry.videoId) ?? 0;
      const nowMs = Date.now();
      if (input.forceWatched || nowMs - lastPush >= 12000) {
        lastRemotePushAt.set(nextEntry.videoId, nowMs);
        void apiPutVideoWatch(session.token, nextEntry.videoId, {
          time: nextEntry.currentTime,
          duration: nextEntry.duration,
          date: nowSec,
        });
      }
    }
  }
}

export function toggleManualEpisodeWatched(input: ManualWatchedInput): void {
  const ep = input.episodeNumber.trim();
  if (!input.animeId || !ep) return;
  const key = makeEpisodeKey(input.animeId, ep);
  const existing = state.entries[key];
  const nextWatched = !existing?.watched;
  const nowSec = Math.floor(Date.now() / 1000);
  const videoId = (input.videoId && input.videoId > 0 ? input.videoId : existing?.videoId) ?? 0;
  const duration = Math.max(0, input.duration || existing?.duration || 0);

  if (nextWatched) {
    clearDeletionTombstone(key);
    const combinedVideoIds = collectEntryVideoIds(existing, videoId);
    const nextEntry: WatchHistoryEntry = {
      key,
      animeId: input.animeId,
      animeUrl: input.animeUrl || existing?.animeUrl || '',
      animeTitle: input.animeTitle || existing?.animeTitle || '',
      posterUri: input.posterUri || existing?.posterUri || '',
      previewUri: input.previewUri || existing?.previewUri,
      videoId,
      videoIds: combinedVideoIds.length > 0 ? combinedVideoIds : undefined,
      episodeNumber: ep,
      dubbing: input.dubbing || existing?.dubbing,
      player: input.player || existing?.player,
      currentTime: duration > 0 ? duration : existing?.currentTime ?? 0,
      duration,
      watched: true,
      updatedAt: existing?.updatedAt && !existing.dismissedFromContinue ? existing.updatedAt : nowSec,
      // Keep visible in Continue Watching ONLY if it was already there; manual ticks don't flood Home
      dismissedFromContinue: existing ? existing.dismissedFromContinue : true,
    };
    commitEntries({ ...state.entries, [key]: nextEntry });
    const session = readAuthSession();
    if (session?.token && videoId > 0) {
      void apiPutVideoWatch(session.token, videoId, {
        time: duration > 0 ? duration : 1,
        duration,
        date: nowSec,
      });
    }
  } else {
    const idsToDelete = collectEntryVideoIds(existing, videoId);
    const next = { ...state.entries };
    delete next[key];
    persistDeletionState({
      ...deletionState,
      deletedAt: { ...deletionState.deletedAt, [key]: nowSec },
    });
    commitEntries(next);
    if (idsToDelete.length > 0) {
      enqueueRemoteDeletes(idsToDelete);
    }
  }
}

export function markManualEpisodesWatched(inputs: ManualWatchedInput[]): void {
  if (inputs.length === 0) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const next = { ...state.entries };
  const remoteBatch: WatchHistoryEntry[] = [];

  for (const input of inputs) {
    const ep = input.episodeNumber.trim();
    if (!input.animeId || !ep) continue;
    const key = makeEpisodeKey(input.animeId, ep);
    const existing = next[key];
    if (existing?.watched) continue;
    clearDeletionTombstone(key);
    const videoId = (input.videoId && input.videoId > 0 ? input.videoId : existing?.videoId) ?? 0;
    const combinedVideoIds = collectEntryVideoIds(existing, videoId);
    const duration = Math.max(0, input.duration || existing?.duration || 0);
    const entry: WatchHistoryEntry = {
      key,
      animeId: input.animeId,
      animeUrl: input.animeUrl || existing?.animeUrl || '',
      animeTitle: input.animeTitle || existing?.animeTitle || '',
      posterUri: input.posterUri || existing?.posterUri || '',
      previewUri: input.previewUri || existing?.previewUri,
      videoId,
      videoIds: combinedVideoIds.length > 0 ? combinedVideoIds : undefined,
      episodeNumber: ep,
      dubbing: input.dubbing || existing?.dubbing,
      player: input.player || existing?.player,
      currentTime: duration > 0 ? duration : existing?.currentTime ?? 0,
      duration,
      watched: true,
      updatedAt: existing?.updatedAt || nowSec,
      dismissedFromContinue: existing ? existing.dismissedFromContinue : true,
    };
    next[key] = entry;
    if (videoId > 0) remoteBatch.push(entry);
  }

  commitEntries(next);
  const session = readAuthSession();
  if (session?.token && remoteBatch.length > 0) {
    void apiPostBatchVideoWatches(session.token, remoteBatch);
  }
}

export function updateWatchHistoryPreview(
  animeId: number,
  episodeNumber: string,
  previewUri: string,
  force = false,
): void {
  const cleanUrl = previewUri.trim();
  const ep = episodeNumber.trim();
  if (!animeId || !ep || !cleanUrl) return;
  const key = makeEpisodeKey(animeId, ep);
  const existing = state.entries[key];
  if (!existing) return;
  if (!force && existing.previewUri) return;
  if (existing.previewUri === cleanUrl) return;
  commitEntries({
    ...state.entries,
    [key]: {
      ...existing,
      previewUri: cleanUrl,
    },
  });
}

export function dismissFromContinueWatching(animeId: number): void {
  const next = { ...state.entries };
  let changed = false;
  for (const [k, entry] of Object.entries(next)) {
    if (entry.animeId === animeId && !entry.dismissedFromContinue) {
      next[k] = { ...entry, dismissedFromContinue: true };
      changed = true;
    }
  }
  if (changed) {
    commitEntries(next);
  }
}

export function removeWatchHistoryEntry(key: string): void {
  const existing = state.entries[key];
  if (!existing) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const idsToDelete = collectEntryVideoIds(existing);
  const next = { ...state.entries };
  delete next[key];
  persistDeletionState({
    ...deletionState,
    deletedAt: { ...deletionState.deletedAt, [key]: nowSec },
  });
  commitEntries(next);
  if (idsToDelete.length > 0) {
    enqueueRemoteDeletes(idsToDelete);
  }
}

export function clearAllWatchHistory(): void {
  const nowSec = Math.floor(Date.now() / 1000);
  const idsToDelete = new Set<number>();
  for (const entry of Object.values(state.entries)) {
    for (const id of collectEntryVideoIds(entry)) {
      idsToDelete.add(id);
    }
  }
  persistDeletionState({
    ...deletionState,
    clearedBefore: nowSec,
  });
  commitEntries({});
  if (idsToDelete.size > 0) {
    enqueueRemoteDeletes(Array.from(idsToDelete));
  }
}

// React to sign-in / sign-out: switch account namespace, upload guest history, pull cloud history
subscribeAuthSession((session: AuthSession | null) => {
  const nextAccountId = session?.user.id ?? null;
  if (nextAccountId === state.accountId) return;

  const prevGuestEntries = state.accountId === null ? Object.values(state.entries) : [];
  const stored = readStoredEntries(nextAccountId);
  deletionState = readDeletionState(nextAccountId);

  // Merge guest entries into newly signed-in account and push them via POST /video
  if (session?.token && prevGuestEntries.length > 0) {
    const toUpload: WatchHistoryEntry[] = [];
    for (const ge of prevGuestEntries) {
      if (!stored[ge.key] || ge.updatedAt > stored[ge.key].updatedAt) {
        stored[ge.key] = ge;
        if (ge.videoId > 0) toUpload.push(ge);
      }
    }
    writeStoredEntries(nextAccountId, stored);
    if (toUpload.length > 0) {
      void apiPostBatchVideoWatches(session.token, toUpload);
    }
  }

  setState({ entries: stored, accountId: nextAccountId });
  if (session?.token) {
    void syncWatchHistoryFromYummy(true);
  }
});

// Kick off initial background sync if user is already signed in
if (initialSession?.token) {
  void syncWatchHistoryFromYummy(false);
}

// ---------------------------------------------------------------------------
// React Hooks
// ---------------------------------------------------------------------------
function useWatchHistoryState(): WatchHistoryState {
  const [snap, setSnap] = useState<WatchHistoryState>(state);
  useEffect(() => {
    setSnap(state);
    listeners.add(setSnap);
    return () => {
      listeners.delete(setSnap);
    };
  }, []);
  return snap;
}

function selectContinueWatchingEntries(
  entries: Record<string, WatchHistoryEntry>,
  limit: number,
): WatchHistoryEntry[] {
  const byAnime = new Map<number, WatchHistoryEntry>();
  for (const entry of Object.values(entries)) {
    if (entry.dismissedFromContinue) continue;
    if (!hasMeaningfulWatchProgress(entry)) continue;
    if (!entry.animeTitle && !entry.posterUri) continue;
    if (entry.updatedAt <= 0) continue;
    const existing = byAnime.get(entry.animeId);
    if (!existing || entry.updatedAt > existing.updatedAt) {
      byAnime.set(entry.animeId, entry);
    }
  }
  return Array.from(byAnime.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

/**
 * Synchronous read of deduplicated "Continue Watching" entries for 0ms boot prefetching.
 */
export function getContinueWatchingEntries(limit = 15): WatchHistoryEntry[] {
  return selectContinueWatchingEntries(state.entries, limit);
}

/**
 * Deduplicated "Continue Watching" items (latest episode per anime, newest first)
 * for the Home screen shelf.
 */
export function useContinueWatching(limit = 15) {
  const snap = useWatchHistoryState();

  const items = useMemo<WatchHistoryEntry[]>(
    () => selectContinueWatchingEntries(snap.entries, limit),
    [limit, snap.entries],
  );

  const refresh = useCallback(() => {
    void syncWatchHistoryFromYummy(true);
  }, []);

  return {
    items,
    syncing: snap.syncing,
    refresh,
    dismissAnime: dismissFromContinueWatching,
    removeEntry: removeWatchHistoryEntry,
  };
}

/**
 * Full chronological watch history for the dedicated History screen.
 */
export function useFullWatchHistory() {
  const snap = useWatchHistoryState();

  const items = useMemo<WatchHistoryEntry[]>(() => {
    return Object.values(snap.entries)
      .filter(
        (e) =>
          !e.watched &&
          hasMeaningfulWatchProgress(e) &&
          Boolean(e.animeTitle || e.posterUri) &&
          e.updatedAt > 0,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [snap.entries]);

  const refresh = useCallback(() => syncWatchHistoryFromYummy(true), []);

  return {
    items,
    syncing: snap.syncing,
    refresh,
    removeEntry: removeWatchHistoryEntry,
    clearAll: clearAllWatchHistory,
  };
}

/**
 * Per-anime watch progress & watched map for the Detail screen.
 */
export function useAnimeWatchProgress(animeId: number) {
  const snap = useWatchHistoryState();

  const progressByEpisode = useMemo<Record<string, WatchHistoryEntry>>(() => {
    const out: Record<string, WatchHistoryEntry> = {};
    if (!animeId) return out;
    for (const entry of Object.values(snap.entries)) {
      if (entry.animeId === animeId) {
        out[entry.episodeNumber] = entry;
      }
    }
    return out;
  }, [animeId, snap.entries]);

  const watchedMap = useMemo<Record<string, boolean>>(() => {
    const out: Record<string, boolean> = {};
    for (const [ep, entry] of Object.entries(progressByEpisode)) {
      if (entry.watched) out[ep] = true;
    }
    return out;
  }, [progressByEpisode]);

  const latestInProgressEntry = useMemo<WatchHistoryEntry | null>(() => {
    let best: WatchHistoryEntry | null = null;
    for (const entry of Object.values(progressByEpisode)) {
      if (getResumeTimeSeconds(entry) > 0) {
        if (!best || entry.updatedAt > best.updatedAt) {
          best = entry;
        }
      }
    }
    return best;
  }, [progressByEpisode]);

  return {
    progressByEpisode,
    watchedMap,
    latestInProgressEntry,
    toggleWatched: toggleManualEpisodeWatched,
    markManyWatched: markManualEpisodesWatched,
  };
}
