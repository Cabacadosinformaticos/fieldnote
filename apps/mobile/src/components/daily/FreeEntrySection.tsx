// "Registo livre" card on Today: renders either the hero card (no open prompts) or the 30% secondary card.

import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ActivityPickerSheet } from '@/components/daily/ActivityPickerSheet';
import { td } from '@/i18n/td';
import type { FreeEntryActivity } from '@/queue/types';
import { colors, fonts, radii, spacing } from '@/theme';

type FreeEntrySectionProps = {
  activities: FreeEntryActivity[];
  main: boolean;
  /** The secondary card without an activity: the study offers no free entry on Today. */
  unavailable?: boolean;
  onOpen: (activity: FreeEntryActivity) => void;
};

type Availability = {
  disabled: boolean;
  reason: string | null;
};

// Checks whether the daily free-entry cap has been reached or the activity has no supported capture type.
function availabilityOf(activity: FreeEntryActivity): Availability {
  // freeEntriesUsedToday already includes today's queued outbox entries from loadTodayPrompts.
  const capReached =
    activity.maxFreeEntriesPerDay !== null &&
    activity.freeEntriesUsedToday >= activity.maxFreeEntriesPerDay;

  if (capReached) {
    return { disabled: true, reason: td('today.freeLimitReached') };
  }
  if (activity.captureTypes.length === 0) {
    return { disabled: true, reason: td('today.freeUnsupported') };
  }

  return { disabled: false, reason: null };
}

// Formats the "X de Y usados hoje" counter or "Sem limite" when uncapped.
function usedLabel(activity: FreeEntryActivity): string {
  if (activity.maxFreeEntriesPerDay === null) {
    return td('today.freeNoLimit');
  }

  return td('today.freeUsed', {
    used: activity.freeEntriesUsedToday,
    max: activity.maxFreeEntriesPerDay,
  });
}

