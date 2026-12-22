import { Host, ProgressView } from '@expo/ui/swift-ui';
import { memo } from 'react';
import { ActivityIndicator, Platform } from 'react-native';

import { useTheme } from '@/hooks/use-theme';

/**
 * Native Apple SwiftUI `ProgressView` spinner on iOS (with ActivityIndicator fallback on web/Android).
 */
export const NativeSpinner = memo(function NativeSpinner() {
  const theme = useTheme();

  if (Platform.OS === 'ios') {
    return (
      <Host matchContents colorScheme="dark">
        <ProgressView />
      </Host>
    );
  }

  return <ActivityIndicator color={theme.textSecondary} />;
});
