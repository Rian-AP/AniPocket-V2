import { Image } from 'expo-image';
import { router, Stack } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  type NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import type { SearchBarCommands } from 'react-native-screens';

import {
  buildSearchSuggestion,
  searchLocalIndex,
  smartSearchAnime,
  warmSearchIndex,
} from '@/api/search-engine';
import { getBestPosterUrl, type YaniAnimeCard } from '@/api/yani';
import { SearchResultRow, SearchSuggestionRow } from '@/components/search-result-row';
import { ThemedText } from '@/components/themed-text';
import { EmptyState } from '@/components/ui/empty-state';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { SEARCH_CATEGORIES, type SearchCategory } from '@/constants/search-categories';
import { Layout, Radii } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useLibrary } from '@/utils/library-store';
import { useNetworkStatus } from '@/utils/network-status';
import { openAnimeDetail } from '@/utils/open-anime';

const GRID_COLUMNS = 3;
const GRID_GAP = 12;
const CARD_ASPECT_RATIO = 1.46;
const CARD_SCRIM = 'linear-gradient(180deg, rgba(0,0,0,0) 42%, rgba(0,0,0,0.82) 100%)';

const SearchCategoryTile = memo(function SearchCategoryTile({
  category,
  cardWidth,
  cardHeight,
  backgroundColor,
  borderColor,
  onPress,
}: {
  category: SearchCategory;
  cardWidth: number;
  cardHeight: number;
  backgroundColor: string;
  borderColor: string;
  onPress: (category: SearchCategory) => void;
}) {
  const handlePress = useCallback(() => {
    onPress(category);
  }, [category, onPress]);

  return (
    <Pressable
      onPress={handlePress}
      style={({ pressed }) => [
        styles.categoryCard,
        {
          width: cardWidth,
          height: cardHeight,
          backgroundColor,
          borderColor,
        },
        pressed && styles.pressed,
      ]}>
      {category.gradient ? (
        <View
          style={[
            StyleSheet.absoluteFill,
            { backgroundImage: category.gradient },
          ]}
        />
      ) : (
        <Image
          source={{ uri: category.posterUrl }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          contentPosition="top"
          allowDownscaling
          transition={0}
          cachePolicy="memory-disk"
        />
      )}

      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundImage: CARD_SCRIM }]}
      />

      <ThemedText
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.82}
        style={styles.categoryLabel}>
        {category.title}
      </ThemedText>
    </Pressable>
  );
});

