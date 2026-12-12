// Settings -> Consents route: lets the participant pick which study's accepted consent to inspect.
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { BackLink } from '@/components/more/BackLink';
import { SettingsRow } from '@/components/more/SettingsRow';
import { moreHref } from '@/components/more/navigation';
import { tm } from '@/i18n/tm';
import {
  listParticipations,
  type Participation,
} from '@/state/participations';
import { colors, fonts, radii, spacing } from '@/theme';

/**
 * Keeps only participations that may hold an accepted consent: declined entries had their
 * consent deleted on the server (FR-94).
 *
 * // Examples:
 * // acceptedConsentParticipations([{ studyId: '1', status: 'active' }]) -> [{ studyId: '1', status: 'active' }]
 * // acceptedConsentParticipations([{ studyId: '1', status: 'declined' }]) -> []
 * // acceptedConsentParticipations([{ studyId: '1', status: 'withdrawn' }, { studyId: '2', status: 'declined' }]) -> [{ studyId: '1', status: 'withdrawn' }]
 */
export function acceptedConsentParticipations<
  T extends Pick<Participation, 'status'>,
>(rows: T[]): T[] {
  return rows.filter((row) => row.status !== 'declined');
}

// Builds the study consent detail URL with an encoded studyId query param.
function consentHref(studyId: string) {
  return moreHref(`/study/consent?studyId=${encodeURIComponent(studyId)}`);
}

/** List of studies on this phone whose accepted consent can be read. */
export default function ConsentsScreen() {
  const [rows, setRows] = useState<Participation[]>([]);
  const [loaded, setLoaded] = useState(false);

  // Reload from local storage each focus in case a consent was declined or withdrawn elsewhere.
  const load = useCallback(async () => {
    const all = await listParticipations().catch(() => []);
    const accepted = acceptedConsentParticipations(all);

    // One study on the phone skips the picker and replaces so Back still returns to Settings.
    if (accepted.length === 1) {
      router.replace(consentHref(accepted[0].studyId));
      return;
    }

    setRows(accepted);
    setLoaded(true);
  }, []);

  // Refresh whenever returning to this screen so stale study lists don't linger.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Avoid flashing the empty list before the single-study redirect decides.
  if (!loaded) {
    return null;
  }

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackLink label={tm('common.back')} onPress={() => router.back()} />
        <Text style={styles.title}>{tm('consents.title')}</Text>
      </View>

      {rows.length === 0 ? (
        <Card style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>{tm('consents.emptyTitle')}</Text>
          <Text style={styles.emptyBody}>{tm('consents.emptyBody')}</Text>
        </Card>
      ) : (
        <>
          <Text style={styles.subtitle}>{tm('consents.subtitle')}</Text>
          <View style={styles.listCard}>
            {rows.map((row, index) => (
              <SettingsRow
                divider={index < rows.length - 1}
                icon="document-text-outline"
                key={row.studyId}
                onPress={() => router.push(consentHref(row.studyId))}
                title={row.title}
              />
            ))}
          </View>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  header: {
    gap: 2,
    marginBottom: -spacing.xs,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.28,
    color: colors.text,
  },
  subtitle: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textBody,
  },
  listCard: {
    overflow: 'hidden',
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  emptyCard: {
    gap: spacing.xs,
    padding: spacing.lg,
  },
  emptyTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  emptyBody: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textMuted,
  },
});
