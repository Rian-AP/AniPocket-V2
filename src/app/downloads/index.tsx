import {
  Button,
  Divider,
  Host,
  Image as SwiftImage,
  Menu,
} from '@expo/ui/swift-ui';
import {
  buttonStyle,
  frame,
  menuIndicator,
  menuStyle,
} from '@expo/ui/swift-ui/modifiers';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { memo, useCallback } from 'react';
import { Alert, Platform, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedScrollHandler } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { NativeProgressBar } from '@/components/ui/native-progress-bar';
import { GroupedRow, GroupedSection } from '@/components/ui/grouped-list';
import { PosterImage } from '@/components/ui/poster-image';
import { downloadsScrollY } from '@/components/ui/tab-header-title';
import { TabPageContainer } from '@/components/ui/tab-page-container';
import { BottomTabInset, Colors, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  cancelAllActiveDownloads,
  cancelDownload,
  clearAllDownloads,
  type DownloadedAnimeGroup,
  type DownloadedEpisode,
  formatBytes,
  pauseDownload,
  removeAnimeDownloads,
  resumeDownload,
  useDownloads,
} from '@/utils/downloads-store';

function pluralEpisodes(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${n} серий`;
  if (mod10 === 1) return `${n} серия`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} серии`;
  return `${n} серий`;
}

/**
 * Native Apple TV divider row for active downloads (matches SearchResultRow + native SwiftUI ProgressView & Menu).
 */
const ActiveDownloadRow = memo(function ActiveDownloadRow({
  item,
  isLast,
}: {
  item: DownloadedEpisode;
  isLast: boolean;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(item.progress * 100)));
  const isPausedOrFailed = item.status === 'paused' || item.status === 'failed';
  const epClean = item.episodeNumber.trim();
  const epLabel = /^\d+(?:\.\d+)?$/.test(epClean) ? `Серия ${epClean}` : epClean;

  let statusLine: string;
  if (item.status === 'queued') {
    statusLine = 'В очереди…';
  } else if (item.status === 'resolving') {
    statusLine = 'Подготовка потока…';
  } else if (item.status === 'paused') {
    statusLine =
      item.bytesDownloaded > 0
        ? `Пауза · ${formatBytes(item.bytesDownloaded)}`
        : 'На паузе';
  } else if (item.status === 'failed') {
    statusLine = item.error || 'Ошибка загрузки';
  } else if (item.totalBytes > 0) {
    statusLine = `${pct}% · ${formatBytes(item.bytesDownloaded)} из ${formatBytes(item.totalBytes)}`;
  } else if (item.bytesDownloaded > 0) {
    statusLine = `${pct}% · ${formatBytes(item.bytesDownloaded)}`;
  } else {
    statusLine = 'Загрузка…';
  }

  return (
    <View style={styles.listRow}>
      <View style={styles.rowMain}>
        <PosterImage
          uri={item.localPosterUri || item.posterUri}
          width={48}
          height={72}
          borderRadius={8}
        />

        <View style={styles.rowTextWrap}>
          <ThemedText numberOfLines={1} style={styles.rowTitle}>
            {item.animeTitle}
          </ThemedText>
          <ThemedText type="footnote" numberOfLines={1} themeColor="textSecondary">
            {[epLabel, item.dubbing, item.qualityLabel].filter(Boolean).join(' · ')}
          </ThemedText>

          <NativeProgressBar
            variant="native"
            color={Colors.dark.tint}
            value={
              item.status === 'queued' || item.status === 'resolving'
                ? 0.02
                : Math.max(0.02, Math.min(1, item.progress))
            }
          />

          <ThemedText
            type="caption2"
            tabularNums
            numberOfLines={1}
            themeColor="textSecondary"
            style={item.status === 'failed' ? styles.errorText : undefined}>
            {statusLine}
          </ThemedText>
        </View>
      </View>

      {Platform.OS === 'ios' ? (
        <Host style={styles.moreHost} colorScheme="dark" ignoreSafeArea="all">
          <Menu
            label={
              <SwiftImage
                systemName="ellipsis"
                size={18}
                color="rgba(235, 235, 245, 0.58)"
                modifiers={[frame({ width: 44, height: 44 })]}
              />
            }
            modifiers={[menuStyle('button'), buttonStyle('plain'), menuIndicator('hidden')]}>
            <Button
              label={isPausedOrFailed ? 'Продолжить' : 'Пауза'}
              systemImage={isPausedOrFailed ? 'play.fill' : 'pause.fill'}
              onPress={() =>
                isPausedOrFailed ? resumeDownload(item.id) : pauseDownload(item.id)
              }
            />
            <Divider />
            <Button
              label="Отменить загрузку"
              systemImage="trash"
              role="destructive"
              onPress={() => cancelDownload(item.id)}
            />
          </Menu>
        </Host>
      ) : null}

      {!isLast && <View pointerEvents="none" style={styles.rowDivider} />}
    </View>
  );
});

