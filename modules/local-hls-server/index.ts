import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType, ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

export interface AppleTVDownloadRingProps {
  progress: number;
  indeterminate?: boolean;
  tintColor?: string;
  ringSize?: number;
  menuTitle?: string;
  onMenuAction?: (event: { nativeEvent: { action: 'openDownloads' | 'pause' | 'cancel' } }) => void;
  style?: StyleProp<ViewStyle>;
}

export interface AppleTVContextMenuProps {
  cornerRadius?: number;
  hasOpen?: boolean;
  hasSelectList?: boolean;
  currentListId?: number;
  hasToggleWatchlist?: boolean;
  isInWatchlist?: boolean;
  hasToggleFav?: boolean;
  isFav?: boolean;
  hasRemoveFromLibrary?: boolean;
  onTap?: () => void;
  onMenuAction?: (event: {
    nativeEvent: {
      action: 'open' | 'selectList' | 'toggleWatchlist' | 'toggleFav' | 'share' | 'remove';
      listId?: number;
    };
  }) => void;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}

let cachedDownloadRingView: ComponentType<AppleTVDownloadRingProps> | null | undefined;
let cachedContextMenuView: ComponentType<AppleTVContextMenuProps> | null | undefined;

export function getAppleTVDownloadRingView(): ComponentType<AppleTVDownloadRingProps> | null {
  if (cachedDownloadRingView !== undefined) return cachedDownloadRingView;
  try {
    cachedDownloadRingView = requireNativeView<AppleTVDownloadRingProps>('LocalHlsServer');
  } catch {
    cachedDownloadRingView = null;
  }
  return cachedDownloadRingView ?? null;
}

export function getAppleTVContextMenuView(): ComponentType<AppleTVContextMenuProps> | null {
  if (cachedContextMenuView !== undefined) return cachedContextMenuView;
  try {
    const expoGlobal = (globalThis as { expo?: { getViewConfig?: (m: string, v?: string) => unknown } }).expo;
    if (!expoGlobal?.getViewConfig?.('LocalHlsServer', 'AppleTVContextMenuView')) {
      cachedContextMenuView = null;
      return null;
    }
    cachedContextMenuView = requireNativeView<AppleTVContextMenuProps>(
      'LocalHlsServer',
      'AppleTVContextMenuView',
    );
  } catch {
    cachedContextMenuView = null;
  }
  return cachedContextMenuView ?? null;
}

export interface NativeResolvedQuality {
  label: string;
  height: number;
  url: string;
  contentType: 'hls' | 'progressive';
  headers?: Record<string, string>;
  mpdUrl?: string;
}

export interface NativeResolvedSkips {
  opening?: { start: number; end: number };
  ending?: { start: number; end: number };
}

export interface NativeKodikResolveOutput {
  qualities: NativeResolvedQuality[];
  previewImageUrl?: string;
  thumbnails?: string[];
}

export interface NativeCvhResolveOutput {
  qualities: NativeResolvedQuality[];
  previewImageUrl?: string;
  durationSec?: number;
  hlsUrl?: string;
}

export interface NativeAksorResolveOutput {
  qualities: NativeResolvedQuality[];
  defaultQualityIndex: number;
  skips?: NativeResolvedSkips;
}

export interface NativeVkResolveOutput {
  qualities: NativeResolvedQuality[];
  previewImageUrl?: string;
  timelineThumbsRaw?: string;
  hlsUrl?: string;
  dmcaError?: string;
  softError?: string;
}

export interface NativeNetworkStatus {
  isConnected: boolean;
  isWifi: boolean;
  isCellular: boolean;
  isExpensive: boolean;
}

export interface NativeOfflineDownloadUpdate {
  downloadId: string;
  safeId?: string;
  status: 'downloading' | 'paused' | 'completed' | 'failed' | 'cancelled';
  progress?: number;
  bytesDownloaded?: number;
  totalBytes?: number;
  completedSegments?: number;
  totalSegments?: number;
  contentType?: 'hls' | 'progressive';
  entryFile?: string;
  localFileUri?: string;
  localPosterUri?: string;
  localPreviewUri?: string;
  error?: string;
}

export interface NativeOfflineStorageStats {
  totalBytes: number;
  downloadCount: number;
  completedIds: string[];
}

export interface NativeCompletedDownloadInfo {
  downloadId: string;
  safeId: string;
  contentType: 'hls' | 'progressive';
  entryFile: string;
  totalBytes: number;
  localFileUri: string;
  localPosterUri?: string;
  localPreviewUri?: string;
}

