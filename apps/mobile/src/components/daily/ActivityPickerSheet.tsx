// Modal activity chooser for free-entry records: one card per activity with its capture type icon.

import { Ionicons } from '@expo/vector-icons';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { captureTypeIcons } from '@/components/daily/captureType';
import { ta } from '@/i18n/ta';
import { td } from '@/i18n/td';
import type { FreeEntryActivity } from '@/queue/types';
import { colors, fonts, radii, spacing } from '@/theme';

type ActivityPickerSheetProps = {
  activities: FreeEntryActivity[];
  onClose: () => void;
  onSelect: (activity: FreeEntryActivity) => void;
  visible: boolean;
};

type ActivityState = {
  disabled: boolean;
  subtitle: string;
};

// Returns how many more entries of this activity can still be made today, or null when uncapped.
function remainingToday(activity: FreeEntryActivity): number | null {
  if (activity.maxFreeEntriesPerDay === null) {
    return null;
  }
  return Math.max(0, activity.maxFreeEntriesPerDay - activity.freeEntriesUsedToday);
}

// Describes whether the activity can still be recorded today in the card's second line.
function stateOf(activity: FreeEntryActivity): ActivityState {
  if (activity.captureTypes.length === 0) {
    return { disabled: true, subtitle: td('today.freeUnsupported') };
  }

  const remaining = remainingToday(activity);
  if (remaining === null) {
    return { disabled: false, subtitle: td('today.freeNoLimit') };
  }
  if (remaining <= 0) {
    return { disabled: true, subtitle: td('today.freeDoneToday') };
  }
  if (remaining === 1) {
    return { disabled: false, subtitle: td('today.freeRemainingOne') };
  }
  return {
    disabled: false,
    subtitle: td('today.freeRemaining', { count: remaining }),
  };
}

/** Centered modal sheet listing free-entry activities as tappable cards that open directly. */
export function ActivityPickerSheet({
  activities,
  onClose,
  onSelect,
  visible,
}: ActivityPickerSheetProps) {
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
          accessibilityLabel={ta('common.cancel')}
          accessibilityRole="button"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <View accessibilityViewIsModal style={styles.card}>
          <Text style={styles.title}>{td('today.freeChooseTitle')}</Text>
          <Text style={styles.hint}>{td('today.freeChooseHint')}</Text>
          <ScrollView
            contentContainerStyle={styles.list}
            showsVerticalScrollIndicator={false}
          >
            {activities.map((activity) => {
              const { disabled, subtitle } = stateOf(activity);
              const iconName =
                activity.captureTypes.length > 0
                  ? captureTypeIcons[activity.captureTypes[0]]
                  : 'help-circle-outline';

              return (
                <Pressable
                  key={activity.id}
                  accessibilityLabel={`${activity.title}. ${subtitle}`}
                  accessibilityRole="button"
                  accessibilityState={{ disabled }}
                  disabled={disabled}
                  onPress={() => onSelect(activity)}
                  style={({ pressed }) => [
                    styles.activityCard,
                    disabled && styles.activityCardDisabled,
                    pressed && !disabled && styles.pressed,
                  ]}
                >
                  <View
                    style={[
                      styles.iconWrap,
                      disabled && styles.iconWrapDisabled,
                    ]}
                  >
                    <Ionicons
                      name={iconName}
                      size={22}
                      color={disabled ? colors.textMuted : colors.primary}
                    />
                  </View>
                  <View style={styles.textWrap}>
                    <Text
                      numberOfLines={2}
                      style={[
                        styles.activityTitle,
                        disabled && styles.activityTitleDisabled,
                      ]}
                    >
                      {activity.title}
                    </Text>
                    <Text style={styles.activitySubtitle}>{subtitle}</Text>
                  </View>
                  <Ionicons
                    name="chevron-forward"
                    size={20}
                    color={disabled ? colors.border : colors.textMuted}
                  />
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
            >
              <Text style={styles.cancelLabel}>{ta('common.cancel')}</Text>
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
    alignItems: 'stretch',
    justifyContent: 'center',
    paddingHorizontal: 24,
    backgroundColor: 'rgba(19, 26, 42, 0.55)',
  },
  card: {
    maxHeight: '80%',
    overflow: 'hidden',
    borderRadius: radii.card,
    paddingTop: 22,
    paddingBottom: spacing.sm,
    backgroundColor: colors.surface,
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.22,
    shadowRadius: 28,
    elevation: 8,
  },
  title: {
    paddingHorizontal: spacing.xxl,
    fontFamily: fonts.extrabold,
    fontSize: 20,
    lineHeight: 26,
    color: colors.text,
  },
  hint: {
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.xxl,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  list: {
    gap: 10,
    paddingTop: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.md,
  },
  activityCard: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.divider,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.surface,
  },
  activityCardDisabled: {
    backgroundColor: colors.disabledBackground,
    borderColor: colors.divider,
  },
  iconWrap: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  iconWrapDisabled: {
    backgroundColor: colors.surface,
  },
  textWrap: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
  activityTitle: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  activityTitleDisabled: {
    color: colors.textMuted,
  },
  activitySubtitle: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  cancel: {
    minWidth: 88,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  cancelLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.primaryDark,
  },
  pressed: {
    opacity: 0.75,
  },
});
