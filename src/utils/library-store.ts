import { useCallback, useSyncExternalStore } from 'react';
import { Alert, Platform, Settings } from 'react-native';

import { getBestPosterUrl, type YaniPoster } from '@/api/yani';
import {
  type AuthSession,
  readAuthSession,
  subscribeAuthSession,
} from '@/utils/auth-storage';

const API_BASE = 'https://api.yani.tv';
const GUEST_LIBRARY_KEY = 'anipocket_library_guest_v1';

/**
 * Official YummyAnime list IDs (`PUT /anime/{id}/list`).
 * Note: ID `4` is favorites (`PUT /anime/{id}/list/fav`), tracked separately via `isFav`.
 */
export type YummyListId = 0 | 1 | 2 | 3 | 5;

export type LibraryFilter = 'all' | YummyListId | 'fav';

export interface YummyListMeta {
  id: YummyListId;
  title: string;
  shortTitle: string;
  symbol: string;
}

export const YUMMY_LISTS: readonly YummyListMeta[] = [
  { id: 0, title: 'Смотрю', shortTitle: 'Смотрю', symbol: 'play.circle' },
  { id: 1, title: 'В планах', shortTitle: 'В планах', symbol: 'bookmark' },
  { id: 2, title: 'Просмотрено', shortTitle: 'Просмотрено', symbol: 'checkmark.circle' },
  { id: 5, title: 'Отложено', shortTitle: 'Отложено', symbol: 'clock' },
  { id: 3, title: 'Брошено', shortTitle: 'Брошено', symbol: 'xmark.circle' },
] as const;

export const YUMMY_LIST_BY_ID: Record<YummyListId, YummyListMeta> = {
  0: YUMMY_LISTS[0],
  1: YUMMY_LISTS[1],
  2: YUMMY_LISTS[2],
  5: YUMMY_LISTS[3],
  3: YUMMY_LISTS[4],
};

export interface LibraryAnimeInput {
  anime_id: number;
  anime_url?: string;
  title: string;
  posterUri: string;
  genre?: string;
  year?: number;
  rating?: number;
  typeName?: string;
}

export interface LibraryAnimeItem {
  anime_id: number;
  anime_url: string;
  title: string;
  posterUri: string;
  genre?: string;
  year?: number;
  rating?: number;
  typeName?: string;
  listId: YummyListId | null;
  isFav: boolean;
  addedAt: number;
}

interface LibraryState {
  items: LibraryAnimeItem[];
  watchlistIds: Record<number, boolean>;
  itemById: Record<number, LibraryAnimeItem>;
  syncing: boolean;
  syncedOnce: boolean;
  accountId: number | null;
}

function buildItemIndexes(items: LibraryAnimeItem[]): {
  watchlistIds: Record<number, boolean>;
  itemById: Record<number, LibraryAnimeItem>;
} {
  const watchlistIds: Record<number, boolean> = {};
  const itemById: Record<number, LibraryAnimeItem> = {};
  for (const item of items) {
    watchlistIds[item.anime_id] = true;
    itemById[item.anime_id] = item;
  }
  return { watchlistIds, itemById };
}

type LibraryListener = () => void;
const listeners = new Set<LibraryListener>();

