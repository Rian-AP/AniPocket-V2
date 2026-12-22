import { SymbolView } from 'expo-symbols';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { getBestPosterUrl, prefetchAnimePage, type YaniAnimeCard } from '@/api/yani';
import { ThemedText } from '@/components/themed-text';
import { PosterImage } from '@/components/ui/poster-image';
import { RatingBadge } from '@/components/ui/rating-badge';
import { useTheme } from '@/hooks/use-theme';

type TopChartRowProps = {
  item: YaniAnimeCard;
  rank: number;
  onPress?: (item: YaniAnimeCard) => void;
};

/**
 * Apple TV / Apple Music ranked chart row for "Топ-100 аниме":
 * - Fixed-width bold tabular rank (`1..100`) so every poster aligns in a straight vertical column
 * - 2:3 PosterImage (`54×81`) + 2-line title + "Тип · Жанр · Год" + unified RatingBadge
 */
export const TopChartRow = memo(function TopChartRow({
  item,
  rank,
  onPress,
}: TopChartRowProps) {
  const theme = useTheme();
  const metaParts = [
    item.type?.name || item.type?.shortname,
    item.genres?.[0]?.title,
    item.year > 0 ? String(item.year) : undefined,
  ].filter(Boolean);

  return (
    <Pressable
      onPressIn={() => prefetchAnimePage(item.anime_id)}
      onPress={() => onPress?.(item)}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
      <View style={styles.rankCol}>
        <ThemedText
          tabularNums
          style={[styles.rankText, rank >= 100 && styles.rankTextTriple]}>
          {rank}
        </ThemedText>
      </View>

      <PosterImage
        uri={getBestPosterUrl(item.poster)}
        width={54}
        height={81}
        borderRadius={9}
      />

      <View style={styles.infoCol}>
        <View style={styles.textWrap}>
          <ThemedText numberOfLines={2} style={styles.title}>
            {item.title}
          </ThemedText>

          {metaParts.length > 0 && (
            <ThemedText
              type="footnote"
              tabularNums
              numberOfLines={1}
              themeColor="textSecondary">
              {metaParts.join(' · ')}
            </ThemedText>
          )}

          <RatingBadge rating={item.rating?.average} votes={item.rating?.counters} size="sm" />
        </View>

        <SymbolView
          name="chevron.right"
          size={13}
          weight="semibold"
          tintColor={theme.textTertiary}
        />
      </View>
    </Pressable>
  );
});

export const TOP_CHART_ROW_HEIGHT = 104;

const styles = StyleSheet.create({
  row: {
    height: TOP_CHART_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowPressed: {
    opacity: 0.72,
  },
  rankCol: {
    width: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankText: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: '800',
    letterSpacing: -0.6,
    color: 'rgba(255, 255, 255, 0.92)',
  },
  rankTextTriple: {
    fontSize: 18,
    letterSpacing: -0.8,
  },
  infoCol: {
    flex: 1,
    height: TOP_CHART_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(84, 84, 88, 0.42)',
  },
  textWrap: {
    flex: 1,
    gap: 4,
  },
  title: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '600',
    letterSpacing: -0.2,
    color: '#FFFFFF',
  },
});