interface NativeEventSubscription {
  remove(): void;
}

interface LocalHlsServerNative {
  registerManifests(entries: Record<string, string>): Promise<string>;
  ensureLocalOfflineServerNative?(): Promise<string>;
  preconnectHosts?(origins: string[]): void;
  prewarmCvhNative?(cvhAnimeId: string): void;
  resolveKodikNative?(inputJson: string): Promise<string>;
  fetchKodikPreviewNative?(iframeUrl: string): Promise<string>;
  resolveCvhNative?(inputJson: string): Promise<string>;
  resolveAksorNative?(inputJson: string): Promise<string>;
  resolveAksorQualityNative?(inputJson: string): Promise<string>;
  resolveVkNative?(inputJson: string): Promise<string>;
  probeImageWidthsNative?(urls: string[]): Promise<string>;
  fetchYaniJsonNative?(path: string): Promise<string>;
  getNetworkStatusNative?(): NativeNetworkStatus;
  startOfflineDownloadNative?(inputJson: string): Promise<boolean>;
  pauseOfflineDownloadNative?(downloadId: string): void;
  cancelOfflineDownloadNative?(downloadId: string): void;
  deleteOfflineDownloadNative?(downloadId: string): void;
  deleteAllOfflineDownloadsNative?(): void;
  getOfflineStorageStatsNative?(): string;
  resolveCompletedDownloadNative?(downloadId: string): NativeCompletedDownloadInfo | null;
  addListener?(eventName: string, listener: (event: any) => void): NativeEventSubscription;
  clearManifests(): void;
}

const nativeModule = requireOptionalNativeModule<LocalHlsServerNative>('LocalHlsServer');

export async function registerLocalHlsManifests(
  entries: Record<string, string>,
): Promise<string | null> {
  if (!nativeModule) return null;
  return nativeModule.registerManifests(entries);
}

export async function ensureLocalOfflineServer(): Promise<string | null> {
  if (!nativeModule || typeof nativeModule.ensureLocalOfflineServerNative !== 'function') {
    return null;
  }
  return nativeModule.ensureLocalOfflineServerNative();
}

export function hasNativeStreamResolvers(): boolean {
  return typeof nativeModule?.resolveKodikNative === 'function';
}

export function hasNativeOfflineDownloader(): boolean {
  return typeof nativeModule?.startOfflineDownloadNative === 'function';
}

export function preconnectNativeHosts(origins: string[]): void {
  if (!origins.length) return;
  nativeModule?.preconnectHosts?.(origins);
}

export function prewarmCvhNative(cvhAnimeId: string): void {
  if (!cvhAnimeId) return;
  nativeModule?.prewarmCvhNative?.(cvhAnimeId);
}

export async function resolveKodikNative(input: {
  iframeUrl: string;
}): Promise<NativeKodikResolveOutput | null> {
  if (!nativeModule || typeof nativeModule.resolveKodikNative !== 'function') {
    return null;
  }
  const raw = await nativeModule.resolveKodikNative(JSON.stringify(input));
  return JSON.parse(raw) as NativeKodikResolveOutput;
}

export async function fetchKodikPreviewNative(iframeUrl: string): Promise<string | null | undefined> {
  if (!nativeModule || typeof nativeModule.fetchKodikPreviewNative !== 'function') {
    return undefined;
  }
  const raw = await nativeModule.fetchKodikPreviewNative(iframeUrl);
  return raw ? raw : null;
}

export async function resolveCvhNative(input: {
  iframeUrl: string;
  dubbing?: string;
  episode?: string;
  season?: string;
}): Promise<NativeCvhResolveOutput | null> {
  if (!nativeModule || typeof nativeModule.resolveCvhNative !== 'function') {
    return null;
  }
  const raw = await nativeModule.resolveCvhNative(JSON.stringify(input));
  return JSON.parse(raw) as NativeCvhResolveOutput;
}

export async function resolveAksorNative(input: {
  iframeUrl: string;
  videoId: number;
  preferredQuality?: number;
}): Promise<NativeAksorResolveOutput | null> {
  if (!nativeModule || typeof nativeModule.resolveAksorNative !== 'function') {
    return null;
  }
  const raw = await nativeModule.resolveAksorNative(JSON.stringify(input));
  return JSON.parse(raw) as NativeAksorResolveOutput;
}

