// Segmented step bar and position helpers for the multi-screen study join flow.

import { StyleSheet, Text, View } from 'react-native';

import { tj } from '@/i18n/tj';
import { colors, fonts } from '@/theme';

export type JoinStep = 'consent' | 'questions' | 'availability' | 'notifications';

/**
 * Ordered steps of the join flow after the invitation card.
 * Studies without screening questions skip the questions screen (FR-109).
 *
 * // Examples:
 * // joinSteps(true) -> ['consent', 'questions', 'availability', 'notifications']
 * // joinSteps(false) -> ['consent', 'availability', 'notifications']
 */
export function joinSteps(hasQuestions: boolean): readonly JoinStep[] {
  return hasQuestions
    ? ['consent', 'questions', 'availability', 'notifications']
    : ['consent', 'availability', 'notifications'];
}

/**
 * 1-based step index and total count for a step in the join flow.
 *
 * // Examples:
 * // joinStepPosition('consent', true) -> { step: 1, total: 4 }
 * // joinStepPosition('questions', true) -> { step: 2, total: 4 }
 * // joinStepPosition('availability', false) -> { step: 2, total: 3 }
 * // joinStepPosition('notifications', false) -> { step: 3, total: 3 }
 */
export function joinStepPosition(
  step: JoinStep,
  hasQuestions: boolean,
): { step: number; total: number } {
  const steps = joinSteps(hasQuestions);
  const index = steps.indexOf(step);
  return {
    step: index === -1 ? 1 : index + 1,
    total: steps.length,
  };
}

type StepProgressProps = {
  filled: number;
  total?: number;
  label: string;
};

/** Renders the horizontal progress bars and "Passo X de Y" label at the top of join screens. */
export function StepProgress({ filled, total = 4, label }: StepProgressProps) {
  return (
    <View style={styles.container}>
      <View
        accessibilityLabel={tj('step.accessibility', { step: filled, total })}
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: total, now: filled }}
        style={styles.bars}
      >
        {Array.from({ length: total }, (_, index) => (
          <View
            key={index}
            style={[styles.bar, index < filled && styles.barFilled]}
          />
        ))}
      </View>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 8,
  },
  bars: {
    flexDirection: 'row',
    gap: 6,
  },
  bar: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
  },
  barFilled: {
    backgroundColor: colors.primary,
  },
  label: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
});