function subscribeLibrary(listener: LibraryListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getLibrarySnapshot(): LibraryState {
  return currentState;
}

function storageKeyForAccount(accountId: number | null): string {
  return accountId ? `anipocket_library_u_${accountId}_v1` : GUEST_LIBRARY_KEY;
}

function isValidListId(value: unknown): value is YummyListId {
  return value === 0 || value === 1 || value === 2 || value === 3 || value === 5;
}

function readStoredItems(accountId: number | null): LibraryAnimeItem[] {
  if (Platform.OS !== 'ios') return [];
  try {
    const raw = Settings.get(storageKeyForAccount(accountId));
    if (typeof raw !== 'string' || !raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is LibraryAnimeItem =>
        Boolean(x) && typeof x.anime_id === 'number' && typeof x.title === 'string',
    );
  } catch {
    return [];
  }
}

function writeStoredItems(accountId: number | null, items: LibraryAnimeItem[]): void {
  if (Platform.OS !== 'ios') return;
  try {
    Settings.set({ [storageKeyForAccount(accountId)]: JSON.stringify(items) });
  } catch {
    // Ignore NSUserDefaults write errors
  }
}

function sortByNewest(items: LibraryAnimeItem[]): LibraryAnimeItem[] {
  return [...items].sort((a, b) => b.addedAt - a.addedAt);
}

const initialSession = readAuthSession();
const initialItems = sortByNewest(readStoredItems(initialSession?.user.id ?? null));
const initialIndexes = buildItemIndexes(initialItems);
let currentState: LibraryState = {
  items: initialItems,
  watchlistIds: initialIndexes.watchlistIds,
  itemById: initialIndexes.itemById,
  syncing: false,
  syncedOnce: !initialSession,
  accountId: initialSession?.user.id ?? null,
};

let inflightSync: Promise<void> | null = null;

function setState(next: Partial<LibraryState>) {
  const withIndexes =
    next.items && next.items !== currentState.items
      ? { ...next, ...buildItemIndexes(next.items) }
      : next;
  currentState = { ...currentState, ...withIndexes };
  for (const listener of listeners) {
    listener();
  }
}

export function getLibraryItems(): readonly LibraryAnimeItem[] {
  return currentState.items;
}

function setItemsAndPersist(items: LibraryAnimeItem[]) {
  const sorted = sortByNewest(items);
  writeStoredItems(currentState.accountId, sorted);
  setState({ items: sorted });
}

interface RawYummyListEntry {
  anime_id?: number;
  anime_url?: string;
  title?: string;
  poster?: YaniPoster;
  genres?: { title?: string }[];
  year?: number;
  rating?: number | { average?: number };
  type?: { shortname?: string; name?: string };
  date?: number;
  user?: {
    list?: {
      is_fav?: boolean;
      list?: { id?: number } | null;
    };
  };
}

function parseApiError(json: unknown, fallback: string): string {
  if (json && typeof json === 'object') {
    const obj = json as { error?: string; error_title?: string };
    if (typeof obj.error === 'string' && obj.error.trim()) return obj.error.trim();
    if (typeof obj.error_title === 'string' && obj.error_title.trim()) {
      return obj.error_title.trim();
    }
  }
  return fallback;
}

async function fetchYummyUserLists(session: AuthSession): Promise<LibraryAnimeItem[]> {
  const res = await fetch(`${API_BASE}/users/${session.user.id}/lists`, {
    headers: {
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${session.token}`,
    },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.error) {
    throw new Error(parseApiError(json, `Ошибка загрузки списков (${res.status})`));
  }

  const rawList: RawYummyListEntry[] = Array.isArray(json?.response) ? json.response : [];
  const items: LibraryAnimeItem[] = [];

  for (const entry of rawList) {
    if (typeof entry.anime_id !== 'number' || !entry.title) continue;
    const rawListId = entry.user?.list?.list?.id;
    const listId = isValidListId(rawListId) ? rawListId : null;
    const isFav = Boolean(entry.user?.list?.is_fav);
    if (listId === null && !isFav) continue;

    const ratingVal =
      typeof entry.rating === 'number'
        ? entry.rating
        : typeof entry.rating?.average === 'number'
          ? entry.rating.average
          : undefined;

    items.push({
      anime_id: entry.anime_id,
      anime_url: entry.anime_url ?? '',
      title: entry.title,
      posterUri: entry.poster ? getBestPosterUrl(entry.poster) : '',
      genre: entry.genres?.[0]?.title,
      year: entry.year,
      rating: ratingVal && ratingVal > 0 ? ratingVal : undefined,
      typeName: entry.type?.shortname || entry.type?.name,
      listId,
      isFav,
      addedAt: typeof entry.date === 'number' && entry.date > 0 ? entry.date : 0,
    });
  }

  return sortByNewest(items);
}

async function apiPutAnimeList(token: string, animeId: number, listId: YummyListId): Promise<void> {
  const res = await fetch(`${API_BASE}/anime/${animeId}/list`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      list: listId,
      date: Math.floor(Date.now() / 1000),
    }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.error) {
    throw new Error(parseApiError(json, `Не удалось сохранить в список (${res.status})`));
  }
}

async function apiDeleteAnimeList(token: string, animeId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/anime/${animeId}/list`, {
    method: 'DELETE',
    headers: {
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.error) {
    throw new Error(parseApiError(json, `Не удалось удалить из списка (${res.status})`));
  }
}

async function apiSetAnimeFav(token: string, animeId: number, fav: boolean): Promise<void> {
  const res = await fetch(`${API_BASE}/anime/${animeId}/list/fav`, {
    method: fav ? 'PUT' : 'DELETE',
    headers: {
      ...(fav ? { 'Content-Type': 'application/json' } : {}),
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    ...(fav ? { body: JSON.stringify({ date: Math.floor(Date.now() / 1000) }) } : {}),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.error) {
    throw new Error(parseApiError(json, `Не удалось обновить избранное (${res.status})`));
  }
}

/**
 * Fetches the signed-in YummyAnime user's lists (`GET /users/{id}/lists`) and updates local cache.
 */
export function syncLibraryFromYummy(): Promise<void> {
  const session = readAuthSession();
  if (!session) {
    setState({ syncing: false, syncedOnce: true, accountId: null });
    return Promise.resolve();
  }

  if (inflightSync) return inflightSync;

  const targetAccountId = session.user.id;
  setState({ syncing: true, accountId: targetAccountId });

  inflightSync = fetchYummyUserLists(session)
    .then((remoteItems) => {
      // Ensure account didn't change mid-flight
      if (readAuthSession()?.user.id !== targetAccountId) return;
      const prev = currentState.items;
      const unchanged =
        prev.length === remoteItems.length &&
        prev.every((p, idx) => {
          const r = remoteItems[idx];
          return (
            r &&
            p.anime_id === r.anime_id &&
            p.listId === r.listId &&
            p.isFav === r.isFav &&
            p.addedAt === r.addedAt &&
            p.posterUri === r.posterUri &&
            p.title === r.title
          );
        });
      if (!unchanged) {
        writeStoredItems(targetAccountId, remoteItems);
      }
      setState({
        items: unchanged ? prev : remoteItems,
        syncing: false,
        syncedOnce: true,
        accountId: targetAccountId,
      });
    })
    .catch(() => {
      setState({ syncing: false, syncedOnce: true });
    })
    .finally(() => {
      inflightSync = null;
    });

  return inflightSync;
}

/**
 * Fires once at bundle boot to warm YummyAnime lists if already logged in.
 */
export function warmLibrarySync(): void {
  if (readAuthSession()) {
    void syncLibraryFromYummy();
  }
}

// Automatically switch library scope & sync whenever the user signs in or out
subscribeAuthSession((session) => {
  const nextAccountId = session?.user.id ?? null;
  if (nextAccountId !== currentState.accountId) {
    const cached = sortByNewest(readStoredItems(nextAccountId));
    setState({
      items: cached,
      accountId: nextAccountId,
      syncedOnce: !session,
      syncing: Boolean(session),
    });
  }
  if (session) {
    void syncLibraryFromYummy();
  }
});

function buildItem(
  input: LibraryAnimeInput,
  existing: LibraryAnimeItem | undefined,
  patch: Partial<Pick<LibraryAnimeItem, 'listId' | 'isFav'>>,
): LibraryAnimeItem {
  return {
    anime_id: input.anime_id,
    anime_url: input.anime_url ?? existing?.anime_url ?? '',
    title: input.title || existing?.title || 'Без названия',
    posterUri: input.posterUri || existing?.posterUri || '',
    genre: input.genre ?? existing?.genre,
    year: input.year ?? existing?.year,
    rating: input.rating ?? existing?.rating,
    typeName: input.typeName ?? existing?.typeName,
    listId: patch.listId !== undefined ? patch.listId : (existing?.listId ?? null),
    isFav: patch.isFav !== undefined ? patch.isFav : (existing?.isFav ?? false),
    addedAt: Math.floor(Date.now() / 1000),
  };
}

/**
 * Adds an anime to a specific YummyAnime list (`0=Смотрю`, `1=В планах`, `2=Просмотрено`, `3=Брошено`, `5=Отложено`).
 * Optimistically updates UI & local cache, then syncs via `PUT /anime/{id}/list` if signed in.
 */
export async function setAnimeListStatus(
  input: LibraryAnimeInput,
  listId: YummyListId,
): Promise<void> {
  const prevItems = currentState.items;
  const existing = prevItems.find((x) => x.anime_id === input.anime_id);
  const updated = buildItem(input, existing, { listId });
  const nextItems = [
    updated,
    ...prevItems.filter((x) => x.anime_id !== input.anime_id),
  ];

  setItemsAndPersist(nextItems);

  const session = readAuthSession();
  if (!session) return;

  try {
    await apiPutAnimeList(session.token, input.anime_id, listId);
  } catch (err) {
    setItemsAndPersist(prevItems);
    Alert.alert('Ошибка YummyAnime', err instanceof Error ? err.message : 'Не удалось сохранить');
  }
}

/**
 * Toggles an anime in the user's favorites (`PUT/DELETE /anime/{id}/list/fav`).
 */
export async function toggleAnimeFavorite(input: LibraryAnimeInput): Promise<void> {
  const prevItems = currentState.items;
  const existing = prevItems.find((x) => x.anime_id === input.anime_id);
  const nextFav = !(existing?.isFav ?? false);

  let nextItems: LibraryAnimeItem[];
  if (!nextFav && (!existing || existing.listId === null)) {
    nextItems = prevItems.filter((x) => x.anime_id !== input.anime_id);
  } else {
    const updated = buildItem(input, existing, { isFav: nextFav });
    nextItems = [
      updated,
      ...prevItems.filter((x) => x.anime_id !== input.anime_id),
    ];
  }

  setItemsAndPersist(nextItems);

  const session = readAuthSession();
  if (!session) return;

  try {
    await apiSetAnimeFav(session.token, input.anime_id, nextFav);
  } catch (err) {
    setItemsAndPersist(prevItems);
    Alert.alert('Ошибка YummyAnime', err instanceof Error ? err.message : 'Не удалось обновить');
  }
}

/**
 * Completely removes an anime from the user's library (both list & favorites if set).
 */
export async function removeAnimeFromLibrary(animeId: number): Promise<void> {
  const prevItems = currentState.items;
  const existing = prevItems.find((x) => x.anime_id === animeId);
  if (!existing) return;
  console.log('[Library] removeAnimeFromLibrary:', animeId, existing.title);

  setItemsAndPersist(prevItems.filter((x) => x.anime_id !== animeId));

  const session = readAuthSession();
  if (!session) return;

  try {
    const ops: Promise<void>[] = [];
    if (existing.listId !== null) {
      ops.push(apiDeleteAnimeList(session.token, animeId));
    }
    if (existing.isFav) {
      ops.push(apiSetAnimeFav(session.token, animeId, false));
    }
    await Promise.all(ops);
  } catch (err) {
    setItemsAndPersist(prevItems);
    Alert.alert('Ошибка YummyAnime', err instanceof Error ? err.message : 'Не удалось удалить');
  }
}

/**
 * One-tap Apple TV toggle (`+` / "Добавить в Мой список"):
 * - If not in library -> adds to "В планах" (`list: 1`).
 * - If already in library -> removes from library.
 */
export async function toggleWatchlistItem(input: LibraryAnimeInput): Promise<void> {
  const existing = currentState.items.find((x) => x.anime_id === input.anime_id);
  if (existing) {
    await removeAnimeFromLibrary(input.anime_id);
  } else {
    await setAnimeListStatus(input, 1);
  }
}

export function clearGuestLibrary(): void {
  if (Platform.OS === 'ios') {
    try {
      Settings.set({ [GUEST_LIBRARY_KEY]: '' });
    } catch {
      // Ignore
    }
  }
  if (currentState.accountId === null) {
    setState({ items: [] });
  }
}

/**
 * React hook subscribing to live library changes across all tabs.
 */
export function useLibrary() {
  const state = useSyncExternalStore(
    subscribeLibrary,
    getLibrarySnapshot,
    getLibrarySnapshot,
  );

  const toggleWatchlist = useCallback((input: LibraryAnimeInput) => {
    void toggleWatchlistItem(input);
  }, []);

  const setListStatus = useCallback((input: LibraryAnimeInput, listId: YummyListId) => {
    void setAnimeListStatus(input, listId);
  }, []);

  const toggleFav = useCallback((input: LibraryAnimeInput) => {
    void toggleAnimeFavorite(input);
  }, []);

  const removeItem = useCallback((animeId: number) => {
    void removeAnimeFromLibrary(animeId);
  }, []);

  const refresh = useCallback(() => syncLibraryFromYummy(), []);

  return {
    items: state.items,
    watchlistIds: state.watchlistIds,
    itemById: state.itemById,
    syncing: state.syncing,
    syncedOnce: state.syncedOnce,
    isSignedIn: state.accountId !== null,
    toggleWatchlist,
    setListStatus,
    toggleFav,
    removeItem,
    refresh,
  };
}
