import { GlassView } from 'expo-glass-effect';
import { SymbolView, type SFSymbol } from 'expo-symbols';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { prefetchAnimePage } from '@/api/yani';
import { ThemedText } from '@/components/themed-text';
import { AnimeCardContextMenu } from '@/components/ui/anime-card-context-menu';
import { PosterImage } from '@/components/ui/poster-image';
import { Layout } from '@/constants/theme';
import type { LibraryAnimeInput } from '@/utils/library-store';

const BADGE_SCRIM_GRADIENT =
  'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.62) 100%)';

type MediaShelfCardProps = {
  animeId: number;
  animeUrl?: string;
  posterUri: string;
  title: string;
  subtitle?: string;
  badgeText?: string;
  badgeIcon?: SFSymbol;
  isInWatchlist?: boolean;
  onToggleWatchlist?: (item: LibraryAnimeInput) => void;
  onPress?: () => void;
};

/**
 * Reusable Apple TV vertical poster card using the unified app-wide poster size
 * (`Layout.posterCardWidth × Layout.posterCardHeight`), native iOS Liquid Glass badge,
 * and aligned bottom metadata block.
 */
export const MediaShelfCard = memo(function MediaShelfCard({
  animeId,
  animeUrl,
  posterUri,
  title,
  subtitle,
  badgeText,
  badgeIcon,
  isInWatchlist,
  onToggleWatchlist,
  onPress,
}: MediaShelfCardProps) {
  const previewSubtitle = [badgeText, subtitle].filter(Boolean).join(' · ');

  return (
    <View style={styles.card}>
      <AnimeCardContextMenu
        animeId={animeId}
        animeUrl={animeUrl}
        title={title}
        subtitle={previewSubtitle}
        posterUri={posterUri}
        isInWatchlist={isInWatchlist}
        onOpen={onPress}
        onToggleWatchlist={() =>
          onToggleWatchlist?.({
            anime_id: animeId,
            anime_url: animeUrl,
            title,
            posterUri,
          })
        }>
        <PosterImage
          uri={posterUri}
          width={Layout.posterCardWidth}
          height={Layout.posterCardHeight}>
          {!!badgeText && (
            <>
              <View
                pointerEvents="none"
                style={[styles.bottomScrim, { backgroundImage: BADGE_SCRIM_GRADIENT }]}
              />
              <GlassView
                glassEffectStyle="regular"
                colorScheme="dark"
                tintColor="rgba(20, 20, 24, 0.35)"
                style={styles.badge}>
                {badgeIcon && (
                  <SymbolView
                    name={badgeIcon}
                    size={10}
                    weight="semibold"
                    tintColor="rgba(255, 255, 255, 0.94)"
                  />
                )}
                <ThemedText type="caption2" tabularNums numberOfLines={1} style={styles.badgeText}>
                  {badgeText}
                </ThemedText>
              </GlassView>
            </>
          )}
        </PosterImage>
      </AnimeCardContextMenu>

      <Pressable
        onPressIn={() => prefetchAnimePage(animeId)}
        onPress={onPress}
        style={({ pressed }) => [styles.metaCol, pressed && styles.cardPressed]}>
        <ThemedText type="subheadline" numberOfLines={2} style={styles.title}>
          {title}
        </ThemedText>
        {!!subtitle && (
          <ThemedText
            type="caption1"
            tabularNums
            numberOfLines={1}
            themeColor="textSecondary">
            {subtitle}
          </ThemedText>
        )}
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    width: Layout.posterCardWidth,
    gap: 9,
  },
  cardPressed: {
    opacity: 0.78,
  },
  bottomScrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 62,
  },
  badge: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    maxWidth: Layout.posterCardWidth - 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    overflow: 'hidden',
  },
  badgeText: {
    color: '#FFFFFF',
    fontWeight: '600',
    flexShrink: 1,
  },
  metaCol: {
    gap: 3,
  },
  title: {
    fontWeight: '600',
    lineHeight: 18,
  },
});
