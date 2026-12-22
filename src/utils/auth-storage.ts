import { useEffect, useState } from 'react';
import { Platform, Settings } from 'react-native';

import { normalizeYaniUrl } from '@/api/yani';

const API_BASE = 'https://api.yani.tv';
const AUTH_STORAGE_KEY = 'anipocket_auth_v1';
const PREFS_STORAGE_KEY = 'anipocket_prefs_v1';

export interface YaniUserProfile {
  id: number;
  nickname: string;
  about?: string;
  avatarUrl?: string;
}

export interface AuthSession {
  token: string;
  user: YaniUserProfile;
}

export type ListsPrivacy = 'public' | 'authed' | 'friends' | 'none';

export interface ProfilePrivacySettings {
  lists_privacy: ListsPrivacy;
  hide: {
    vk: boolean;
    tg: boolean;
    shiki: boolean;
    discord: boolean;
  };
  linked: {
    vk: boolean;
    tg: boolean;
    shiki: boolean;
    discord: boolean;
  };
}

export type UserSex = 0 | 1 | 2;

export interface FullYummyAccount {
  id: number;
  nickname: string;
  about: string;
  sex: UserSex;
  registerDate?: number;
  avatarUrl?: string;
  notifications: {
    tg: boolean;
    vk: boolean;
  };
  linked: {
    shiki?: string;
    tg?: string;
    vk?: number;
    discord?: boolean;
  };
}

export type DownloadQualityPref = 0 | 1080 | 720 | 480 | 360;

export interface AppPreferences {
  autoSkipOpening: boolean;
  autoNextEpisode: boolean;
  hideAdultContent: boolean;
  offlineMode: boolean;
  wifiOnlyDownloads: boolean;
  downloadQuality: DownloadQualityPref;
}

const DEFAULT_PREFS: AppPreferences = {
  autoSkipOpening: true,
  autoNextEpisode: true,
  hideAdultContent: false,
  offlineMode: false,
  wifiOnlyDownloads: true,
  downloadQuality: 0,
};

type AuthListener = (session: AuthSession | null) => void;
const listeners = new Set<AuthListener>();

type PrefsListener = (prefs: AppPreferences) => void;
const prefsListeners = new Set<PrefsListener>();

function notifyPrefsListeners(prefs: AppPreferences) {
  for (const listener of prefsListeners) {
    listener(prefs);
  }
}

export function subscribeAppPreferences(listener: PrefsListener): () => void {
  prefsListeners.add(listener);
  return () => {
    prefsListeners.delete(listener);
  };
}

export function useAppPreferences(): AppPreferences {
  const [prefs, setPrefs] = useState<AppPreferences>(() => readAppPreferences());

  useEffect(() => {
    setPrefs(readAppPreferences());
    return subscribeAppPreferences(setPrefs);
  }, []);

  return prefs;
}

function notifyAuthListeners(session: AuthSession | null) {
  for (const listener of listeners) {
    listener(session);
  }
}

