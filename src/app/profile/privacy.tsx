import { router, Stack, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Linking,
  StyleSheet,
  Switch,
  View,
} from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FadingScrollTitle } from '@/components/ui/fading-scroll-title';
import { GroupedRow, GroupedSection } from '@/components/ui/grouped-list';
import {
  type NativeMenuOption,
  NativeMenuPicker,
} from '@/components/ui/native-menu-picker';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  type AuthSession,
  fetchProfilePrivacy,
  type ListsPrivacy,
  patchProfilePrivacy,
  type ProfilePrivacySettings,
  readAppPreferences,
  readAuthSession,
  subscribeAuthSession,
  useAppPreferences,
  writeAppPreferences,
} from '@/utils/auth-storage';

const LISTS_PRIVACY_LABELS: Record<ListsPrivacy, string> = {
  public: 'Все',
  authed: 'Авторизованные',
  friends: 'Только друзья',
  none: 'Никто',
};

const LISTS_PRIVACY_OPTIONS: readonly NativeMenuOption<ListsPrivacy>[] = [
  { value: 'public', label: 'Все' },
  { value: 'authed', label: 'Авторизованные' },
  { value: 'friends', label: 'Только друзья' },
  { value: 'none', label: 'Никто' },
];

export default function PrivacyScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [session, setSession] = useState<AuthSession | null>(() => readAuthSession());
  const token = session?.token;

  const prefs = useAppPreferences();
  const [privacy, setPrivacy] = useState<ProfilePrivacySettings | null>(null);
  const [loadingPrivacy, setLoadingPrivacy] = useState(Boolean(token));
  const scrollY = useSharedValue(0);

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  useEffect(() => {
    return subscribeAuthSession(setSession);
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!token) {
        setLoadingPrivacy(false);
        return;
      }
      let active = true;
      if (!privacy) {
        setLoadingPrivacy(true);
      }
      void fetchProfilePrivacy(token)
        .then((data) => {
          if (active) setPrivacy(data);
        })
        .catch(() => {
          if (active && !privacy) {
            setPrivacy({
              lists_privacy: 'public',
              hide: { vk: false, tg: false, shiki: false, discord: false },
              linked: { vk: false, tg: false, shiki: false, discord: false },
            });
          }
        })
        .finally(() => {
          if (active) setLoadingPrivacy(false);
        });
      return () => {
        active = false;
      };
    }, [privacy, token]),
  );

  const handleToggleAdultFilter = useCallback((value: boolean) => {
    const next = { ...readAppPreferences(), hideAdultContent: value };
    writeAppPreferences(next);
  }, []);

  const handleSelectListsPrivacy = useCallback(
    (nextVal: ListsPrivacy) => {
      if (!token || !privacy || nextVal === privacy.lists_privacy) return;
      const prev = privacy;
      setPrivacy({ ...privacy, lists_privacy: nextVal });
      void patchProfilePrivacy(token, { lists_privacy: nextVal }).catch((err) => {
        setPrivacy(prev);
        Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось сохранить');
      });
    },
    [privacy, token],
  );

  const handleToggleSocialHide = useCallback(
    (key: keyof ProfilePrivacySettings['hide'], value: boolean) => {
      if (!session || !privacy) return;
      const prev = privacy;
      const nextHide = { ...privacy.hide, [key]: value };
      setPrivacy({ ...privacy, hide: nextHide });
      void patchProfilePrivacy(session.token, { hide: nextHide }).catch((err) => {
        setPrivacy(prev);
        Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось сохранить');
      });
    },
    [privacy, session],
  );

  const linkedSocialRows = privacy
    ? (
        [
          { key: 'tg', title: 'Скрыть Telegram', linked: privacy.linked.tg },
          { key: 'vk', title: 'Скрыть VK', linked: privacy.linked.vk },
          { key: 'shiki', title: 'Скрыть Shikimori', linked: privacy.linked.shiki },
          { key: 'discord', title: 'Скрыть Discord', linked: privacy.linked.discord },
        ] as const
      ).filter((row) => row.linked)
    : [];

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />
      <Stack.Screen options={{ title: '', headerLargeTitleEnabled: false }} />

      <Animated.ScrollView
        onScroll={onVerticalScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: insets.top + 52,
            paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          },
        ]}>
        <View style={styles.titleWrap}>
          <FadingScrollTitle title="Конфиденциальность" scrollY={scrollY} />
        </View>

        {/* 18+ Content Filter */}
        <GroupedSection footer="Скрывает тайтлы с возрастным рейтингом 18+ (R+ / Rx) в поиске и подборках категорий.">
          <GroupedRow
            title="Скрывать аниме 18+"
            isLast
            rightElement={
              <Switch
                value={prefs.hideAdultContent}
                onValueChange={handleToggleAdultFilter}
              />
            }
          />
        </GroupedSection>

        {/* YummyAnime Account Privacy (PATCH /profile) */}
        {session ? (
          loadingPrivacy ? (
            <View style={styles.spinnerWrap}>
              <NativeSpinner />
            </View>
          ) : privacy ? (
            <>
              <GroupedSection footer="Настройки синхронизируются напрямую с вашим профилем на YummyAnime.">
                <GroupedRow
                  title="Видимость списков"
                  isLast
                  rightElement={
                    <NativeMenuPicker
                      selectedValue={privacy.lists_privacy}
                      selectedLabel={LISTS_PRIVACY_LABELS[privacy.lists_privacy]}
                      options={LISTS_PRIVACY_OPTIONS}
                      onSelect={handleSelectListsPrivacy}
                    />
                  }
                />
              </GroupedSection>

              {linkedSocialRows.length > 0 ? (
                <GroupedSection footer="Скрывает ссылки на привязанные соцсети от других пользователей в вашем профиле YummyAnime.">
                  {linkedSocialRows.map((row, index) => (
                    <GroupedRow
                      key={row.key}
                      title={row.title}
                      isLast={index === linkedSocialRows.length - 1}
                      rightElement={
                        <Switch
                          value={privacy.hide[row.key]}
                          onValueChange={(v) => handleToggleSocialHide(row.key, v)}
                        />
                      }
                    />
                  ))}
                </GroupedSection>
              ) : null}
            </>
          ) : null
        ) : (
          <GroupedSection footer="После входа здесь появятся настройки видимости списков и скрытия привязанных соцсетей вашего профиля YummyAnime.">
            <GroupedRow
              title="Войти в аккаунт YummyAnime…"
              tone="accent"
              isLast
              onPress={() => router.push('/profile/login')}
            />
          </GroupedSection>
        )}

        {/* Local Device Permissions */}
        <GroupedSection footer="Системные разрешения iOS (Фото для аватара, локальная сеть) управляются в Настройках iPhone.">
          <GroupedRow
            title="Разрешения на этом iPhone"
            showChevron
            isLast
            onPress={() => void Linking.openSettings()}
          />
        </GroupedSection>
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
  titleWrap: {
    marginBottom: -18,
  },
  spinnerWrap: {
    paddingVertical: 16,
    alignItems: 'center',
  },
});
