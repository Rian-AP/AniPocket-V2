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
import { SymbolView } from 'expo-symbols';
import { memo, useCallback } from 'react';
import { Platform, Pressable, Share, StyleSheet, View } from 'react-native';

import { getBestPosterUrl, prefetchAnimePage, type YaniAnimeCard } from '@/api/yani';
import { ThemedText } from '@/components/themed-text';
import { PosterImage } from '@/components/ui/poster-image';
import { RatingBadge } from '@/components/ui/rating-badge';
import { useTheme } from '@/hooks/use-theme';
import {
  type LibraryAnimeInput,
  type LibraryAnimeItem,
  YUMMY_LISTS,
  type YummyListId,
} from '@/utils/library-store';

type SearchSuggestionRowProps = {
  prefix: string;
  suffix: string;
  onPress?: () => void;
};

/**
 * Apple TV top autocomplete suggestion row:
 * blue `magnifyingglass` + white matched prefix + muted grey completion + hairline divider.
 */
export const SearchSuggestionRow = memo(function SearchSuggestionRow({
  prefix,
  suffix,
  onPress,
}: SearchSuggestionRowProps) {
  const theme = useTheme();

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.suggestionRow,
        { borderBottomColor: 'rgba(84, 84, 88, 0.42)' },
        pressed && styles.rowPressed,
      ]}>
      <SymbolView
        name="magnifyingglass"
        size={17}
        weight="medium"
        tintColor={theme.tint}
      />
      <ThemedText numberOfLines={1} style={styles.suggestionText}>
        {prefix ? <ThemedText style={styles.suggestionPrefix}>{prefix}</ThemedText> : null}
        <ThemedText style={styles.suggestionSuffix}>{suffix}</ThemedText>
      </ThemedText>
    </Pressable>
  );
});

type SearchResultRowProps = {
  item: YaniAnimeCard;
  libraryItem?: LibraryAnimeItem;
  onPress?: (item: YaniAnimeCard) => void;
  onToggleWatchlist?: (input: LibraryAnimeInput) => void;
  onSelectList?: (input: LibraryAnimeInput, listId: YummyListId) => void;
  onToggleFav?: (input: LibraryAnimeInput) => void;
  onRemoveFromLibrary?: (animeId: number) => void;
};

/**
 * Pixel-matched Apple TV search result row:
 * - Compact 48×72 poster on the left
 * - 16pt clean title + 13pt muted "Тип · Жанр · Год" + RatingBadge
 * - Trailing native iOS 27 Liquid Glass `ellipsis` ("•••") Menu + hairline divider
 */