export function subscribeAuthSession(listener: AuthListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readAuthSession(): AuthSession | null {
  if (Platform.OS !== 'ios') return null;
  try {
    const raw = Settings.get(AUTH_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (!parsed?.token || !parsed?.user?.nickname) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeAuthSession(session: AuthSession | null): void {
  if (Platform.OS === 'ios') {
    try {
      Settings.set({ [AUTH_STORAGE_KEY]: session ? JSON.stringify(session) : '' });
    } catch {
      // Ignore persistence issues
    }
  }
  notifyAuthListeners(session);
}

export function readAppPreferences(): AppPreferences {
  if (Platform.OS !== 'ios') return DEFAULT_PREFS;
  try {
    const raw = Settings.get(PREFS_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<AppPreferences>;
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writeAppPreferences(prefs: AppPreferences): void {
  if (Platform.OS === 'ios') {
    try {
      Settings.set({ [PREFS_STORAGE_KEY]: JSON.stringify(prefs) });
    } catch {
      // Ignore persistence issues
    }
  }
  notifyPrefsListeners(prefs);
}

export function clearStoredHomeCache(): void {
  if (Platform.OS !== 'ios') return;
  try {
    Settings.set({
      anipocket_home_snapshot_v2: '',
      anipocket_poster_widths_v1: '',
    });
  } catch {
    // Ignore errors
  }
}

/**
 * Authenticates against YummyAnime (`POST /profile/login` -> `GET /profile`).
 */
export async function loginYummyAnime(
  login: string,
  password: string,
): Promise<AuthSession> {
  const res = await fetch(`${API_BASE}/profile/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
    },
    body: JSON.stringify({
      login: login.trim(),
      password,
      need_json: true,
    }),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.response?.token) {
    const message =
      typeof json?.error === 'string' && json.error
        ? json.error
        : res.status === 420
          ? 'YummyAnime запросил капчу. Попробуйте позже или войдите через сайт.'
          : 'Неверный логин или пароль';
    throw new Error(message);
  }

  const token = String(json.response.token);
  return fetchAndSaveProfile(token, login.trim());
}

function normalizeAvatarUrl(rawUrl?: string): string | undefined {
  const normalized = normalizeYaniUrl(rawUrl);
  if (!normalized) return undefined;
  const cleanPath = normalized.split(/[?#]/, 1)[0].toLowerCase();
  if (cleanPath.endsWith('-photo.avif') || cleanPath.includes('no-photo')) {
    return undefined;
  }
  return normalized;
}

async function fetchAndSaveProfile(
  token: string,
  fallbackNickname: string,
): Promise<AuthSession> {
  const profileRes = await fetch(`${API_BASE}/profile`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
  });
  const profileJson = await profileRes.json().catch(() => ({}));
  const rawUser = profileJson?.response;

  const user: YaniUserProfile = {
    id: Number(rawUser?.id ?? 0),
    nickname: String(rawUser?.nickname || fallbackNickname),
    about: typeof rawUser?.about === 'string' ? rawUser.about : undefined,
    avatarUrl: normalizeAvatarUrl(
      rawUser?.avatars?.full || rawUser?.avatars?.big || rawUser?.avatars?.small,
    ),
  };

  const session: AuthSession = { token, user };
  writeAuthSession(session);
  return session;
}

/**
 * Registers a new YummyAnime account (`POST /users`).
 * On success, YummyAnime emails a verification code/hash for `verifyYummyRegistration`.
 */
export async function registerYummyAnime(params: {
  username: string;
  email: string;
  password: string;
}): Promise<void> {
  const res = await fetch(`${API_BASE}/users`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
    },
    body: JSON.stringify({
      username: params.username.trim(),
      email: params.email.trim(),
      password: params.password,
    }),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.response?.success) {
    const message =
      typeof json?.error === 'string' && json.error
        ? json.error
        : res.status === 420
          ? 'Сервер YummyAnime запросил проверку капчей (HTTP 420).'
          : 'Не удалось создать аккаунт. Проверьте данные и попробуйте снова.';
    throw new Error(message);
  }
}

function extractHashFromInput(raw: string): string {
  const trimmed = raw.trim();
  // Support pasting either the raw verification hash or the full confirmation link from email
  const queryMatch = trimmed.match(/[?&]hash=([^&\s]+)/i);
  if (queryMatch?.[1]) return decodeURIComponent(queryMatch[1]);
  const pathMatch = trimmed.match(/verify\/([^/?#\s]+)/i);
  if (pathMatch?.[1]) return decodeURIComponent(pathMatch[1]);
  return trimmed;
}

/**
 * Verifies email confirmation hash (`POST /users/registration-verify`) and signs the user in.
 */
export async function verifyYummyRegistration(
  rawHash: string,
  fallbackNickname = 'Пользователь',
): Promise<AuthSession> {
  const hash = extractHashFromInput(rawHash);
  const res = await fetch(`${API_BASE}/users/registration-verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
    },
    body: JSON.stringify({
      hash,
      need_token: true,
    }),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.response?.token) {
    const message =
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Неверный или просроченный код подтверждения';
    throw new Error(message);
  }

  return fetchAndSaveProfile(String(json.response.token), fallbackNickname);
}

export async function logoutYummyAnime(token?: string): Promise<void> {
  if (token) {
    void fetch(`${API_BASE}/profile/logout`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Lang: 'ru',
        Authorization: `Bearer ${token}`,
      },
    }).catch(() => {});
  }
  writeAuthSession(null);
}

/**
 * Loads current privacy settings from `GET /profile` for an authenticated session.
 */
export async function fetchProfilePrivacy(token: string): Promise<ProfilePrivacySettings> {
  const res = await fetch(`${API_BASE}/profile`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
  });
  const json = await res.json().catch(() => ({}));
  const raw = json?.response ?? {};
  const privacy = raw.privacy && typeof raw.privacy === 'object' ? raw.privacy : null;
  return {
    lists_privacy: (raw.lists_privacy as ListsPrivacy) || 'public',
    hide: {
      vk: privacy && typeof privacy.vk_public === 'boolean' ? !privacy.vk_public : Boolean(raw.hide?.vk),
      tg: privacy && typeof privacy.tg_public === 'boolean' ? !privacy.tg_public : Boolean(raw.hide?.tg),
      shiki:
        privacy && typeof privacy.shiki_public === 'boolean'
          ? !privacy.shiki_public
          : Boolean(raw.hide?.shiki),
      discord:
        privacy && typeof privacy.discord_public === 'boolean'
          ? !privacy.discord_public
          : Boolean(raw.hide?.discord),
    },
    linked: {
      shiki: Boolean(raw.ids?.shikimori?.nickname),
      tg: Boolean(raw.ids?.tg_nickname),
      vk: Boolean(raw.ids?.vk && Number(raw.ids.vk) > 0),
      discord: Boolean(raw.ids?.discord),
    },
  };
}

/**
 * Updates YummyAnime account privacy via `PATCH /profile`.
 */
export async function patchProfilePrivacy(
  token: string,
  patch: Partial<Pick<ProfilePrivacySettings, 'lists_privacy' | 'hide'>>,
): Promise<void> {
  const res = await fetch(`${API_BASE}/profile`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Не удалось сохранить настройки приватности',
    );
  }
}

export async function fetchFullYummyAccount(token: string): Promise<FullYummyAccount> {
  const res = await fetch(`${API_BASE}/profile`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.response) {
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Не удалось загрузить данные аккаунта',
    );
  }

  const raw = json.response;
  const sexNum = Number(raw.sex ?? 0);
  const sex: UserSex = sexNum === 1 || sexNum === 2 ? sexNum : 0;

  return {
    id: Number(raw.id ?? 0),
    nickname: String(raw.nickname ?? ''),
    about: typeof raw.about === 'string' ? raw.about : '',
    sex,
    registerDate: typeof raw.register_date === 'number' ? raw.register_date : undefined,
    avatarUrl: normalizeAvatarUrl(raw.avatars?.full || raw.avatars?.big || raw.avatars?.small),
    notifications: {
      tg: Boolean(raw.notifications?.telegram ?? raw.notifications?.tg),
      vk: Boolean(raw.notifications?.vk),
    },
    linked: {
      shiki: raw.ids?.shikimori?.nickname || undefined,
      tg: raw.ids?.tg_nickname || undefined,
      vk: raw.ids?.vk && Number(raw.ids.vk) > 0 ? Number(raw.ids.vk) : undefined,
      discord: Boolean(raw.ids?.discord),
    },
  };
}

export async function patchYummyAccount(
  token: string,
  patch: {
    about?: string;
    sex?: UserSex;
    notifications?: { tg?: boolean; vk?: boolean };
  },
): Promise<void> {
  const res = await fetch(`${API_BASE}/profile`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Не удалось сохранить изменения',
    );
  }
}

