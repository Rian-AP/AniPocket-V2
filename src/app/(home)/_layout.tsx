import { Stack } from 'expo-router';
import { Platform } from 'react-native';

import { HomeHeaderTitle } from '@/components/ui/tab-header-title';
import { useTheme } from '@/hooks/use-theme';

export default function HomeStackLayout() {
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
      {/* Declared statically on frame 0 (matching TabStack & Search) so "Главная" never jumps on cold open */}
      <Stack.Screen
        name="index"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}>
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.View hidesSharedBackground>
            <HomeHeaderTitle />
          </Stack.Toolbar.View>
        </Stack.Toolbar>
      </Stack.Screen>
      <Stack.Screen
        name="top-100"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}
      />
      <Stack.Screen
        name="upcoming"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}
      />
      <Stack.Screen
        name="recent"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}
      />
      <Stack.Screen
        name="history"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}
      />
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
