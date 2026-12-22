import { Stack } from 'expo-router';

import { TabStack } from '@/components/tab-stack';
import { libraryScrollY } from '@/components/ui/tab-header-title';

export default function LibraryStackLayout() {
  return (
    <TabStack title="Медиатека" scrollY={libraryScrollY}>
      <Stack.Screen
        name="anime/[id]"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
          headerTransparent: true,
        }}
      />
    </TabStack>
  );
}
