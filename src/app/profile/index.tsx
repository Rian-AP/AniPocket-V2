import { Image } from 'expo-image';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedScrollHandler } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { GroupedRow, GroupedSection } from '@/components/ui/grouped-list';
import { profileScrollY } from '@/components/ui/tab-header-title';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  type AuthSession,
  logoutYummyAnime,
  readAuthSession,
  subscribeAuthSession,
} from '@/utils/auth-storage';
import { useNetworkStatus } from '@/utils/network-status';

export default function ProfileScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const network = useNetworkStatus();
  const [session, setSession] = useState<AuthSession | null>(() => readAuthSession());

  useEffect(() => {
    return subscribeAuthSession((next) => {
      profileScrollY.value = 0;
      setSession(next);
    });
  }, []);

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      profileScrollY.value = event.contentOffset.y;
    },
  });

  const handleOpenSignIn = useCallback(() => {
    router.push('/profile/login');
  }, []);

  const handleCreateAccount = useCallback(() => {
    router.push('/profile/register');
  }, []);

  const handleOpenAppSettings = useCallback(() => {
    router.push('/profile/settings');
  }, []);

  const handleOpenPrivacy = useCallback(() => {
    router.push('/profile/privacy');
  }, []);

  const handleSignOut = useCallback(() => {
    Alert.alert(
      'Выйти из аккаунта?',
      'Локальные закладки останутся на устройстве, но синхронизация с YummyAnime приостановится.',
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Выйти',
          style: 'destructive',
          onPress: () => {
            void logoutYummyAnime(session?.token);
          },
        },
      ],
    );
  }, [session?.token]);

  const initial = (session?.user.nickname?.trim()?.[0] ?? 'A').toUpperCase();

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />

      <Animated.ScrollView
        alwaysBounceVertical
        onScroll={onVerticalScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: insets.top + 58,
            paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          },
        ]}>
        {network.isOffline ? (
          <GroupedSection
            footer={
              network.manualOfflineMode && network.isConnected
                ? 'Включён оффлайн-режим. Вы можете управлять загрузками или выключить оффлайн-режим в настройках.'
                : 'Нет подключения к интернету. Без сети доступны только настройки и вкладка «Загрузки».'
            }>
            <GroupedRow
              title="Настройки AniPocket"
              icon="gear"
              tone="accent"
              isLast
              onPress={handleOpenAppSettings}
            />
          </GroupedSection>
        ) : session ? (
          <>
            {/* Signed-in Apple TV Account card (matching screenshots 2-3) */}
            <View style={[styles.profileCard, { backgroundColor: theme.backgroundElement }]}>
              <Pressable
                onPress={() => router.push('/profile/account')}
                style={({ pressed }) => [styles.profileInner, pressed && styles.rowPressed]}>
                {session.user.avatarUrl ? (
                  <Image
                    source={{ uri: session.user.avatarUrl }}
                    style={styles.avatarImage}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                  />
                ) : (
                  <View style={styles.avatarFallback}>
                    <ThemedText style={styles.avatarLetter}>{initial}</ThemedText>
                  </View>
                )}

                <View style={styles.profileTextCol}>
                  <ThemedText numberOfLines={1} style={styles.profileName}>
                    {session.user.nickname}
                  </ThemedText>
                  <ThemedText
                    type="footnote"
                    numberOfLines={1}
                    themeColor="textSecondary">
                    Данные аккаунта и синхронизация
                  </ThemedText>
                </View>

                <SymbolView
                  name="chevron.right"
                  size={13}
                  weight="semibold"
                  tintColor={theme.textTertiary}
                />
              </Pressable>
            </View>

            <GroupedSection>
              <GroupedRow
                title="История просмотра"
                showChevron
                onPress={() => router.navigate('/history')}
              />
              <GroupedRow
                title="Медиатека"
                showChevron
                isLast
                onPress={() => router.navigate('/library')}
              />
            </GroupedSection>

            <GroupedSection>
              <GroupedRow
                title="Настройки AniPocket"
                icon="gear"
                tone="accent"
                onPress={handleOpenAppSettings}
              />
              <GroupedRow
                title="Конфиденциальность и доступ"
                icon="hand.raised"
                tone="accent"
                isLast
                onPress={handleOpenPrivacy}
              />
            </GroupedSection>

            <GroupedSection>
              <GroupedRow
                title="Выйти из аккаунта"
                tone="destructive"
                isLast
                onPress={handleSignOut}
              />
            </GroupedSection>
          </>
        ) : (
          <>
            {/* Signed-out Apple TV Account view (matching screenshot 1) */}
            <GroupedSection footer="Аккаунт YummyAnime синхронизирует ваши списки, оценки, историю просмотра и рекомендации.">
              <GroupedRow
                title="Войти в аккаунт YummyAnime…"
                tone="accent"
                onPress={handleOpenSignIn}
              />
              <GroupedRow
                title="Создать аккаунт YummyAnime"
                tone="accent"
                isLast
                onPress={handleCreateAccount}
              />
            </GroupedSection>

            <GroupedSection>
              <GroupedRow
                title="Настройки AniPocket"
                icon="gear"
                tone="accent"
                onPress={handleOpenAppSettings}
              />
              <GroupedRow
                title="Конфиденциальность и доступ"
                icon="hand.raised"
                tone="accent"
                isLast
                onPress={handleOpenPrivacy}
              />
            </GroupedSection>
          </>
        )}
      </Animated.ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: Layout.screenGutter,
    gap: 24,
  },
  profileCard: {
    borderRadius: 26,
    overflow: 'hidden',
  },
  profileInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  rowPressed: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  avatarImage: {
    width: 54,
    height: 54,
    borderRadius: 27,
  },
  avatarFallback: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: '#8B97C2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLetter: {
    fontSize: 24,
    lineHeight: 28,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  profileTextCol: {
    flex: 1,
    gap: 2,
  },
  profileName: {
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '600',
    letterSpacing: -0.3,
    color: '#FFFFFF',
  },
});
