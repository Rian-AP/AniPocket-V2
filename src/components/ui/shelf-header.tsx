import { SymbolView } from 'expo-symbols';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Layout } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type ShelfHeaderProps = {
  title: string;
  subtitle?: string;
  showChevron?: boolean;
  onPress?: () => void;
};

/**
 * Reusable Apple TV shelf section header ("Топ-10 аниме ›" + optional muted subtitle).
 */
export const ShelfHeader = memo(function ShelfHeader({
  title,
  subtitle,
  showChevron = true,
  onPress,
}: ShelfHeaderProps) {
  const theme = useTheme();

  const content = (
    <View style={styles.block}>
      <View style={styles.titleRow}>
        <ThemedText type="title3" style={styles.title}>
          {title}
        </ThemedText>
        {showChevron && (
          <SymbolView
            name="chevron.right"
            size={15}
            weight="semibold"
            tintColor={theme.textSecondary}
          />
        )}
      </View>
      {!!subtitle && (
        <ThemedText type="footnote" themeColor="textSecondary">
          {subtitle}
        </ThemedText>
      )}
    </View>
  );

  if (!onPress) return content;

  return (
    <Pressable onPress={onPress} style={({ pressed }) => pressed && styles.pressed}>
      {content}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  block: {
    paddingHorizontal: Layout.screenGutter,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  title: {
    fontSize: 21,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.7,
  },
});
