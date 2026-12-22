import { useSyncExternalStore } from 'react';

import {
  getNativeNetworkStatus,
  subscribeNativeNetworkStatus,
  type NativeNetworkStatus,
} from '../../modules/local-hls-server';
import {
  readAppPreferences,
  subscribeAppPreferences,
} from '@/utils/auth-storage';

export interface AppNetworkState extends NativeNetworkStatus {
  /** User manually enabled Offline Mode in Settings */
  manualOfflineMode: boolean;
  /** Effective offline state: either no network connection OR manual Offline Mode */
  isOffline: boolean;
}

let currentNativeStatus: NativeNetworkStatus = getNativeNetworkStatus();
let nativeSubscribed = false;
const listeners = new Set<() => void>();
let cachedState: AppNetworkState = buildState();

function buildState(): AppNetworkState {
  const manualOfflineMode = Boolean(readAppPreferences().offlineMode);
  return {
    ...currentNativeStatus,
    manualOfflineMode,
    isOffline: !currentNativeStatus.isConnected || manualOfflineMode,
  };
}

function notifyAll() {
  const next = buildState();
  if (
    cachedState.isConnected === next.isConnected &&
    cachedState.isWifi === next.isWifi &&
    cachedState.isCellular === next.isCellular &&
    cachedState.isExpensive === next.isExpensive &&
    cachedState.manualOfflineMode === next.manualOfflineMode &&
    cachedState.isOffline === next.isOffline
  ) {
    return;
  }
  cachedState = next;
  for (const listener of listeners) {
    listener();
  }
}

function ensureSubscribed() {
  if (nativeSubscribed) return;
  nativeSubscribed = true;
  currentNativeStatus = getNativeNetworkStatus();
  cachedState = buildState();
  subscribeNativeNetworkStatus((next) => {
    currentNativeStatus = next;
    notifyAll();
  });
  subscribeAppPreferences(() => {
    notifyAll();
  });
}

function subscribeNetwork(listener: () => void): () => void {
  ensureSubscribed();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getNetworkSnapshot(): AppNetworkState {
  ensureSubscribed();
  return cachedState;
}

export function getAppNetworkState(): AppNetworkState {
  return getNetworkSnapshot();
}

export function isAppOffline(): boolean {
  return getNetworkSnapshot().isOffline;
}

export function useNetworkStatus(): AppNetworkState {
  return useSyncExternalStore(
    subscribeNetwork,
    getNetworkSnapshot,
    getNetworkSnapshot,
  );
}