/**
 * Pixel-matched Apple TV media row (identical layout & typography to SearchResultRow).
 */
const DownloadedAnimeRow = memo(function DownloadedAnimeRow({
  group,
  isLast,
  onOpen,
  onDelete,
}: {
  group: DownloadedAnimeGroup;
  isLast: boolean;
  onOpen: (group: DownloadedAnimeGroup) => void;
  onDelete: (group: DownloadedAnimeGroup) => void;
}) {
  const dubLine = group.dubbings.slice(0, 2).join(', ');
  const metaLine = [
    pluralEpisodes(group.completedCount),
    formatBytes(group.totalBytes),
    dubLine || undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={styles.listRow}>
      <Pressable
        onPress={() => onOpen(group)}
        style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}>
        <PosterImage
          uri={group.posterUri}
          width={48}
          height={72}
          borderRadius={8}
        />

        <View style={styles.rowTextWrap}>
          <ThemedText numberOfLines={2} style={styles.rowTitle}>
            {group.animeTitle}
          </ThemedText>
          <ThemedText
            type="footnote"
            tabularNums
            numberOfLines={1}
            themeColor="textSecondary">
            {metaLine}
          </ThemedText>
        </View>
      </Pressable>

      {Platform.OS === 'ios' ? (
        <Host style={styles.moreHost} colorScheme="dark" ignoreSafeArea="all">
          <Menu
            label={
              <SwiftImage
                systemName="ellipsis"
                size={18}
                color="rgba(235, 235, 245, 0.58)"
                modifiers={[frame({ width: 44, height: 44 })]}
              />
            }
            modifiers={[menuStyle('button'), buttonStyle('plain'), menuIndicator('hidden')]}>
            <Button
              label="Открыть серии"
              systemImage="play.rectangle.on.rectangle"
              onPress={() => onOpen(group)}
            />
            <Divider />
            <Button
              label={`Удалить загрузки (${formatBytes(group.totalBytes)})`}
              systemImage="trash"
              role="destructive"
              onPress={() => onDelete(group)}
            />
          </Menu>
        </Host>
      ) : null}

      {!isLast && <View pointerEvents="none" style={styles.rowDivider} />}
    </View>
  );
});

