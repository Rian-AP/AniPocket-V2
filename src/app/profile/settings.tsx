import { Image } from 'expo-image';
import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback } from 'react';
import { Alert, StyleSheet, Switch, View } from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  DEFAULT_QUALITY_OPTIONS,
  type PreferredQuality,
} from '@/components/apple-tv-video-player';
import { ThemedText } from '@/components/themed-text';
import { FadingScrollTitle } from '@/components/ui/fading-scroll-title';
import { GroupedRow, GroupedSection } from '@/components/ui/grouped-list';
import {
  type NativeMenuOption,
  NativeMenuPicker,
} from '@/components/ui/native-menu-picker';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  type AppPreferences,
  clearStoredHomeCache,
  type DownloadQualityPref,
  readAppPreferences,
  useAppPreferences,
  writeAppPreferences,
} from '@/utils/auth-storage';
import {
  clearAllDownloads,
  formatBytes,
  useDownloads,
} from '@/utils/downloads-store';
import { usePreferredQuality } from '@/utils/playback-preferences';

const VIDEO_QUALITY_OPTIONS: readonly NativeMenuOption<PreferredQuality>[] =
  DEFAULT_QUALITY_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }));

const DOWNLOAD_QUALITY_OPTIONS: readonly NativeMenuOption<DownloadQualityPref>[] = [
  { value: 0, label: 'Как в плеере' },
  { value: 1080, label: '1080p' },
  { value: 720, label: '720p' },
  { value: 480, label: '480p' },
  { value: 360, label: '360p' },
] as const;

export default function AppSettingsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const prefs = useAppPreferences();
  const [preferredQuality, setPreferredQuality] = usePreferredQuality();
  const { items: downloadItems, totalBytes } = useDownloads();
  const hasAnyDownloads = downloadItems.length > 0 || totalBytes > 0;
  const scrollY = useSharedValue(0);

  const currentQualityLabel =
    VIDEO_QUALITY_OPTIONS.find((opt) => opt.value === preferredQuality)?.label ?? 'Авто (макс.)';
  const currentDownloadQualityLabel =
    DOWNLOAD_QUALITY_OPTIONS.find((opt) => opt.value === prefs.downloadQuality)?.label ??
    'Как в плеере';

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  const updatePref = useCallback(
    <K extends keyof AppPreferences>(key: K, value: AppPreferences[K]) => {
      const next = { ...readAppPreferences(), [key]: value };
      writeAppPreferences(next);
    },
    [],
  );

  const handleClearCache = useCallback(() => {
    Alert.alert(
      'Очистить кеш?',
      'Удалит дисковый кеш обложек и сохранённые данные Главной страницы.',
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Очистить',
          style: 'destructive',
          onPress: () => {
            void Promise.all([
              Image.clearDiskCache().catch(() => false),
              Image.clearMemoryCache().catch(() => false),
            ]).then(() => {
              clearStoredHomeCache();
              Alert.alert('Кеш очищен', 'Постеры и сохранённые данные главной страницы удалены.');
            });
          },
        },
      ],
    );
  }, []);

  const handleClearDownloads = useCallback(() => {
    if (!hasAnyDownloads) return;
    Alert.alert(
      'Удалить все загрузки?',
      totalBytes > 0
        ? `Удалить все скачанные серии (${formatBytes(totalBytes)}) с устройства?`
        : 'Удалить все загрузки и очистить очередь?',
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Удалить все',
          style: 'destructive',
          onPress: () => clearAllDownloads(),
        },
      ],
    );
  }, [hasAnyDownloads, totalBytes]);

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
          <FadingScrollTitle title="Настройки AniPocket" scrollY={scrollY} />
        </View>

        <GroupedSection footer="По умолчанию выбирается максимальное доступное качество и самый быстрый источник для выбранной озвучки. При наличии таймкодов плеер автоматически пропускает опенинг и переходит к следующей серии.">
          <GroupedRow
            title="Качество видео"
            rightElement={
              <NativeMenuPicker
                selectedValue={preferredQuality}
                selectedLabel={currentQualityLabel}
                options={VIDEO_QUALITY_OPTIONS}
                onSelect={setPreferredQuality}
              />
            }
          />
          <GroupedRow
            title="Автопропуск опенинга"
            rightElement={
              <Switch
                value={prefs.autoSkipOpening}
                onValueChange={(v) => updatePref('autoSkipOpening', v)}
              />
            }
          />
          <GroupedRow
            title="Следующая серия автоматически"
            isLast
            rightElement={
              <Switch
                value={prefs.autoNextEpisode}
                onValueChange={(v) => updatePref('autoNextEpisode', v)}
              />
            }
          />
        </GroupedSection>

        <GroupedSection footer="В оффлайн-режиме приложение не тратит мобильный трафик и мгновенно воспроизводит скачанные серии. Загруженные видео хранятся локально на устройстве и не попадают в резервную копию iCloud.">
          <GroupedRow
            title="Оффлайн-режим"
            rightElement={
              <Switch
                value={prefs.offlineMode}
                onValueChange={(v) => updatePref('offlineMode', v)}
              />
            }
          />
          <GroupedRow
            title="Скачивать только по Wi-Fi"
            rightElement={
              <Switch
                value={prefs.wifiOnlyDownloads}
                onValueChange={(v) => updatePref('wifiOnlyDownloads', v)}
              />
            }
          />
          <GroupedRow
            title="Качество загрузок"
            rightElement={
              <NativeMenuPicker
                selectedValue={prefs.downloadQuality}
                selectedLabel={currentDownloadQualityLabel}
                options={DOWNLOAD_QUALITY_OPTIONS}
                onSelect={(v) => updatePref('downloadQuality', v)}
              />
            }
          />
          <GroupedRow
            title="Занято загрузками"
            onPress={() => router.navigate('/downloads')}
            showChevron
            isLast={!hasAnyDownloads}
            rightElement={
              <ThemedText type="body" tabularNums themeColor="textSecondary">
                {totalBytes > 0 ? formatBytes(totalBytes) : '0 МБ'}
              </ThemedText>
            }
          />
          {hasAnyDownloads ? (
            <GroupedRow
              title="Удалить все загрузки"
              tone="destructive"
              isLast
              onPress={handleClearDownloads}
            />
          ) : null}
        </GroupedSection>

        <GroupedSection footer="Очистит дисковый кеш обложек и локальный снэпшот Главной.">
          <GroupedRow
            title="Очистить кеш"
            tone="destructive"
            isLast
            onPress={handleClearCache}
          />
        </GroupedSection>

        <GroupedSection>
          <GroupedRow
            title="Версия"
            isLast
            rightElement={
              <ThemedText type="body" themeColor="textSecondary">
                2.0
              </ThemedText>
            }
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
});
