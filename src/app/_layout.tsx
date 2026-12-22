import { Image } from 'expo-image';
import { DarkTheme, ThemeProvider } from 'expo-router';
import * as ScreenOrientation from 'expo-screen-orientation';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect, useRef } from 'react';
import { Appearance, Platform, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { warmHomeBootstrap } from '@/api/home-bootstrap';
import {
  getEpisodePreviewUrl,
  preconnectOrigins,
  prefetchContinueEpisodePreviews,
} from '@/api/stream-extractor';
import { getBestPosterUrl } from '@/api/yani';
import AppTabs from '@/components/app-tabs';
import { readHomeSnapshot } from '@/utils/home-cache';
import { getLibraryItems, warmLibrarySync } from '@/utils/library-store';
import { isAppOffline } from '@/utils/network-status';
import { getContinueWatchingEntries } from '@/utils/watch-history-store';

if (Platform.OS === 'ios') {
  SplashScreen.preventAutoHideAsync();

  // Apple TV cinema dark theme across UIKit (Liquid Glass tab bar, headers, sheets)
  if (typeof Appearance.setColorScheme === 'function') {
    Appearance.setColorScheme('dark');
  }

  // Kick off Home network & HD poster pipeline + YummyAnime library sync + 0-RTT TLS preconnect at boot
  const cachedHomeSnapshot = readHomeSnapshot();
  warmHomeBootstrap(Boolean(cachedHomeSnapshot));
  warmLibrarySync();
  preconnectOrigins([
    'https://api.yani.tv',
    'https://static.yani.tv',
    'https://kodikplayer.com',
    'https://plapi.cdnvideohub.com',
    'https://player.aksor.tv',
    'https://vkvideo.ru',
  ]);

  // Immediately warm SDWebImage RAM cache for Continue Watching episode previews + Hero #1
  // while the Launch Screen is still visible, so the first painted frame has 0ms preview load.
  const bootImageUrls: string[] = [];
  const firstHero = cachedHomeSnapshot?.heroItems?.[0];
  if (firstHero) {
    const heroUrl = getBestPosterUrl(firstHero.poster);
    if (heroUrl) bootImageUrls.push(heroUrl);
  }

  const continueEntries = getContinueWatchingEntries(15);
  const missingPreviews: typeof continueEntries = [];
  for (const entry of continueEntries) {
    const preview =
      entry.previewUri ||
      getEpisodePreviewUrl(entry.animeId, entry.episodeNumber, entry.videoId);
    if (preview) {
      bootImageUrls.push(preview);
    } else {
      if (entry.posterUri) bootImageUrls.push(entry.posterUri);
      missingPreviews.push(entry);
    }
  }

  if (bootImageUrls.length > 0) {
    void Image.prefetch(bootImageUrls, 'memory-disk').catch(() => false);
  }
  if (missingPreviews.length > 0 && !isAppOffline()) {
    prefetchContinueEpisodePreviews(missingPreviews);
  }

  // Silently warm top Library posters right after Home paints so switching to Mediateka is 0ms
  setTimeout(() => {
    const libraryPosters = getLibraryItems()
      .slice(0, 10)
      .map((item) => item.posterUri)
      .filter(Boolean);
    if (libraryPosters.length > 0) {
      void Image.prefetch(libraryPosters, 'memory-disk').catch(() => false);
    }
  }, 500);
}

export default function TabLayout() {
  const splashHiddenRef = useRef(false);

  useEffect(() => {
    if (typeof Appearance.setColorScheme === 'function') {
      Appearance.setColorScheme('dark');
    }
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
  }, []);

  // Wait until the root tree & UIKit navigation bar complete their first layout pass before hiding Splash
  const handleRootLayout = useCallback(() => {
    if (splashHiddenRef.current) return;
    splashHiddenRef.current = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void SplashScreen.hideAsync();
      });
    });
  }, []);

  return (
    <GestureHandlerRootView onLayout={handleRootLayout} style={styles.root}>
      <ThemeProvider value={DarkTheme}>
        <AppTabs />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
