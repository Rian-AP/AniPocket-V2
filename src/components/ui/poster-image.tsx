import { Image, type ImageContentPosition } from 'expo-image';
import { memo, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Radii } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type PosterImageProps = {
  uri: string;
  width: number;
  height: number;
  borderRadius?: number;
  contentPosition?: ImageContentPosition;
  priority?: 'low' | 'normal' | 'high';
  transition?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
};

/**
 * Unified rounded poster frame with hairline border, dark placeholder surface, and memory-disk caching.
 */
export const PosterImage = memo(function PosterImage({
  uri,
  width,
  height,
  borderRadius = Radii.card,
  contentPosition = 'center',
  priority = 'normal',
  transition = 0,
  style,
  children,
}: PosterImageProps) {
  const theme = useTheme();

  return (
    <View
      style={[
        styles.frame,
        {
          width,
          height,
          borderRadius,
          backgroundColor: theme.backgroundElement,
          borderColor: theme.posterBorder,
        },
        style,
      ]}>
      <Image
        source={uri ? { uri } : undefined}
        recyclingKey={uri || undefined}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        contentPosition={contentPosition}
        priority={priority}
        allowDownscaling
        transition={transition}
        cachePolicy="memory-disk"
      />
      {children}
    </View>
  );
});

const styles = StyleSheet.create({
  frame: {
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
});