/** Renders the free-entry call-to-action and opens an ActivityPickerSheet when multiple free activities are available. */
export function FreeEntrySection({
  activities,
  main,
  unavailable = false,
  onOpen,
}: FreeEntrySectionProps) {
  const [selectorVisible, setSelectorVisible] = useState(false);

  // Show a disabled placeholder card when an open prompt takes the main slot and this study has no free entry.
  if (unavailable && !main) {
    return (
      <View style={[styles.card, styles.cardSecondary]}>
        <View style={styles.headerRow}>
          <Text style={styles.title}>{td('today.freeTitle')}</Text>
        </View>
        <Text style={styles.short}>{td('today.freeUnavailable')}</Text>
        <View style={styles.spacer} />
        <Pressable
          accessibilityLabel={td('today.freeAction')}
          accessibilityRole="button"
          accessibilityState={{ disabled: true }}
          disabled
          style={[styles.action, styles.actionDisabled]}
        >
          <Ionicons name="add" size={20} color={colors.disabledText} />
          <Text style={[styles.actionLabel, styles.actionLabelDisabled]}>
            {td('today.freeAction')}
          </Text>
        </Pressable>
      </View>
    );
  }

  const availableActivities = activities.filter(
    (item) => !availabilityOf(item).disabled,
  );

  // Every free activity reached its daily cap: show a calm closing card instead of a disabled one.
  const allAtDailyLimit =
    activities.length > 0 &&
    activities.every(
      (item) =>
        item.maxFreeEntriesPerDay !== null &&
        item.freeEntriesUsedToday >= item.maxFreeEntriesPerDay,
    );

  if (allAtDailyLimit) {
    if (main) {
      return (
        <View style={[styles.card, styles.cardMain]}>
          <View style={styles.iconMain}>
            <Ionicons
              name="checkmark-circle-outline"
              size={28}
              color={colors.primary}
            />
          </View>
          <Text style={styles.titleMain}>{td('today.freeDoneTitle')}</Text>
          <Text style={styles.bodyMain}>{td('today.freeDoneBody')}</Text>
        </View>
      );
    }

    return (
      <View style={[styles.card, styles.cardSecondary]}>
        <Text style={styles.title}>{td('today.freeDoneTitle')}</Text>
        <Text style={styles.short}>{td('today.freeDoneBody')}</Text>
        <View style={styles.spacer} />
      </View>
    );
  }

  const activity = availableActivities[0] ?? activities[0];

  if (!activity) {
    return null;
  }

  const { disabled, reason } = availabilityOf(activity);
  const multiple = availableActivities.length > 1;
  const actionLabel = multiple
    ? td('today.freeChooseActivity')
    : td('today.freeAction');
  const actionAccessibilityLabel = multiple
    ? actionLabel
    : `${actionLabel}: ${activity.title}`;
  // Only prompt the participant to pick an activity when more than one is still under its daily cap.
  const chooseActivity = () => {
    if (availableActivities.length > 1) {
      setSelectorVisible(true);
    } else if (availableActivities[0]) {
      onOpen(availableActivities[0]);
    }
  };

  // Yes, ActivityPickerSheet is rendered in both branches; keeping each return self-contained beats portal gymnastics.
  if (main) {
    return (
      <View style={[styles.card, styles.cardMain]}>
        <View style={styles.iconMain}>
          <Ionicons name="create-outline" size={28} color={colors.primary} />
        </View>
        <Text style={styles.titleMain}>
          {multiple
            ? td('today.freeTitle')
            : `${td('today.freeTitle')}: ${activity.title}`}
        </Text>
        <Text style={styles.bodyMain}>{td('today.freeBody')}</Text>
        <View style={styles.spacer} />
        {multiple ? (
          <Text style={styles.usedMain}>{td('today.freeChooseShort')}</Text>
        ) : (
          <Text style={styles.usedMain}>{usedLabel(activity)}</Text>
        )}
        <Pressable
          accessibilityLabel={actionAccessibilityLabel}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={chooseActivity}
          style={({ pressed }) => [
            styles.actionMain,
            disabled && styles.actionDisabled,
            pressed && !disabled && styles.pressed,
          ]}
        >
          <Ionicons
            name="add"
            size={22}
            color={disabled ? colors.disabledText : colors.white}
          />
          <Text
            style={[
              styles.actionMainLabel,
              disabled && styles.actionLabelDisabled,
            ]}
          >
            {actionLabel}
          </Text>
        </Pressable>
        {reason ? <Text style={styles.reason}>{reason}</Text> : null}
        <ActivityPickerSheet
          activities={activities}
          onClose={() => setSelectorVisible(false)}
          onSelect={(selected) => {
            setSelectorVisible(false);
            onOpen(selected);
          }}
          visible={selectorVisible}
        />
      </View>
    );
  }

  return (
    <View style={[styles.card, styles.cardSecondary]}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>{td('today.freeTitle')}</Text>
        {multiple ? null : (
          <Text style={styles.used}>{usedLabel(activity)}</Text>
        )}
      </View>
      {multiple ? (
        <Text style={styles.short}>{td('today.freeChooseShort')}</Text>
      ) : (
        <>
          <Text style={styles.short}>{activity.title}</Text>
          {reason ? null : (
            <Text style={styles.short}>{td('today.freeShort')}</Text>
          )}
        </>
      )}
      <View style={styles.spacer} />
      <Pressable
        accessibilityLabel={actionAccessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={chooseActivity}
        style={({ pressed }) => [
          styles.action,
          disabled && styles.actionDisabled,
          pressed && !disabled && styles.pressed,
        ]}
      >
        <Ionicons
          name="add"
          size={20}
          color={disabled ? colors.disabledText : colors.white}
        />
        <Text
          style={[styles.actionLabel, disabled && styles.actionLabelDisabled]}
        >
          {actionLabel}
        </Text>
      </Pressable>
      {reason ? <Text style={styles.reason}>{reason}</Text> : null}
      <ActivityPickerSheet
        activities={activities}
        onClose={() => setSelectorVisible(false)}
        onSelect={(selected) => {
          setSelectorVisible(false);
          onOpen(selected);
        }}
        visible={selectorVisible}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md,
    paddingVertical: 18,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  // The 30 of the 70/30 share with the open request on Today.
  cardSecondary: {
    flexGrow: 3,
    flexBasis: 0,
    minHeight: 190,
  },
  cardMain: {
    gap: 14,
    paddingVertical: spacing.xxl,
    paddingHorizontal: 22,
    borderRadius: radii.hero,
  },
  iconMain: {
    width: 56,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 28,
    backgroundColor: colors.primarySoft,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  titleMain: {
    fontFamily: fonts.extrabold,
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.32,
    color: colors.text,
  },
  bodyMain: {
    fontFamily: fonts.regular,
    fontSize: 18,
    lineHeight: 27,
    color: colors.textBody,
  },
  used: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  short: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textBody,
  },
  usedMain: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.textMuted,
  },
  spacer: {
    flexGrow: 1,
  },
  reason: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: '#9B1C1C',
  },
  action: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.primary,
  },
  actionMain: {
    height: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    borderRadius: radii.xl,
    backgroundColor: colors.primary,
  },
  actionDisabled: {
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.disabledBackground,
  },
  actionLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.white,
  },
  actionMainLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 20,
    lineHeight: 26,
    color: colors.white,
  },
  actionLabelDisabled: {
    color: colors.disabledText,
  },
  pressed: {
    opacity: 0.82,
  },
});