export default function DownloadsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { activeItems, completedItems, groupedByAnime, totalBytes } = useDownloads();

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      downloadsScrollY.value = event.contentOffset.y;
    },
  });

  const handleOpenAnime = useCallback((group: DownloadedAnimeGroup) => {
    router.push(`/downloads/${group.animeId}` as never);
  }, []);

  const handleDeleteAnime = useCallback((group: DownloadedAnimeGroup) => {
    Alert.alert(
      'Удалить загрузки?',
      `Удалить ${pluralEpisodes(group.completedCount)} «${group.animeTitle}» (${formatBytes(group.totalBytes)}) с устройства?`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Удалить',
          style: 'destructive',
          onPress: () => removeAnimeDownloads(group.animeId),
        },
      ],
    );
  }, []);

  const handleClearAll = useCallback(() => {
    Alert.alert(
      'Удалить все загрузки?',
      `Освободить ${formatBytes(totalBytes)} и удалить все скачанные серии?`,
      [
        { text: 'Отмена', style: 'cancel' },
        {
          text: 'Удалить все',
          style: 'destructive',
          onPress: () => clearAllDownloads(),
        },
      ],
    );
  }, [totalBytes]);

  if (activeItems.length === 0 && groupedByAnime.length === 0) {
    return (
      <TabPageContainer
        title="Загрузки"
        scrollY={downloadsScrollY}
        emptyState={{
          title: 'Нет загрузок',
          description:
            'Откройте любое аниме и нажмите на иконку загрузки или «•••» у серии, чтобы смотреть без интернета.',
        }}
      />
    );
  }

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
            paddingTop: insets.top + 60,
            paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          },
        ]}>
        {/* Active downloads queue */}
        {activeItems.length > 0 && (
          <View style={styles.section}>
            <View style={styles.sectionHeaderRow}>
              <ThemedText style={styles.sectionTitle}>Загружается</ThemedText>
              {activeItems.length > 1 && (
                <Pressable
                  onPress={() =>
                    Alert.alert(
                      'Отменить очередь?',
                      `Отменить все активные и незавершённые загрузки (${activeItems.length})?`,
                      [
                        { text: 'Нет', style: 'cancel' },
                        {
                          text: 'Отменить все',
                          style: 'destructive',
                          onPress: () => cancelAllActiveDownloads(),
                        },
                      ],
                    )
                  }
                  hitSlop={8}
                  style={({ pressed }) => [pressed && styles.pressed]}>
                  <ThemedText type="subheadline" style={styles.cancelAllText}>
                    Отменить все
                  </ThemedText>
                </Pressable>
              )}
            </View>
            <View>
              {activeItems.map((item, idx) => (
                <ActiveDownloadRow
                  key={item.id}
                  item={item}
                  isLast={idx === activeItems.length - 1}
                />
              ))}
            </View>
          </View>
        )}

        {/* Downloaded anime list */}
        {groupedByAnime.length > 0 && (
          <View style={styles.section}>
            {activeItems.length > 0 && (
              <ThemedText style={styles.sectionTitle}>Скачано</ThemedText>
            )}
            <View>
              {groupedByAnime.map((group, idx) => (
                <DownloadedAnimeRow
                  key={group.animeId}
                  group={group}
                  isLast={idx === groupedByAnime.length - 1}
                  onOpen={handleOpenAnime}
                  onDelete={handleDeleteAnime}
                />
              ))}
            </View>
          </View>
        )}

        {/* Native iOS insetGrouped storage footer (matches Settings & Profile) */}
        {completedItems.length > 0 && (
          <View style={styles.storageSection}>
            <GroupedSection>
              <GroupedRow
                title="Занято на устройстве"
                rightElement={
                  <ThemedText type="body" tabularNums themeColor="textSecondary">
                    {pluralEpisodes(completedItems.length)} · {formatBytes(totalBytes)}
                  </ThemedText>
                }
              />
              <GroupedRow
                title="Удалить все загрузки"
                tone="destructive"
                isLast
                onPress={handleClearAll}
              />
            </GroupedSection>
          </View>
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
  section: {
    gap: 4,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  cancelAllText: {
    color: '#FF453A',
    fontWeight: '500',
  },
  sectionTitle: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: '700',
    letterSpacing: -0.35,
    color: '#FFFFFF',
    marginBottom: 4,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 88,
    position: 'relative',
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 8,
    paddingRight: 4,
  },
  rowTextWrap: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  rowTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '500',
    letterSpacing: -0.2,
    color: '#FFFFFF',
  },
  errorText: {
    color: '#FF453A',
  },
  moreHost: {
    width: 44,
    height: 44,
    marginRight: -10,
  },
  rowDivider: {
    position: 'absolute',
    left: 62,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(84, 84, 88, 0.42)',
  },
  storageSection: {
    marginTop: 4,
  },
  pressed: {
    opacity: 0.7,
  },
});
