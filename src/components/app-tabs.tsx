import { router } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { Colors } from '@/constants/theme';
import { useNetworkStatus } from '@/utils/network-status';

export default function AppTabs() {
  const colors = Colors.dark;
  const { isOffline } = useNetworkStatus();
  const wasOfflineRef = useRef(false);

  // Automatically jump straight to Downloads when launching offline or losing connection
  useEffect(() => {
    if (isOffline && !wasOfflineRef.current) {
      wasOfflineRef.current = true;
      router.navigate('/downloads');
    } else if (!isOffline) {
      wasOfflineRef.current = false;
    }
  }, [isOffline]);

  return (
    <NativeTabs
      tintColor={colors.tint}
      backgroundColor={Platform.OS === 'ios' ? undefined : colors.background}
      indicatorColor={colors.backgroundElement}>
      <NativeTabs.Trigger name="(home)">
        <NativeTabs.Trigger.Label>Главная</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={'home.fill' as any} />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="library">
        <NativeTabs.Trigger.Label>Медиатека</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="rectangle.stack.fill" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="downloads">
        <NativeTabs.Trigger.Label>Загрузки</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="arrow.down.circle.fill" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="profile">
        <NativeTabs.Trigger.Label>Профиль</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="person.crop.circle.fill" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="search">
        <NativeTabs.Trigger.Label>Поиск</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="magnifyingglass" />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
