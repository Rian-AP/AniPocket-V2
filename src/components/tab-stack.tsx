import { Stack } from 'expo-router';
import type { ReactNode } from 'react';
import { Platform } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';

import { FadingHeaderTitle, TabHeaderTitle } from '@/components/ui/tab-header-title';
import { useTheme } from '@/hooks/use-theme';

type TabStackProps = {
  title: string;
  /** When passed, the Large Title fades smoothly on scroll (0..80pt) just like Home & Profile. */
  scrollY?: SharedValue<number>;
  children?: ReactNode;
};

/**
 * Unified Apple TV native UIKit Stack header shared across tabs:
 * - Identical `Stack.Toolbar placement="left"` + `hidesSharedBackground` Large Title position & size
 *   as Search ("Поиск") and Home ("Главная") — zero pixel shift when switching tabs.
 * - Empty `title` + `headerLargeTitleEnabled: false` prevents collapsing into a mini centered title
 *   or spawning a sticky top bar on scroll.
 */
export function TabStack({ title, scrollY, children }: TabStackProps) {
  const theme = useTheme();

  return (
    <Stack
      screenOptions={{
        headerTransparent: Platform.OS === 'ios',
        headerShadowVisible: false,
        headerLargeTitleShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
        headerTintColor: theme.tint,
        headerStyle: Platform.OS === 'ios' ? undefined : { backgroundColor: theme.background },
        headerTitleStyle: { color: theme.text },
        contentStyle: { backgroundColor: theme.background },
      }}>
      <Stack.Screen
        name="index"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}>
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.View hidesSharedBackground>
            {scrollY ? (
              <FadingHeaderTitle title={title} scrollY={scrollY} />
            ) : (
              <TabHeaderTitle title={title} />
            )}
          </Stack.Toolbar.View>
        </Stack.Toolbar>
      </Stack.Screen>
      {children}
    </Stack>
  );
}
