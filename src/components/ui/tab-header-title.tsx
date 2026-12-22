import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  makeMutable,
  type SharedValue,
  useAnimatedStyle,
} from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';

/**
 * Shared UI-thread scroll offsets so root tab `_layout.tsx` files can declare their
 * `Stack.Toolbar` statically on frame 0 (zero cold-start jump) while fading at 120fps on scroll.
 */
export const homeScrollY = makeMutable(0);
export const libraryScrollY = makeMutable(0);
export const downloadsScrollY = makeMutable(0);
export const profileScrollY = makeMutable(0);

type TabHeaderTitleProps = {
  title: string;
  withShadow?: boolean;
};

/**
 * Fixed-height (`41pt`) Large Title container for `Stack.Toolbar.View` so UIKit
 * never measures `(0, 0)` on the first cold frame before snapping into position.
 */
export const TabHeaderTitle = memo(function TabHeaderTitle({
  title,
  withShadow = false,
}: TabHeaderTitleProps) {
  return (
    <View style={styles.box}>
      <ThemedText type="largeTitle" style={[styles.text, withShadow && styles.shadow]}>
        {title}
      </ThemedText>
    </View>
  );
});

type FadingHeaderTitleProps = {
  title: string;
  scrollY: SharedValue<number>;
  withShadow?: boolean;
};

export const FadingHeaderTitle = memo(function FadingHeaderTitle({
  title,
  scrollY,
  withShadow = false,
}: FadingHeaderTitleProps) {
  const animatedStyle = useAnimatedStyle(() => {
    const opacity = interpolate(scrollY.value, [0, 80], [1, 0], Extrapolation.CLAMP);
    const translateY = interpolate(scrollY.value, [0, 80], [0, -14], Extrapolation.CLAMP);
    return { opacity, transform: [{ translateY }] };
  });

  return (
    <Animated.View pointerEvents="none" style={[styles.box, animatedStyle]}>
      <ThemedText type="largeTitle" style={[styles.text, withShadow && styles.shadow]}>
        {title}
      </ThemedText>
    </Animated.View>
  );
});

export const HomeHeaderTitle = memo(function HomeHeaderTitle() {
  return <FadingHeaderTitle title="Главная" scrollY={homeScrollY} withShadow />;
});

export const ProfileHeaderTitle = memo(function ProfileHeaderTitle() {
  return <FadingHeaderTitle title="Профиль" scrollY={profileScrollY} />;
});

const styles = StyleSheet.create({
  box: {
    height: 41,
    justifyContent: 'center',
  },
  text: {
    color: '#FFFFFF',
  },
  shadow: {
    textShadowColor: 'rgba(0, 0, 0, 0.32)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 8,
  },
});
