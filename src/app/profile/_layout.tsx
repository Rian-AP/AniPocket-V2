import { Stack } from 'expo-router';

import { TabStack } from '@/components/tab-stack';
import { profileScrollY } from '@/components/ui/tab-header-title';

export default function ProfileStackLayout() {
  return (
    <TabStack title="Профиль" scrollY={profileScrollY}>
      <Stack.Screen
        name="login"
        options={{
          presentation: 'modal',
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="register"
        options={{
          presentation: 'modal',
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="oauth"
        options={{
          presentation: 'modal',
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="account"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}
      />
      <Stack.Screen
        name="settings"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}
      />
      <Stack.Screen
        name="privacy"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}
      />
    </TabStack>
  );
}
