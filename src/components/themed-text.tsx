import { Platform, StyleSheet, Text, type TextProps } from 'react-native';

import { Fonts, ThemeColor, Typography, type TypographyVariant } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type LegacyTextType =
  | 'default'
  | 'title'
  | 'small'
  | 'smallBold'
  | 'subtitle'
  | 'link'
  | 'linkPrimary'
  | 'code';

export type ThemedTextProps = TextProps & {
  type?: TypographyVariant | LegacyTextType;
  themeColor?: ThemeColor;
  /** Use tabular (monospaced) digits for ratings, episode counts, and playback timecodes. */
  tabularNums?: boolean;
};

export function ThemedText({
  style,
  type = 'body',
  themeColor,
  tabularNums = false,
  ...rest
}: ThemedTextProps) {
  const theme = useTheme();
  const isLinkPrimary = type === 'linkPrimary';

  return (
    <Text
      style={[
        { color: isLinkPrimary ? theme.tint : theme[themeColor ?? 'text'] },
        styles[type],
        tabularNums && styles.tabularNums,
        style,
      ]}
      {...rest}
    />
  );
}

const styles = StyleSheet.create({
  // Apple TV / iOS HIG SF Pro scale
  ...Typography,

  // Legacy aliases mapped cleanly onto Apple HIG scale
  default: Typography.body,
  title: Typography.largeTitle,
  subtitle: Typography.title2,
  small: Typography.footnote,
  smallBold: {
    ...Typography.footnote,
    fontWeight: '600',
  },
  link: {
    ...Typography.subheadline,
    lineHeight: 22,
  },
  linkPrimary: {
    ...Typography.subheadline,
    lineHeight: 22,
    fontWeight: '600',
  },
  code: {
    fontFamily: Fonts.mono,
    fontWeight: Platform.select({ android: '700' }) ?? '500',
    fontSize: 12,
    lineHeight: 16,
  },
  tabularNums: {
    fontVariant: ['tabular-nums'],
  },
});
