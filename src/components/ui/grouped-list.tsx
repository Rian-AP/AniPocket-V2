import { SymbolView, type SFSymbol } from 'expo-symbols';
import { memo, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';

type GroupedSectionProps = {
  children: ReactNode;
  footer?: string;
};

/**
 * Apple iOS 27 `insetGrouped` rounded card container (`#1C1C1E`, `borderRadius: 26`)
 * with optional muted footnote below.
 */
export const GroupedSection = memo(function GroupedSection({
  children,
  footer,
}: GroupedSectionProps) {
  const theme = useTheme();

  return (
    <View style={styles.sectionWrap}>
      <View style={[styles.card, { backgroundColor: theme.backgroundElement }]}>
        {children}
      </View>
      {!!footer && (
        <ThemedText type="footnote" themeColor="textSecondary" style={styles.footer}>
          {footer}
        </ThemedText>
      )}
    </View>
  );
});

type GroupedRowProps = {
  title: string;
  subtitle?: string;
  icon?: SFSymbol;
  iconColor?: string;
  /** `'default'` = white text, `'accent'` = Apple Blue `#0A84FF`, `'destructive'` = Apple Red `#FF453A` */
  tone?: 'default' | 'accent' | 'destructive';
  showChevron?: boolean;
  rightElement?: ReactNode;
  isLast?: boolean;
  onPress?: () => void;
};

export const GroupedRow = memo(function GroupedRow({
  title,
  subtitle,
  icon,
  iconColor,
  tone = 'default',
  showChevron = false,
  rightElement,
  isLast = false,
  onPress,
}: GroupedRowProps) {
  const theme = useTheme();

  const titleColor =
    tone === 'accent'
      ? theme.tint
      : tone === 'destructive'
        ? '#FF453A'
        : theme.text;

  const resolvedIconColor = iconColor ?? (tone === 'accent' ? theme.tint : theme.textSecondary);
  const separatorInset = icon ? 56 : 18;

  const content = (
    <View style={styles.rowOuter}>
      <View style={styles.rowInner}>
        {icon ? (
          <View style={styles.iconSlot}>
            <SymbolView
              name={icon}
              size={22}
              weight="regular"
              tintColor={resolvedIconColor}
            />
          </View>
        ) : null}

        <View style={styles.textCol}>
          <ThemedText numberOfLines={1} style={[styles.rowTitle, { color: titleColor }]}>
            {title}
          </ThemedText>
          {!!subtitle && (
            <ThemedText
              type="footnote"
              numberOfLines={1}
              themeColor="textSecondary"
              style={styles.rowSubtitle}>
              {subtitle}
            </ThemedText>
          )}
        </View>

        {rightElement ? <View style={styles.rightSlot}>{rightElement}</View> : null}
        {showChevron ? (
          <SymbolView
            name="chevron.right"
            size={13}
            weight="semibold"
            tintColor={theme.textTertiary}
          />
        ) : null}
      </View>

      {!isLast && (
        <View
          style={[
            styles.separator,
            { marginLeft: separatorInset },
          ]}
        />
      )}
    </View>
  );

  if (!onPress) return content;

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => pressed && styles.rowPressed}>
      {content}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  sectionWrap: {
    width: '100%',
  },
  card: {
    borderRadius: 26,
    overflow: 'hidden',
  },
  footer: {
    marginTop: 8,
    paddingHorizontal: 18,
    lineHeight: 18,
  },
  rowOuter: {
    width: '100%',
  },
  rowInner: {
    minHeight: 54,
    paddingHorizontal: 18,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  rowPressed: {
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  iconSlot: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCol: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '400',
    letterSpacing: -0.35,
  },
  rowSubtitle: {
    lineHeight: 17,
  },
  rightSlot: {
    marginLeft: 8,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(84, 84, 88, 0.48)',
  },
});
