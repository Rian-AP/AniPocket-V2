import { Button, Host } from '@expo/ui/swift-ui';
import { buttonStyle, controlSize } from '@expo/ui/swift-ui/modifiers';
import { SymbolView, type SFSymbol } from 'expo-symbols';
import { memo } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';

type EmptyStateProps = {
  title: string;
  description: string;
  systemImage?: SFSymbol;
  actionLabel?: string;
  onAction?: () => void;
};

/**
 * Pixel-matched Apple TV empty state:
 * - 21pt bold white heading + 14pt secondary description (12pt gap, 2-line width)
 * - Optically centered with native SwiftUI Liquid Glass action button when provided
 */
export const EmptyState = memo(function EmptyState({
  title,
  description,
  systemImage,
  actionLabel,
  onAction,
}: EmptyStateProps) {
  const theme = useTheme();

  return (
    <View style={styles.container}>
      {systemImage ? (
        <SymbolView
          name={systemImage}
          size={36}
          weight="medium"
          tintColor={theme.textSecondary}
          style={styles.icon}
        />
      ) : null}

      <ThemedText style={styles.title}>{title}</ThemedText>
      <ThemedText themeColor="textSecondary" style={styles.description}>
        {description}
      </ThemedText>

      {actionLabel && onAction ? (
        <View style={styles.actionWrap}>
          {Platform.OS === 'ios' ? (
            <Host matchContents colorScheme="dark" seedColor={theme.tint}>
              <Button
                label={actionLabel}
                onPress={onAction}
                modifiers={[buttonStyle('glass'), controlSize('large')]}
              />
            </Host>
          ) : (
            <Pressable onPress={onAction} style={styles.fallbackBtn}>
              <ThemedText type="headline" style={{ color: theme.tint }}>
                {actionLabel}
              </ThemedText>
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  icon: {
    marginBottom: 14,
  },
  title: {
    fontSize: 21,
    lineHeight: 26,
    fontWeight: '700',
    letterSpacing: -0.25,
    textAlign: 'center',
    color: '#FFFFFF',
  },
  description: {
    marginTop: 12,
    maxWidth: 336,
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '400',
    letterSpacing: -0.1,
    textAlign: 'center',
  },
  actionWrap: {
    marginTop: 20,
  },
  fallbackBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
});