export async function resolveAksorQualityNative(input: {
  videoId: number;
  label: string;
  mpdUrl: string;
}): Promise<string | null> {
  if (!nativeModule || typeof nativeModule.resolveAksorQualityNative !== 'function') {
    return null;
  }
  return nativeModule.resolveAksorQualityNative(JSON.stringify(input));
}

export async function resolveVkNative(input: {
  iframeUrl: string;
}): Promise<NativeVkResolveOutput | null> {
  if (!nativeModule || typeof nativeModule.resolveVkNative !== 'function') {
    return null;
  }
  const raw = await nativeModule.resolveVkNative(JSON.stringify(input));
  return JSON.parse(raw) as NativeVkResolveOutput;
}

export async function probeImageWidthsNative(urls: string[]): Promise<Record<string, number> | null> {
  if (!nativeModule || typeof nativeModule.probeImageWidthsNative !== 'function') {
    return null;
  }
  const raw = await nativeModule.probeImageWidthsNative(urls);
  return JSON.parse(raw) as Record<string, number>;
}

export async function fetchYaniJsonNative<T>(path: string): Promise<T | null> {
  if (!nativeModule || typeof nativeModule.fetchYaniJsonNative !== 'function') {
    return null;
  }
  const raw = await nativeModule.fetchYaniJsonNative(path);
  return JSON.parse(raw) as T;
}

export function getNativeNetworkStatus(): NativeNetworkStatus {
  if (!nativeModule || typeof nativeModule.getNetworkStatusNative !== 'function') {
    return { isConnected: true, isWifi: true, isCellular: false, isExpensive: false };
  }
  try {
    return nativeModule.getNetworkStatusNative();
  } catch {
    return { isConnected: true, isWifi: true, isCellular: false, isExpensive: false };
  }
}

export function subscribeNativeNetworkStatus(
  listener: (status: NativeNetworkStatus) => void,
): () => void {
  if (!nativeModule || typeof nativeModule.addListener !== 'function') {
    return () => {};
  }
  const sub = nativeModule.addListener('onNetworkStatusChange', listener);
  return () => sub.remove();
}

export async function startOfflineDownloadNative(input: {
  downloadId: string;
  url: string;
  contentType: 'hls' | 'progressive';
  headers?: Record<string, string>;
  targetHeight?: number;
  posterUrl?: string;
  previewUrl?: string;
}): Promise<boolean> {
  if (!nativeModule || typeof nativeModule.startOfflineDownloadNative !== 'function') {
    throw new Error('Нативный модуль загрузок не установлен — пересоберите приложение в Xcode.');
  }
  return nativeModule.startOfflineDownloadNative(JSON.stringify(input));
}

export function pauseOfflineDownloadNative(downloadId: string): void {
  nativeModule?.pauseOfflineDownloadNative?.(downloadId);
}

export function cancelOfflineDownloadNative(downloadId: string): void {
  nativeModule?.cancelOfflineDownloadNative?.(downloadId);
}

export function deleteOfflineDownloadNative(downloadId: string): void {
  nativeModule?.deleteOfflineDownloadNative?.(downloadId);
}

export function deleteAllOfflineDownloadsNative(): void {
  nativeModule?.deleteAllOfflineDownloadsNative?.();
}

export function getOfflineStorageStatsNative(): NativeOfflineStorageStats {
  if (!nativeModule || typeof nativeModule.getOfflineStorageStatsNative !== 'function') {
    return { totalBytes: 0, downloadCount: 0, completedIds: [] };
  }
  try {
    return JSON.parse(nativeModule.getOfflineStorageStatsNative()) as NativeOfflineStorageStats;
  } catch {
    return { totalBytes: 0, downloadCount: 0, completedIds: [] };
  }
}

export function resolveCompletedDownloadNative(
  downloadId: string,
): NativeCompletedDownloadInfo | null {
  if (!nativeModule || typeof nativeModule.resolveCompletedDownloadNative !== 'function') {
    return null;
  }
  try {
    return nativeModule.resolveCompletedDownloadNative(downloadId) ?? null;
  } catch {
    return null;
  }
}

export function subscribeNativeDownloadUpdates(
  listener: (update: NativeOfflineDownloadUpdate) => void,
): () => void {
  if (!nativeModule || typeof nativeModule.addListener !== 'function') {
    return () => {};
  }
  const sub = nativeModule.addListener('onDownloadUpdate', listener);
  return () => sub.remove();
}

export function clearLocalHlsManifests(): void {
  nativeModule?.clearManifests();
}