export type SocialProvider = 'shiki' | 'tg' | 'vk' | 'discord';

export async function unlinkYummySocial(
  token: string,
  provider: SocialProvider,
): Promise<void> {
  const res = await fetch(`${API_BASE}/profile/login/${provider}`, {
    method: 'DELETE',
    headers: {
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Не удалось отвязать аккаунт',
    );
  }
}

export async function changeYummyPassword(
  token: string,
  oldPassword: string,
  newPassword: string,
): Promise<void> {
  const res = await fetch(`${API_BASE}/profile/password`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      old_password: oldPassword,
      new_password: newPassword,
      need_json: true,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Не удалось изменить пароль',
    );
  }

  // If YummyAnime issues a fresh token on password change, persist it cleanly
  if (typeof json?.response?.token === 'string' && json.response.token) {
    const current = readAuthSession();
    if (current) {
      writeAuthSession({ ...current, token: json.response.token });
    }
  }
}

/**
 * Updates user nickname via `PATCH /users/{id}` (subject to YummyAnime account permissions).
 */
export async function updateYummyNickname(
  token: string,
  userId: number,
  nickname: string,
): Promise<void> {
  const cleaned = nickname.trim();
  const res = await fetch(`${API_BASE}/users/${userId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ nickname: cleaned }),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : res.status === 401 || res.status === 403
          ? 'YummyAnime не разрешает смену никнейма для этого аккаунта'
          : 'Не удалось изменить никнейм',
    );
  }

  const current = readAuthSession();
  if (current) {
    writeAuthSession({
      ...current,
      user: { ...current.user, nickname: cleaned },
    });
  }
}

/**
 * Uploads raw JPEG/PNG avatar bytes (`250×250`, max 2MB) via `PUT /users/{id}/avatar`.
 */
export async function uploadYummyAvatar(
  token: string,
  userId: number,
  binaryBody: Blob | ArrayBuffer,
): Promise<string | undefined> {
  const res = await fetch(`${API_BASE}/users/${userId}/avatar`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: binaryBody,
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Не удалось загрузить аватар',
    );
  }

  const fresh = await fetchFullYummyAccount(token);
  const current = readAuthSession();
  let nextAvatarUrl = fresh.avatarUrl;
  if (nextAvatarUrl) {
    const baseCurrent = current?.user.avatarUrl?.split('?')[0];
    const baseNext = nextAvatarUrl.split('?')[0];
    if (baseCurrent && baseCurrent === baseNext) {
      nextAvatarUrl = `${nextAvatarUrl}${nextAvatarUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
    }
  }
  if (current) {
    writeAuthSession({
      ...current,
      user: { ...current.user, avatarUrl: nextAvatarUrl },
    });
  }
  return nextAvatarUrl;
}

