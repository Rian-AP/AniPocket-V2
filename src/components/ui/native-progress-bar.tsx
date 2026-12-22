import { Host, ProgressView } from '@expo/ui/swift-ui';
import { progressViewStyle } from '@expo/ui/swift-ui/modifiers';
import { memo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

type NativeProgressBarProps = {
  /** 0…1 */
  value: number;
  /**
   * `playback` — thin white capsule used on every episode / continue-watching card
   * (the reference look from the Home shelf).
   * `native` — SwiftUI linear `ProgressView` (used for active download rows).
   */
  variant?: 'playback' | 'native';
  /** Tint of the native variant. */
  color?: string;
};

export const NativeProgressBar = memo(function NativeProgressBar({
  value,
  variant = 'playback',
  color = '#FFFFFF',
}: NativeProgressBarProps) {
  if (variant === 'native' && Platform.OS === 'ios') {
    const clamped = Math.max(0.02, Math.min(1, value));
    return (
      <Host style={styles.nativeHost} colorScheme="dark" seedColor={color} ignoreSafeArea="all">
        <ProgressView value={clamped} modifiers={[progressViewStyle('linear')]} />
      </Host>
    );
  }

  return (
    <View style={styles.track}>
      <View
        style={[
          styles.fill,
          { width: `${Math.max(4, Math.min(100, Math.round(value * 100)))}%` },
        ]}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  track: {
    width: '100%',
    height: 3,
    borderRadius: 1.5,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    overflow: 'hidden',
    marginTop: 5,
  },
  fill: {
    height: '100%',
    borderRadius: 1.5,
    backgroundColor: '#FFFFFF',
  },
  nativeHost: {
    height: 10,
    width: '100%',
    marginVertical: 2,
  },
});
