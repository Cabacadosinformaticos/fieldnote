// Timeline mark row with tinted time badge and inline edit/delete actions.

import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatMarkOffset } from '@/diary/conversation';
import { tt } from '@/i18n/tt';
import type { DiaryMark } from '@/diary/types';
import { colors, fonts, radii, spacing } from '@/theme';

type MarkRowProps = {
  mark: DiaryMark;
  active?: boolean;
  onEdit?: () => void;
  onDelete?: () => void;
  /** When set, tapping the time badge opens the nudge sheet (review state). */
  onTimePress?: () => void;
  /** When set, tapping the text seeks the preview player to this mark. */
  onSeek?: () => void;
};

/** One mark in the recording timeline or review list. */
export function MarkRow({
  mark,
  active = false,
  onEdit,
  onDelete,
  onTimePress,
  onSeek,
}: MarkRowProps) {
  const timeLabel = formatMarkOffset(mark.offset_ms);

  return (
    <View style={[styles.row, active && styles.rowActive]}>
      {onTimePress ? (
        <Pressable
          accessibilityLabel={`${tt('conversation.nudgeTitle')} ${timeLabel}`}
          accessibilityRole="button"
          hitSlop={6}
          onPress={onTimePress}
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <View style={[styles.badge, active && styles.badgeActive]}>
            <Text style={[styles.timeText, active && styles.timeTextActive]}>
              {timeLabel}
            </Text>
          </View>
        </Pressable>
      ) : (
        <View style={[styles.badge, active && styles.badgeActive]}>
          <Text style={[styles.timeText, active && styles.timeTextActive]}>
            {timeLabel}
          </Text>
        </View>
      )}

      {onSeek ? (
        <Pressable
          accessibilityRole="button"
          onPress={onSeek}
          style={({ pressed }) => [styles.textArea, pressed && styles.pressed]}
        >
          <Text style={[styles.text, active && styles.textActive]}>
            {mark.text}
          </Text>
        </Pressable>
      ) : (
        <Text style={[styles.text, active && styles.textActive]}>{mark.text}</Text>
      )}

      {onEdit ? (
        <Pressable
          accessibilityLabel={tt('conversation.editMarkLabel')}
          accessibilityRole="button"
          hitSlop={4}
          onPress={onEdit}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
        >
          <Ionicons name="pencil-outline" size={17} color={colors.textMuted} />
        </Pressable>
      ) : null}

      {onDelete ? (
        <Pressable
          accessibilityLabel={tt('conversation.deleteMarkLabel')}
          accessibilityRole="button"
          hitSlop={4}
          onPress={onDelete}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
        >
          <Ionicons name="trash-outline" size={17} color="#9B1C1C" />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.sm,
    paddingRight: spacing.xs,
  },
  rowActive: {
    borderColor: colors.primary,
    backgroundColor: '#F4F7FF',
  },
  badge: {
    borderRadius: radii.sm,
    paddingHorizontal: 7,
    paddingVertical: 4,
    backgroundColor: colors.primarySoft,
  },
  badgeActive: {
    backgroundColor: colors.primary,
  },
  timeText: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
  timeTextActive: {
    color: colors.white,
  },
  textArea: {
    flex: 1,
    paddingVertical: 2,
  },
  text: {
    flex: 1,
    paddingVertical: 2,
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  textActive: {
    color: colors.primaryDark,
  },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.72,
  },
});
