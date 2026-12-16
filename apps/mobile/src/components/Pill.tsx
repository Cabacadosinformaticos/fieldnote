// Compact status/badge pill used in headers and study cards.

import type { PropsWithChildren, ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors, fonts, radii } from '@/theme';

type PillProps = PropsWithChildren<{
  tone?: 'neutral' | 'primary' | 'onDark' | 'success';
  icon?: ReactNode;
}>;

// Colour pairs per surface context; onDark matches the semi-transparent scanner pill.
const toneStyles = {
  neutral: {
    backgroundColor: colors.surface,
    color: colors.textMuted,
  },
  primary: {
    backgroundColor: colors.primarySoft,
    color: colors.primary,
  },
  onDark: {
    backgroundColor: colors.scanPill,
    color: colors.white,
  },
  success: {
    backgroundColor: colors.successBackground,
    color: colors.successText,
  },
} as const;

/** Displays an optional leading icon and short label inside a rounded pill. */
export function Pill({ children, tone = 'neutral', icon }: PillProps) {
  const palette = toneStyles[tone];

  return (
    <View style={[styles.pill, { backgroundColor: palette.backgroundColor }]}>
      {icon}
      <Text
        ellipsizeMode="tail"
        numberOfLines={1}
        style={[styles.label, { color: palette.color }]}
      >
        {children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    height: 40,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'center',
    borderRadius: radii.pill,
    paddingHorizontal: 14,
  },
  label: {
    flexShrink: 1,
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 19,
  },
});
