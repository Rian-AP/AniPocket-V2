import { Stack } from 'expo-router';
import { Platform } from 'react-native';

import { TabHeaderTitle } from '@/components/ui/tab-header-title';
import { useTheme } from '@/hooks/use-theme';

export default function SearchStackLayout() {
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
      {/*
        Exact Apple TV Search header:
        - Empty `title` + `headerLargeTitleEnabled: false` prevents UIKit from ever collapsing
          into a mini centered "Поиск" on scroll or shifting vertically when focusing SearchBar.
        - Pinned left "Поиск" in `Stack.Toolbar` with `hidesSharedBackground` sits at the exact
          same top row as Apple TV without a Liquid Glass pill wrapper.
      */}
      <Stack.Screen
        name="index"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}>
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.View hidesSharedBackground>
            <TabHeaderTitle title="Поиск" />
          </Stack.Toolbar.View>
        </Stack.Toolbar>
      </Stack.Screen>
      <Stack.Screen name="category" options={{ title: '', headerLargeTitleEnabled: false }} />
      <Stack.Screen
        name="anime/[id]"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
          headerTransparent: true,
        }}
      />
    </Stack>
  );
}
