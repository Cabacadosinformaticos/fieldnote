// Small sheet to nudge a mark's timestamp by ±1 s or ±5 s in review before saving.

import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { formatMarkOffset } from '@/diary/conversation';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

type NudgeOffsetSheetProps = {
  visible: boolean;
  offsetMs: number;
  onNudge: (deltaMs: number) => void;
  onClose: () => void;
};

const NUDGES: { seconds: number; deltaMs: number; later: boolean }[] = [
  { seconds: 5, deltaMs: -5_000, later: false },
  { seconds: 1, deltaMs: -1_000, later: false },
  { seconds: 1, deltaMs: 1_000, later: true },
  { seconds: 5, deltaMs: 5_000, later: true },
];

/** Centered card showing the mark's current time and four nudge buttons. */
export function NudgeOffsetSheet({
  visible,
  offsetMs,
  onNudge,
  onClose,
}: NudgeOffsetSheetProps) {
  return (
    <Modal
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
      visible={visible}
    >
      <View style={styles.overlay}>
        <Pressable
          accessibilityLabel={tt('note.close')}
          accessibilityRole="button"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <View accessibilityViewIsModal style={styles.card}>
          <Text style={styles.title}>{tt('conversation.nudgeTitle')}</Text>
          <Text style={styles.offset}>{formatMarkOffset(offsetMs)}</Text>
          <View style={styles.grid}>
            <View style={styles.gridRow}>
              {NUDGES.slice(0, 2).map((item) => (
                <Pressable
                  key={item.deltaMs}
                  accessibilityLabel={
                    item.later
                      ? tt('conversation.moveLater', { seconds: item.seconds })
                      : tt('conversation.moveEarlier', { seconds: item.seconds })
                  }
                  accessibilityRole="button"
                  onPress={() => onNudge(item.deltaMs)}
                  style={({ pressed }) => [styles.nudgeButton, pressed && styles.pressed]}
                >
                  <Text style={styles.nudgeLabel}>
                    {item.later
                      ? tt('conversation.nudgeLater', { seconds: item.seconds })
                      : tt('conversation.nudgeEarlier', { seconds: item.seconds })}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.gridRow}>
              {NUDGES.slice(2).map((item) => (
                <Pressable
                  key={item.deltaMs}
                  accessibilityLabel={
                    item.later
                      ? tt('conversation.moveLater', { seconds: item.seconds })
                      : tt('conversation.moveEarlier', { seconds: item.seconds })
                  }
                  accessibilityRole="button"
                  onPress={() => onNudge(item.deltaMs)}
                  style={({ pressed }) => [styles.nudgeButton, pressed && styles.pressed]}
                >
                  <Text style={styles.nudgeLabel}>
                    {item.later
                      ? tt('conversation.nudgeLater', { seconds: item.seconds })
                      : tt('conversation.nudgeEarlier', { seconds: item.seconds })}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
          >
            <Text style={styles.closeLabel}>{tt('note.close')}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.overlay,
  },
  card: {
    width: '100%',
    gap: spacing.md,
    borderRadius: radii.card,
    padding: spacing.xl,
    backgroundColor: colors.surface,
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.22,
    shadowRadius: 28,
    elevation: 8,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  offset: {
    fontFamily: fonts.mono,
    fontSize: 28,
    lineHeight: 34,
    textAlign: 'center',
    color: colors.primaryDark,
  },
  grid: {
    gap: spacing.sm,
  },
  gridRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  nudgeButton: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  nudgeLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  closeButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.primaryDark,
  },
  pressed: {
    opacity: 0.78,
  },
});
