import { memo } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  type SharedValue,
  useAnimatedStyle,
} from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';

type FadingScrollTitleProps = {
  title: string;
  subtitle?: string;
  scrollY: SharedValue<number>;
};

/**
 * In-flow Large Title for pushed screens that smoothly fades out (`0..56pt`) before
 * reaching the transparent native iOS `<` back button (120fps GPU opacity, zero overlap).
 */
export const FadingScrollTitle = memo(function FadingScrollTitle({
  title,
  subtitle,
  scrollY,
}: FadingScrollTitleProps) {
  const animatedStyle = useAnimatedStyle(() => {
    const opacity = interpolate(scrollY.value, [0, 56], [1, 0], Extrapolation.CLAMP);
    return { opacity };
  });

  return (
    <Animated.View style={[styles.block, animatedStyle]}>
      <ThemedText
        type="largeTitle"
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.75}>
        {title}
      </ThemedText>
      {!!subtitle && (
        <ThemedText type="subheadline" themeColor="textSecondary">
          {subtitle}
        </ThemedText>
      )}
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  block: {
    gap: 4,
    marginBottom: 14,
  },
});