export const SearchResultRow = memo(function SearchResultRow({
  item,
  libraryItem,
  onPress,
  onToggleWatchlist,
  onSelectList,
  onToggleFav,
  onRemoveFromLibrary,
}: SearchResultRowProps) {
  const posterUri = getBestPosterUrl(item.poster);
  const primaryGenre = item.genres?.[0]?.title;
  const typeName = item.type?.name || item.type?.shortname;
  const metaParts = [
    typeName,
    primaryGenre,
    item.year > 0 ? String(item.year) : undefined,
  ].filter(Boolean);
  const hasRating = (item.rating?.average ?? 0) > 0;

  const toLibraryInput = useCallback(
    (): LibraryAnimeInput => ({
      anime_id: item.anime_id,
      anime_url: item.anime_url,
      title: item.title,
      posterUri,
      genre: primaryGenre,
      year: item.year > 0 ? item.year : undefined,
      rating: hasRating ? item.rating.average : undefined,
      typeName,
    }),
    [hasRating, item.anime_id, item.anime_url, item.rating?.average, item.title, item.year, posterUri, primaryGenre, typeName],
  );

  const handleShare = useCallback(() => {
    const shareUrl = item.anime_url
      ? `https://ru.yummyani.me/catalog/item/${item.anime_url}`
      : `https://ru.yummyani.me/`;
    void Share.share({
      title: item.title,
      message: `${item.title}\n${shareUrl}`,
      url: shareUrl,
    });
  }, [item.anime_url, item.title]);

  const isInLibrary = Boolean(libraryItem);
  const currentListId = libraryItem?.listId ?? null;
  const isFav = Boolean(libraryItem?.isFav);

  return (
    <View style={styles.row}>
      <Pressable
        onPressIn={() => prefetchAnimePage(item.anime_id)}
        onPress={() => onPress?.(item)}
        style={({ pressed }) => [styles.mainTouch, pressed && styles.rowPressed]}>
        <PosterImage
          uri={posterUri}
          width={48}
          height={72}
          borderRadius={8}
        />

        <View style={styles.textWrap}>
          <ThemedText numberOfLines={2} style={styles.title}>
            {item.title}
          </ThemedText>

          {(metaParts.length > 0 || hasRating) && (
            <View style={styles.metaRow}>
              {metaParts.length > 0 && (
                <ThemedText
                  type="footnote"
                  tabularNums
                  numberOfLines={1}
                  themeColor="textSecondary"
                  style={styles.metaText}>
                  {metaParts.join(' · ')}
                </ThemedText>
              )}
              {metaParts.length > 0 && hasRating && (
                <ThemedText type="footnote" themeColor="textSecondary">
                  ·
                </ThemedText>
              )}
              <RatingBadge rating={item.rating?.average} size="sm" />
            </View>
          )}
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
              label="Перейти к аниме"
              systemImage="info.circle"
              onPress={() => onPress?.(item)}
            />
            {!isInLibrary && onToggleWatchlist && (
              <Button
                label="Добавить в Мой список"
                systemImage="plus.circle"
                onPress={() => onToggleWatchlist(toLibraryInput())}
              />
            )}
            {onSelectList && (
              <Menu
                label={isInLibrary ? 'Статус списка' : 'Добавить в список'}
                systemImage="list.bullet">
                {YUMMY_LISTS.map((list) => (
                  <Button
                    key={list.id}
                    label={list.title}
                    systemImage={currentListId === list.id ? 'checkmark' : (list.symbol as never)}
                    onPress={() => onSelectList(toLibraryInput(), list.id)}
                  />
                ))}
              </Menu>
            )}
            {onToggleFav && (
              <Button
                label={isFav ? 'Убрать из избранного' : 'В избранное'}
                systemImage={isFav ? 'heart.slash' : 'heart'}
                onPress={() => onToggleFav(toLibraryInput())}
              />
            )}
            <Button
              label="Поделиться"
              systemImage="square.and.arrow.up"
              onPress={handleShare}
            />
            {isInLibrary && onRemoveFromLibrary && (
              <>
                <Divider />
                <Button
                  label="Убрать из медиатеки"
                  systemImage="trash"
                  role="destructive"
                  onPress={() => onRemoveFromLibrary(item.anime_id)}
                />
              </>
            )}
          </Menu>
        </Host>
      ) : (
        <View style={styles.moreBtn}>
          <SymbolView
            name="ellipsis"
            size={18}
            weight="medium"
            tintColor="rgba(235, 235, 245, 0.58)"
          />
        </View>
      )}

      <View pointerEvents="none" style={styles.rowDivider} />
    </View>
  );
});

const styles = StyleSheet.create({
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    marginBottom: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  suggestionText: {
    flex: 1,
    fontSize: 16,
    lineHeight: 20,
  },
  suggestionPrefix: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  suggestionSuffix: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '400',
    color: 'rgba(235, 235, 245, 0.55)',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 88,
    position: 'relative',
  },
  mainTouch: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 8,
    paddingRight: 4,
  },
  rowPressed: {
    opacity: 0.7,
  },
  rowDivider: {
    position: 'absolute',
    left: 62,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(84, 84, 88, 0.42)',
  },
  textWrap: {
    flex: 1,
    gap: 4,
  },
  title: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '400',
    letterSpacing: -0.2,
    color: '#FFFFFF',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  metaText: {
    flexShrink: 1,
  },
  moreHost: {
    width: 44,
    height: 44,
    marginRight: -10,
  },
  moreBtn: {
    width: 44,
    height: 44,
    marginRight: -10,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
