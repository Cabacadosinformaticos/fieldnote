// Free-text journal and note capture screen (/record/text).
// Persists an in-memory draft while typing and queues the final entry offline.

import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from 'react-native';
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
import { useKeyboardHeight } from '@/components/team/useKeyboardHeight';
import { td } from '@/i18n/td';
import { useCachedActivity } from '@/queue/hooks';
import { saveEntry } from '@/queue/save';
import {
  clearRecordDraft,
  getRecordDraft,
  setRecordDraft,
  shouldConfirmLeave,
} from '@/state/recordDraft';
import { colors, fonts, radii, spacing } from '@/theme';

/** Multiline text entry screen with tab-switch draft restoration and leave protection. */
export default function TextRecordScreen() {
  const { activityId, promptId } = useLocalSearchParams<{
    activityId: string;
    promptId?: string;
  }>();
  const insets = useSafeAreaInsets();
  const bottomPadding = Math.max(spacing.xl, insets.bottom + spacing.lg);
  const keyboardHeight = useKeyboardHeight();
  const { activity, loading } = useCachedActivity(activityId, promptId);
  const scrollRef = useRef<ScrollViewInstance>(null);
  // Restore any unfinished draft if the user switched capture tabs and came back.
  const [answer, setAnswer] = useState(() =>
    getRecordDraft(activityId, promptId),
  );
  const [answerFocused, setAnswerFocused] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const leaveGuard = useRecordLeaveGuard(
    shouldConfirmLeave({ text: answer }),
  );

  // Keep the answer field above the keyboard once it opens.
  useEffect(() => {
    if (!answerFocused || keyboardHeight <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 80);
    return () => clearTimeout(timer);
  }, [answerFocused, keyboardHeight]);

  // Bail early while loading from SQLite or if the activity/type isn't valid here.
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
          <Text style={styles.message}>{td('record.notFoundBody')}</Text>
        </View>
      </Screen>
    );
  }

  if (!activity.captureTypes.includes('text')) {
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

  // Require non-whitespace text, clear the draft once queued, then jump to the saved screen.
  const save = async () => {
    if (saving || !answer.trim()) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const entryId = await saveEntry({ activity, type: 'text', body: answer });
      clearRecordDraft(activity.id, activity.promptId);
      leaveGuard.allowLeave();
      router.replace({ pathname: '/record/saved', params: { id: entryId } });
    } catch {
      setError(td('record.saveError'));
      setSaving(false);
    }
  };

  return (
    <Screen contentStyle={styles.staticContent} edges={['top']} scroll={false}>
      <StatusBar style="dark" />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPadding + keyboardHeight },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={styles.scroll}
      >
      <RecordHeader eyebrow={activity.studyTitle} title={activity.title} />

      <View style={styles.body}>
        {leaveGuard.dialog}
        <InstructionCard
          instruction={activity.instructions || td('record.noInstructions')}
          warnings={activity.warnings}
        />
        <RouteTrackingNotice activity={activity} />

        <CaptureTypeTabs
          active="text"
          activityId={activity.id}
          promptId={activity.promptId}
          types={activity.captureTypes}
          onBeforeSwitch={leaveGuard.allowSwitch}
        />

        <View style={styles.field}>
          <Text style={styles.label}>{td('record.text.label')}</Text>
          <TextInput
            accessibilityLabel={td('record.text.label')}
            maxLength={100000} // arbitrary high ceiling so nobody pastes a whole novel into SQLite
            multiline
            onBlur={() => setAnswerFocused(false)}
            onChangeText={(text) => {
              setAnswer(text);
              // Keep draft store synced on each keystroke so switching capture types keeps the text.
              setRecordDraft(activity.id, activity.promptId, text);
            }}
            onFocus={() => setAnswerFocused(true)}
            placeholder={td('record.text.placeholder')}
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            textAlignVertical="top"
            value={answer}
          />
        </View>
      </View>

      <View style={styles.spacer} />

      <View style={styles.footer}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button
          disabled={!answer.trim() || saving}
          labelSize={17}
          label={saving ? td('record.saving') : td('record.save')}
          onPress={() => {
            void save();
          }}
        />
        <Text style={styles.offline}>{td('record.offlineNote')}</Text>
      </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  staticContent: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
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
  field: {
    gap: 6,
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  input: {
    minHeight: 280,
    paddingVertical: spacing.md,
    paddingHorizontal: 14,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: '#858EA1',
    backgroundColor: colors.surface,
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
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
    color: '#9B1C1C',
  },
  offline: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textMuted,
  },
});
