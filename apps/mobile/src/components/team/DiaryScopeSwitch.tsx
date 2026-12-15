// Extension-point segmented control for switching between personal notes and full team view.

import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { DiaryScope } from '@/diary';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

type DiaryScopeSwitchProps = {
  enabled?: boolean;
  scope: DiaryScope;
  onChange: (scope: DiaryScope) => void;
};

/** Renders the "O meu diário / Equipa" scope switch when enabled by feature flags. */
export function DiaryScopeSwitch({
  enabled = false,
  scope,
  onChange,
}: DiaryScopeSwitchProps) {
  if (!enabled) {
    return null;
  }

  const options: { key: DiaryScope; label: string }[] = [
    { key: 'mine', label: tt('diary.scope.mine') },
    { key: 'team', label: tt('diary.scope.team') },
  ];

  return (
    <View accessibilityRole="tablist" style={styles.track}>
      {options.map((option) => {
        const active = scope === option.key;
        return (
          <Pressable
            key={option.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(option.key)}
            style={({ pressed }) => [
              styles.segment,
              active && styles.segmentActive,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.label, active && styles.labelActive]}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    backgroundColor: colors.disabledBackground,
    borderRadius: radii.pill,
    padding: 3,
    gap: spacing.xs,
  },
  segment: {
    flex: 1,
    minHeight: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
  },
  segmentActive: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.divider,
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  labelActive: {
    color: colors.primaryDark,
  },
  pressed: {
    opacity: 0.75,
  },
});
