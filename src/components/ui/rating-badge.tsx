import { SymbolView } from 'expo-symbols';
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';

type RatingBadgeProps = {
  rating?: number | null;
  votes?: number | null;
  size?: 'sm' | 'md';
};

function formatVotes(count: number): string {
  return count.toLocaleString('ru-RU');
}

/**
 * Unified Apple SF Symbol star rating badge used across Hero, shelves, cards, and detail screens.
 */
export const RatingBadge = memo(function RatingBadge({
  rating,
  votes,
  size = 'sm',
}: RatingBadgeProps) {
  const theme = useTheme();

  if (!rating || rating <= 0) return null;

  const isMd = size === 'md';
  const iconSize = isMd ? 13 : 11;
  const textType = isMd ? 'subheadline' : 'caption1';
  const color = theme.textSecondary;

  return (
    <View style={[styles.row, isMd && styles.rowMd]}>
      <SymbolView
        name="star.fill"
        size={iconSize}
        tintColor={color}
        style={styles.starIcon}
      />
      <ThemedText
        type={textType}
        tabularNums
        style={[styles.text, { color }, isMd && styles.textMd]}>
        {rating.toFixed(1)}
        {votes && votes > 0 ? ` · ${formatVotes(votes)} оценок` : ''}
      </ThemedText>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  rowMd: {
    gap: 5,
  },
  starIcon: {
    marginTop: -1,
  },
  text: {
    fontWeight: '400',
  },
  textMd: {
    fontWeight: '500',
  },
});