/**
 * Deletes the user's YummyAnime avatar via `DELETE /users/{id}/avatar`.
 */
export async function deleteYummyAvatar(token: string, userId: number): Promise<void> {
  const res = await fetch(`${API_BASE}/users/${userId}/avatar`, {
    method: 'DELETE',
    headers: {
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Не удалось удалить аватар',
    );
  }

  const current = readAuthSession();
  if (current) {
    writeAuthSession({
      ...current,
      user: { ...current.user, avatarUrl: undefined },
    });
  }
}

export async function getOAuthState(
  token: string,
  provider: 'discord' | 'vk',
): Promise<string> {
  const res = await fetch(
    `${API_BASE}/profile/login/${provider}/state?to=${encodeURIComponent('/')}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Lang: 'ru',
        Authorization: `Bearer ${token}`,
      },
    },
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.response?.state) {
    throw new Error('Не удалось инициализировать OAuth-сессию');
  }
  return String(json.response.state);
}

/**
 * Completes OAuth social account linking directly against `POST /profile/login/{provider}`
 * using the authenticated user's Bearer token.
 */
export async function linkYummySocial(
  token: string,
  provider: SocialProvider,
  payload: Record<string, unknown>,
): Promise<void> {
  const body =
    provider === 'shiki'
      ? { need_token: true, ...payload }
      : { need_token: true, data: payload };

  const res = await fetch(`${API_BASE}/profile/login/${provider}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Lang: 'ru',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof json?.error === 'string' && json.error
        ? json.error
        : 'Не удалось привязать аккаунт',
    );
  }
}