export default function SearchScreen() {
  const theme = useTheme();
  const { width: screenWidth } = useWindowDimensions();
  const network = useNetworkStatus();
  const { itemById, toggleWatchlist, setListStatus, toggleFav, removeItem } = useLibrary();

  const searchBarRef = useRef<SearchBarCommands>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [query, setQuery] = useState('');
  const [isSearchActive, setIsSearchActive] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [results, setResults] = useState<YaniAnimeCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [finishedQuery, setFinishedQuery] = useState('');

  const cardWidth = Math.floor(
    (screenWidth - Layout.screenGutter * 2 - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS,
  );
  const cardHeight = Math.round(cardWidth * CARD_ASPECT_RATIO);

  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;

  useEffect(() => {
    warmSearchIndex();
  }, []);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardWillShow', () => {
      setKeyboardVisible(true);
    });
    const hideSub = Keyboard.addListener('keyboardWillHide', () => {
      setKeyboardVisible(false);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const handleFocus = useCallback(() => {
    setIsSearchActive(true);
    warmSearchIndex();
  }, []);

  const handleChangeText = useCallback(
    (e: NativeSyntheticEvent<{ text: string }>) => {
      setQuery(e.nativeEvent.text);
    },
    [],
  );

  const handleCancel = useCallback(() => {
    setIsSearchActive(false);
    setQuery('');
  }, []);

  const handleSearchButtonPress = useCallback(() => {
    Keyboard.dismiss();
  }, []);

  useEffect(() => {
    abortRef.current?.abort();
    setFinishedQuery('');

    if (!trimmedQuery) {
      setResults([]);
      setLoading(false);
      return;
    }

    const instantLocal = searchLocalIndex(trimmedQuery, 20);
    if (instantLocal.length > 0) {
      setResults(instantLocal);
    }

    if (trimmedQuery.length === 1) {
      setLoading(false);
      const controller = new AbortController();
      abortRef.current = controller;
      void smartSearchAnime(trimmedQuery, controller.signal).then(({ items }) => {
        if (controller.signal.aborted) return;
        setResults(items);
        setFinishedQuery(trimmedQuery);
      });
      return () => controller.abort();
    }

    setLoading(instantLocal.length === 0 && trimmedQuery.length >= 3);
    const controller = new AbortController();
    abortRef.current = controller;

    const timer = setTimeout(() => {
      void smartSearchAnime(trimmedQuery, controller.signal)
        .then(({ items }) => {
          if (controller.signal.aborted) return;
          setResults(items);
          setLoading(false);
          setFinishedQuery(trimmedQuery);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setLoading(false);
          setFinishedQuery(trimmedQuery);
        });
    }, 220);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery]);

  const suggestion = useMemo(
    () => buildSearchSuggestion(trimmedQuery, results),
    [trimmedQuery, results],
  );

  const handleSelectSuggestion = useCallback((text: string) => {
    searchBarRef.current?.setText(text);
    setQuery(text);
    Keyboard.dismiss();
  }, []);

  const handlePressCategory = useCallback((category: SearchCategory) => {
    Keyboard.dismiss();
    router.push({
      pathname: '/search/category',
      params: { id: category.id, title: category.title },
    });
  }, []);

  const handlePressResult = useCallback((selected: YaniAnimeCard) => {
    Keyboard.dismiss();
    openAnimeDetail('search', {
      id: selected.anime_id,
      title: selected.title,
      poster: getBestPosterUrl(selected.poster),
    });
  }, []);

  useEffect(() => {
    if (results.length === 0) return;
    const urls = results
      .slice(0, 10)
      .map((r) => getBestPosterUrl(r.poster))
      .filter(Boolean);
    if (urls.length > 0) {
      void Image.prefetch(urls, 'memory-disk').catch(() => {});
    }
  }, [results]);

  // Show full-screen centered "Ничего не найдено" ONLY once keyboard is dismissed (exact Apple TV behavior)
  const showEmptyOverlay =
    isSearching &&
    !keyboardVisible &&
    !loading &&
    results.length === 0 &&
    finishedQuery === trimmedQuery;

  if (network.isOffline) {
    return (
      <View style={[styles.root, { backgroundColor: theme.background }]}>
        <EmptyState
          title={network.manualOfflineMode && network.isConnected ? 'Оффлайн-режим' : 'Нет подключения'}
          description="Поиск недоступен без интернета. Скачанные серии находятся во вкладке «Загрузки»."
          systemImage={network.manualOfflineMode && network.isConnected ? 'airplane' : 'wifi.slash'}
          actionLabel="Открыть загрузки"
          onAction={() => router.navigate('/downloads')}
        />
      </View>
    );
  }

  return (
    <>
      <Stack.SearchBar
        ref={searchBarRef}
        placement="stacked"
        hideWhenScrolling={false}
        hideNavigationBar
        obscureBackground={false}
        placeholder="Аниме и фильмы"
        autoCapitalize="none"
        onFocus={handleFocus}
        onChangeText={handleChangeText}
        onSearchButtonPress={handleSearchButtonPress}
        onCancelButtonPress={handleCancel}
      />

      <ScrollView
        alwaysBounceVertical
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentInsetAdjustmentBehavior="automatic"
        style={[styles.root, { backgroundColor: theme.background }]}
        contentContainerStyle={styles.scrollContent}>
        {isSearching ? (
          loading && !keyboardVisible ? null : results.length > 0 ? (
            <View style={styles.resultsList}>
              {suggestion ? (
                <SearchSuggestionRow
                  prefix={suggestion.prefix}
                  suffix={suggestion.suffix}
                  onPress={() => handleSelectSuggestion(suggestion.full)}
                />
              ) : null}
              {results.map((item) => (
                <SearchResultRow
                  key={item.anime_id}
                  item={item}
                  libraryItem={itemById[item.anime_id]}
                  onPress={handlePressResult}
                  onToggleWatchlist={toggleWatchlist}
                  onSelectList={setListStatus}
                  onToggleFav={toggleFav}
                  onRemoveFromLibrary={removeItem}
                />
              ))}
            </View>
          ) : keyboardVisible ? (
            <View style={styles.resultsList}>
              <SearchSuggestionRow
                prefix={trimmedQuery.toLowerCase()}
                suffix=""
                onPress={handleSearchButtonPress}
              />
            </View>
          ) : null
        ) : isSearchActive ? null : (
          <View style={styles.categoryGrid}>
            {SEARCH_CATEGORIES.map((category) => (
              <SearchCategoryTile
                key={category.id}
                category={category}
                cardWidth={cardWidth}
                cardHeight={cardHeight}
                backgroundColor={theme.backgroundElement}
                borderColor={theme.posterBorder}
                onPress={handlePressCategory}
              />
            ))}
          </View>
        )}
      </ScrollView>

      {/* Anchored directly to full-screen background center (identical to Library / Downloads / Profile) */}
      {isSearching && loading && !keyboardVisible ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.centeredOverlay]}>
          <NativeSpinner />
        </View>
      ) : showEmptyOverlay ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.centeredOverlay]}>
          <EmptyState
            title="Ничего не найдено"
            description={`По запросу «${trimmedQuery}» аниме не нашлось. Попробуйте другое название.`}
          />
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: Layout.screenGutter,
    paddingTop: 12,
    paddingBottom: 16,
  },
  categoryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: GRID_GAP,
  },
  categoryCard: {
    borderRadius: Radii.card,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'flex-end',
  },
  categoryLabel: {
    paddingHorizontal: 9,
    paddingBottom: 10,
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    letterSpacing: -0.35,
    color: '#FFFFFF',
    textShadowColor: 'rgba(0, 0, 0, 0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6,
  },
  resultsList: {
    marginTop: -4,
  },
  centeredOverlay: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Layout.screenGutter,
  },
  pressed: {
    opacity: 0.76,
  },
});
