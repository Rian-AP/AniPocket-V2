import { Linking } from 'react-native';

export function extractYouTubeVideoId(url: string): string | null {
  const m =
    /(?:youtube\.com\/(?:embed\/|watch\?v=|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i.exec(url);
  return m?.[1] ?? null;
}

/**
 * Opens a YouTube video directly in the official iOS YouTube app (via Universal Link),
 * falling back to Safari if the YouTube app is not installed. Zero wait, zero InnerTube calls.
 */
export function openYouTubeVideoInApp(videoId: string): void {
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  void Linking.openURL(watchUrl).catch(() => {});
}
