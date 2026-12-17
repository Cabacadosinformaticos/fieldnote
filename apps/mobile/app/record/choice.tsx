// Multiple-choice capture screen under /record/choice.
// Reads the cached prompt activity and queues the picked option offline-first.

import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { CaptureTypeTabs } from '@/components/daily/CaptureTypeTabs';
import { InstructionCard } from '@/components/daily/InstructionCard';
import { RouteTrackingNotice } from '@/components/daily/RouteTrackingNotice';
import {
  RecordHeader,
  useRecordLeaveGuard,
} from '@/components/daily/RecordHeader';
import { td } from '@/i18n/td';
import { useCachedActivity } from '@/queue/hooks';
import { saveEntry } from '@/queue/save';
import { shouldConfirmLeave } from '@/state/recordDraft';
import { colors, fonts, radii, spacing } from '@/theme';

/** Renders radio options for a choice activity and saves the participant's pick to the local outbox. */
export default function ChoiceRecordScreen() {
  const { activityId, promptId } = useLocalSearchParams<{
    activityId: string;
    promptId?: string;
  }>();
  const insets = useSafeAreaInsets();
  const bottomPadding = Math.max(spacing.xl, insets.bottom + spacing.lg);
  const { activity, loading } = useCachedActivity(activityId, promptId);
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Guard against accidental back navigation once an option is selected.
  const leaveGuard = useRecordLeaveGuard(
    shouldConfirmLeave({ taken: selected !== null }),
  );

  // Early returns for cache loading, missing activity, or mismatched capture type.
  if (loading) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <RecordHeader eyebrow={td('tabs.today')} title={td('record.loading')} />
        <View style={styles.loading}>
          <ActivityIndicator color={colors.primaryDark} />
        </View>
      </Screen>
    );
  }

  if (!activity) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <RecordHeader eyebrow={td('tabs.today')} title={td('record.notFound')} />
        <View style={styles.body}>
          {leaveGuard.dialog}
          <Text style={styles.message}>{td('record.notFoundBody')}</Text>
        </View>
      </Screen>
    );
  }

  const choices = activity.choices;
  if (!choices || !activity.captureTypes.includes('choice')) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <RecordHeader eyebrow={activity.studyTitle} title={activity.title} />
        <View style={styles.body}>
          <Text style={styles.message}>{td('record.typeUnavailable')}</Text>
        </View>
      </Screen>
    );
  }

  // Write to the offline outbox first so it still saves with no signal; replace stops going back to edit.
  const save = async () => {
    if (saving || selected === null) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const entryId = await saveEntry({ activity, type: 'choice', choice: selected });
      leaveGuard.allowLeave(); // disarm the prompt before navigating away
      router.replace({ pathname: '/record/saved', params: { id: entryId } });
    } catch {
      setError(td('record.saveError'));
      setSaving(false);
    }
  };

  // Everything below works offline from the cached activity.
  return (
    <Screen
      contentStyle={[styles.content, { paddingBottom: bottomPadding }]}
      edges={['top']}
    >
      <StatusBar style="dark" />
      <RecordHeader eyebrow={activity.studyTitle} title={activity.title} />

      <View style={styles.body}>
        <InstructionCard
          instruction={activity.instructions || td('record.noInstructions')}
          warnings={activity.warnings}
        />
        <RouteTrackingNotice activity={activity} />
        <CaptureTypeTabs
          active="choice"
          activityId={activity.id}
          promptId={activity.promptId}
          types={activity.captureTypes}
          onBeforeSwitch={leaveGuard.allowSwitch}
        />
        <View style={styles.questionBlock}>
          <Text style={styles.question}>{td('record.choice.title')}</Text>
          <Text style={styles.help}>{td('record.choice.help')}</Text>
        </View>
        <View accessibilityLabel={td('record.choice.title')} accessibilityRole="radiogroup">
          {choices.map((choice) => {
            const isSelected = selected === choice;
            return (
              <Pressable
                accessibilityLabel={choice}
                accessibilityRole="radio"
                accessibilityState={{ checked: isSelected }}
                key={choice}
                onPress={() => setSelected(choice)}
                style={({ pressed }) => [
                  styles.option,
                  isSelected && styles.optionSelected,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons
                  name={isSelected ? 'radio-button-on' : 'radio-button-off'}
                  size={22}
                  color={isSelected ? colors.primaryDark : colors.textMuted}
                />
                <Text style={[styles.optionText, isSelected && styles.selectedText]}>
                  {choice}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {selected === null ? (
          <Text style={styles.continueHint}>{td('record.choice.continue')}</Text>
        ) : null}
      </View>

      <View style={styles.spacer} />
      <View style={styles.footer}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button
          disabled={selected === null || saving}
          labelSize={17}
          label={saving ? td('record.saving') : td('record.choice.save')}
          onPress={() => {
            void save();
          }}
        />
        <Text style={styles.offline}>{td('record.offlineNote')}</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: spacing.xxl,
    gap: spacing.md,
  },
  body: {
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  message: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  questionBlock: {
    gap: spacing.xs,
  },
  question: {
    fontFamily: fonts.extrabold,
    fontSize: 22,
    lineHeight: 30,
    color: colors.text,
  },
  help: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textMuted,
  },
  option: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  optionSelected: {
    borderColor: colors.primaryDark,
    backgroundColor: colors.primary,
  },
  optionText: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  selectedText: {
    color: colors.white,
  },
  continueHint: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  spacer: {
    flexGrow: 1,
  },
  footer: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textBody,
  },
  offline: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textMuted,
  },
  pressed: {
    opacity: 0.75,
  },
});
