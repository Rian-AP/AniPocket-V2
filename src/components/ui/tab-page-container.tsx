import { StatusBar } from 'expo-status-bar';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  type SharedValue,
  useAnimatedScrollHandler,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState } from '@/components/ui/empty-state';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type TabPageContainerProps = {
  title?: string;
  /** Shared UI-thread scrollY driving the TabStack's 120fps fading header on scroll. */
  scrollY?: SharedValue<number>;
  /**
   * Renders a static full-screen `#000000` background with `EmptyState` anchored directly
   * to the screen center (no dynamic safe-area padding -> zero jump on cold open).
   */
  emptyState?: {
    title: string;
    description: string;
  };
  children?: ReactNode;
};

export function TabPageContainer({ scrollY, emptyState, children }: TabPageContainerProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const onVerticalScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      if (scrollY) {
        scrollY.value = event.contentOffset.y;
      }
    },
  });

  if (emptyState) {
    return (
      <View style={[styles.root, styles.staticContainer, { backgroundColor: theme.background }]}>
        <StatusBar style="light" />
        <EmptyState title={emptyState.title} description={emptyState.description} />
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />
      <Animated.ScrollView
        alwaysBounceVertical
        onScroll={onVerticalScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[
          styles.scrollContainer,
          {
            paddingTop: insets.top + 58,
            paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
          },
        ]}>
        <View style={styles.body}>{children}</View>
      </Animated.ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  staticContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Layout.screenGutter,
  },
  scrollContainer: {
    flexGrow: 1,
    paddingHorizontal: Layout.screenGutter,
  },
  body: {
    flex: 1,
    gap: Spacing.two,
  },
});
