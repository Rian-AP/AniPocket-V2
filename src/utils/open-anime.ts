import { router } from 'expo-router';

import { prefetchAnimePage } from '@/api/yani';

export type AnimeTabScope = 'home' | 'library' | 'search';

export interface OpenAnimeParams {
  id: number;
  title?: string;
  poster?: string;
  autoplayVideoId?: number;
  autoplayEpisode?: string;
}

/**
 * Navigates to the Anime Detail screen inside the active tab's native UIKit stack
 * so the bottom Liquid Glass tab bar stays visible and swipe-back returns cleanly
 * to the exact scroll position of the previous screen (matching Apple TV iOS 27).
 */
export function openAnimeDetail(scope: AnimeTabScope, params: OpenAnimeParams): void {
  // Start native Swift HTTP/2+HTTP/3 fetch BEFORE UIKit push animation (~300ms) begins
  prefetchAnimePage(params.id);

  const pathname =
    scope === 'library'
      ? '/library/anime/[id]'
      : scope === 'search'
        ? '/search/anime/[id]'
        : '/(home)/anime/[id]';

  router.push({
    pathname,
    params: {
      id: String(params.id),
      ...(params.title ? { title: params.title } : {}),
      ...(params.poster ? { poster: params.poster } : {}),
      ...(params.autoplayVideoId ? { autoplayVideoId: String(params.autoplayVideoId) } : {}),
      ...(params.autoplayEpisode ? { autoplayEpisode: params.autoplayEpisode } : {}),
    },
  });
}
