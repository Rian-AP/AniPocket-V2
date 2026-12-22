import { Stack } from 'expo-router';

import { TabStack } from '@/components/tab-stack';
import { downloadsScrollY } from '@/components/ui/tab-header-title';

export default function DownloadsStackLayout() {
  return (
    <TabStack title="Загрузки" scrollY={downloadsScrollY}>
      <Stack.Screen
        name="[id]"
        options={{
          title: '',
          headerLargeTitleEnabled: false,
        }}
      />
    </TabStack>
  );
}
