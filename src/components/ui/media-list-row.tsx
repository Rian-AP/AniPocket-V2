import { SymbolView, type SFSymbol } from 'expo-symbols';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { PosterImage } from '@/components/ui/poster-image';
import { useTheme } from '@/hooks/use-theme';

type MediaListRowProps = {
  posterUri: string;
  title: string;
  primaryMeta?: string;
  primaryMetaIcon?: SFSymbol;
  secondaryMeta?: string;
  onPressIn?: () => void;
  onPress?: () => void;
};

/**
 * Unified Apple TV unranked list row (matching `TopChartRow` poster/typography/divider rhythm
 * without rank numbers) for "Ближайшие серии" and "Последнее добавленное".
 */
export const MediaListRow = memo(function MediaListRow({
  posterUri,
  title,
  primaryMeta,
  primaryMetaIcon,
  secondaryMeta,
  onPressIn,
  onPress,
}: MediaListRowProps) {
  const theme = useTheme();

  return (
    <Pressable
      onPressIn={onPressIn}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
      <PosterImage uri={posterUri} width={54} height={81} borderRadius={9} />

      <View style={styles.infoCol}>
        <View style={styles.textWrap}>
          <ThemedText numberOfLines={2} style={styles.title}>
            {title}
          </ThemedText>

          {!!primaryMeta && (
            <View style={styles.metaRow}>
              {primaryMetaIcon ? (
                <SymbolView
                  name={primaryMetaIcon}
                  size={11}
                  weight="semibold"
                  tintColor="rgba(235, 235, 245, 0.8)"
                />
              ) : null}
              <ThemedText
                type="footnote"
                tabularNums
                numberOfLines={1}
                style={styles.primaryMetaText}>
                {primaryMeta}
              </ThemedText>
            </View>
          )}

          {!!secondaryMeta && (
            <ThemedText
              type="caption1"
              tabularNums
              numberOfLines={1}
              themeColor="textSecondary">
              {secondaryMeta}
            </ThemedText>
          )}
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

export const MEDIA_LIST_ROW_HEIGHT = 104;

const styles = StyleSheet.create({
  row: {
    height: MEDIA_LIST_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  rowPressed: {
    opacity: 0.72,
  },
  infoCol: {
    flex: 1,
    height: MEDIA_LIST_ROW_HEIGHT,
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
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  primaryMetaText: {
    color: 'rgba(235, 235, 245, 0.82)',
    flexShrink: 1,
  },
});
