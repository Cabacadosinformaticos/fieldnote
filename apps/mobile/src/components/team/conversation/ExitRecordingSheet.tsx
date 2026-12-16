// Three-way exit sheet shown when leaving a conversation that has unsaved recording or marks.

import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fonts, radii, spacing } from '@/theme';

type ExitRecordingSheetProps = {
  visible: boolean;
  title: string;
  body: string;
  continueLabel: string;
  finishAndSaveLabel: string;
  discardLabel: string;
  busy?: boolean;
  onContinue: () => void;
  onFinishAndSave: () => void;
  onDiscard: () => void;
};

/** Bottom sheet ordering the safe choices: keep recording, finish and save, or discard. */
export function ExitRecordingSheet({
  visible,
  title,
  body,
  continueLabel,
  finishAndSaveLabel,
  discardLabel,
  busy = false,
  onContinue,
  onFinishAndSave,
  onDiscard,
}: ExitRecordingSheetProps) {
  return (
    <Modal
      animationType="fade"
      onRequestClose={onContinue}
      statusBarTranslucent
      transparent
      visible={visible}
    >
      <View style={styles.overlay}>
        <Pressable
          accessibilityLabel={continueLabel}
          accessibilityRole="button"
          onPress={onContinue}
          style={StyleSheet.absoluteFill}
        />
        <View accessibilityViewIsModal style={styles.card}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.body}>{body}</Text>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={onContinue}
              style={({ pressed }) => [
                styles.primary,
                busy && styles.disabled,
                pressed && !busy && styles.pressed,
              ]}
            >
              <Text style={styles.primaryLabel}>{continueLabel}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={onFinishAndSave}
              style={({ pressed }) => [
                styles.secondary,
                busy && styles.disabled,
                pressed && !busy && styles.pressed,
              ]}
            >
              <Text style={styles.secondaryLabel}>{finishAndSaveLabel}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={onDiscard}
              style={({ pressed }) => [
                styles.discard,
                busy && styles.disabled,
                pressed && !busy && styles.pressed,
              ]}
            >
              <Text style={styles.discardLabel}>{discardLabel}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
    backgroundColor: colors.overlay,
  },
  card: {
    gap: spacing.sm,
    borderRadius: radii.card,
    paddingTop: spacing.xxl,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.lg,
    backgroundColor: colors.surface,
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.22,
    shadowRadius: 28,
    elevation: 8,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 20,
    lineHeight: 26,
    color: colors.text,
  },
  body: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  actions: {
    gap: 10,
    marginTop: spacing.sm,
  },
  primary: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.xl,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.primary,
  },
  primaryLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    textAlign: 'center',
    color: colors.white,
  },
  secondary: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.xl,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.surface,
  },
  secondaryLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    textAlign: 'center',
    color: colors.text,
  },
  discard: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  discardLabel: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 20,
    textAlign: 'center',
    color: '#9B1C1C',
  },
  disabled: {
    opacity: 0.55,
  },
  pressed: {
    opacity: 0.82,
  },
});
