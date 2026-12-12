// Bottom-aligned confirmation modal sheet with primary, danger, or dark confirm tone.

import type { ReactNode } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { colors, fonts, radii, spacing } from '@/theme';

type ConfirmTone = 'primary' | 'danger' | 'dark';

// Confirm button fill colours mapped by action severity.
const tones: Record<ConfirmTone, string> = {
  primary: colors.primary,
  danger: '#9B1C1C',
  dark: '#1B2436',
};

type ConfirmSheetProps = {
  body?: string;
  cancelLabel?: string;
  children?: ReactNode;
  confirmLabel: string;
  disabled?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  title: string;
  tone?: ConfirmTone;
  visible: boolean;
};

/** Modal confirmation sheet used for destructive or leave-confirmation prompts. */
export function ConfirmSheet({
  body,
  cancelLabel,
  children,
  confirmLabel,
  disabled = false,
  error = null,
  onCancel,
  onConfirm,
  title,
  tone = 'primary',
  visible,
}: ConfirmSheetProps) {
  return (
    <Modal
      animationType="fade"
      onRequestClose={onCancel}
      statusBarTranslucent
      transparent
      visible={visible}
    >
      <View style={styles.overlay}>
        <Pressable
          accessibilityLabel={cancelLabel ?? confirmLabel}
          accessibilityRole="button"
          onPress={onCancel}
          style={StyleSheet.absoluteFill}
        />
        <View accessibilityViewIsModal style={styles.card}>
          <Text style={styles.title}>{title}</Text>
          {body ? <Text style={styles.body}>{body}</Text> : null}
          {children}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={onConfirm}
              style={({ pressed }) => [
                styles.confirm,
                { backgroundColor: tones[tone] },
                disabled && styles.disabled,
                pressed && !disabled && styles.pressed,
              ]}
            >
              <Text style={styles.confirmLabel}>{confirmLabel}</Text>
            </Pressable>
            {cancelLabel ? (
              <Pressable
                accessibilityRole="button"
                disabled={disabled}
                onPress={onCancel}
                style={({ pressed }) => [
                  styles.cancel,
                  pressed && !disabled && styles.pressed,
                ]}
              >
                <Text style={styles.cancelLabel}>{cancelLabel}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // fundo escuro meio transparente para destacar o cartão
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
    backgroundColor: 'rgba(19, 26, 42, 0.55)',
  },
  card: {
    gap: spacing.md,
    borderRadius: radii.card,
    paddingTop: spacing.xxl,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xl,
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
  error: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  actions: {
    gap: 10,
    marginTop: spacing.sm,
  },
  confirm: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.xl,
    paddingHorizontal: spacing.md,
  },
  confirmLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    textAlign: 'center',
    color: colors.white,
  },
  cancel: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
  },
  cancelLabel: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  disabled: {
    opacity: 0.6,
  },
  pressed: {
    opacity: 0.82,
  },
});
