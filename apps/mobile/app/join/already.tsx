// Screen shown when a lookup detects an already-active (or pending) participation on this device/account.
// Reached from /join/invitation so the user can jump straight back into the study.
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { formatDateCompact, formatPeriod, formatTeam } from '@/components/join/format';
import { clearInviteCode } from '@/components/join/savedInvitation';
import { Screen } from '@/components/Screen';
import { tj } from '@/i18n/tj';
import {
  acceptInvitation,
  existingParticipationDates,
  useJoinSession,
} from '@/state/join';
import { colors, fonts, radii, spacing, typography } from '@/theme';

/** Confirmation screen to resume an existing study participation without re-consenting. */
export default function AlreadyScreen() {
  const { code, lookup, reset } = useJoinSession();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const study = lookup?.study;
  const existing = lookup?.existing_participation;

  // Guard against direct navigation or a cleared session after refresh.
  useEffect(() => {
    if (!lookup) {
      router.replace('/');
    }
  }, [lookup]);

  // Re-binds the device to the existing participation and routes based on approval status.
  const resumeStudy = async () => {
    if (!lookup) {
      router.replace('/');
      return;
    }

    setSubmitting(true);
    setError(null);

    // Empty answers array on purpose, screening questions were already answered on first join.
    const result = await acceptInvitation(lookup, code ?? '', []);
    setSubmitting(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    // Clear any saved "decide later" invite once the user is back inside the study.
    await clearInviteCode();
    const studyId = result.participant.study.id;
    router.dismissAll();

    if (
      result.outcome === 'waiting_approval' ||
      result.outcome === 'pending_approval' ||
      result.participant.status === 'pending_approval'
    ) {
      router.replace({ pathname: '/join/waiting', params: { studyId } });
    } else {
      router.replace('/(tabs)');
    }
  };

  const { enteredAt } = existingParticipationDates(existing);
  const enteredLabel = enteredAt ? formatDateCompact(enteredAt) : '';

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
      </View>

      <Text style={typography.title}>{tj('already.title')}</Text>
      <Text style={styles.body}>{tj('already.body')}</Text>

      <Card style={styles.studyCard}>
        <View style={styles.studyIntro}>
          <Text style={styles.studyTitle}>
            {tj('study.title', { title: study?.title ?? '' })}
          </Text>
          <Text style={styles.studyPeriod}>
            {tj('study.period', {
              period: formatPeriod(study?.starts_on, study?.ends_on),
            })}
          </Text>
        </View>

        <View style={styles.divider} />

        <View style={styles.details}>
          <View style={styles.row}>
            <View style={styles.rowIcon}>
              <Ionicons name="person-outline" size={20} color={colors.primary} />
            </View>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>{tj('study.teamLabel')}</Text>
              <Text style={styles.rowValue}>
                {tj('study.team', { team: formatTeam(study?.team ?? []) })}
              </Text>
            </View>
          </View>
          <View style={styles.row}>
            <View style={styles.rowIcon}>
              <Ionicons name="calendar-outline" size={20} color={colors.primary} />
            </View>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>{tj('already.enteredLabel')}</Text>
              <Text style={styles.rowValue}>
                {enteredLabel
                  ? tj('already.entered', { date: enteredLabel })
                  : tj('already.enteredUnknown')}
              </Text>
            </View>
          </View>
        </View>
      </Card>

      <View style={styles.codeNote}>
        <Ionicons name="checkmark" size={20} color={colors.successText} />
        <Text style={styles.codeNoteText}>{tj('code.note')}</Text>
      </View>

      {error ? (
        <View style={styles.errorCard}>
          <Ionicons name="alert-circle-outline" size={20} color={colors.primaryDark} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <View style={styles.spacer} />

      <View style={styles.actions}>
        <Button
          disabled={submitting}
          label={submitting ? tj('already.opening') : tj('already.open')}
          onPress={() => {
            void resumeStudy();
          }}
        />
        <Pressable
          accessibilityRole="link"
          onPress={() => {
            reset();
            router.replace('/');
          }}
          style={styles.homeLink}
        >
          <Text style={styles.homeLinkText}>{tj('already.backHome')}</Text>
        </Pressable>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.lg,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  header: {
    height: 48,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  body: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  studyCard: {
    gap: spacing.lg,
    borderRadius: radii.card,
    padding: spacing.xl,
  },
  studyIntro: {
    gap: 4,
  },
  studyTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.22,
    color: colors.text,
  },
  studyPeriod: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textBody,
  },
  divider: {
    height: 1,
    backgroundColor: colors.divider,
  },
  details: {
    gap: 14,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
  },
  rowIcon: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  rowText: {
    minWidth: 0,
    flex: 1,
    gap: 1,
  },
  rowLabel: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  rowValue: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  codeNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.xl,
    paddingVertical: spacing.md,
    paddingHorizontal: 14,
    backgroundColor: colors.surface,
  },
  codeNoteText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textBody,
  },
  errorCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.xl,
    paddingVertical: spacing.md,
    paddingHorizontal: 14,
    backgroundColor: colors.surface,
  },
  errorText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textBody,
  },
  spacer: {
    flexGrow: 1,
  },
  actions: {
    gap: 10,
  },
  homeLink: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  homeLinkText: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 24,
    textDecorationLine: 'underline',
    color: colors.primaryDark,
  },
});
