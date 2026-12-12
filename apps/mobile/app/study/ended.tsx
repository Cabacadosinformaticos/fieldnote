// Study-ended (or not-yet-started) informational screen (/study/ended).
// Renders cached study details immediately and refreshes dates and team from the API when online.

import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { deviceClient } from '@/api/client';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { BackLink } from '@/components/more/BackLink';
import { InfoRow } from '@/components/more/InfoRow';
import { formatDate, formatTeam, type TeamMemberLike } from '@/components/join/format';
import { tm } from '@/i18n/tm';
import { getDeviceToken, getParticipation, saveParticipation } from '@/state/participations';
import { colors, fonts, radii, spacing } from '@/theme';

export type StudyEndedSummary = {
  kind: 'not_started' | 'ended';
  title: string;
  body: string;
};

type EndedSummaryInput = {
  studyTitle: string;
  startsOn: string | null;
  endsOn: string | null;
  studyStatus?: string | null;
  now?: Date;
};

/**
 * Picks the heading and body for the ended-study screen, avoiding broken sentences when the end
 * date is missing and showing a distinct message if the study has not started yet.
 *
 * // Examples:
 * // endedSummary({ studyTitle: 'Sono', startsOn: null, endsOn: '2026-10-15', now: new Date('2026-10-20T12:00:00Z') }) -> { kind: 'ended', title: 'Obrigado por participar', body: 'O estudo Sono terminou a 15 out. 2026.' }
 * // endedSummary({ studyTitle: '', startsOn: null, endsOn: null, now: new Date('2026-10-20T12:00:00Z') }) -> { kind: 'ended', title: 'Obrigado por participar', body: 'O estudo terminou.' }
 * // endedSummary({ studyTitle: '', startsOn: '2026-12-20', endsOn: '2026-12-30', now: new Date('2026-12-09T12:00:00Z') }) -> { kind: 'not_started', title: 'O estudo ainda não começou', body: 'O estudo ainda não começou. Começa a 20 dez. 2026.' }
 */
export function endedSummary({
  studyTitle,
  startsOn,
  endsOn,
  studyStatus = null,
  now = new Date(),
}: EndedSummaryInput): StudyEndedSummary {
  const trimmedTitle = studyTitle.trim();

  // Closed studies always show the ended copy, even if startsOn is in the future.
  if (studyStatus !== 'closed' && startsOn) {
    // Append local midnight so YYYY-MM-DD parses in device time instead of UTC midnight.
    const start = new Date(`${startsOn}T00:00:00`);
    const formattedStart = formatDate(startsOn);
    if (!Number.isNaN(start.getTime()) && start.getTime() > now.getTime() && formattedStart) {
      return {
        kind: 'not_started',
        title: tm('ended.notStartedTitle'),
        body: trimmedTitle
          ? tm('ended.notStartedStudy', { study: trimmedTitle, date: formattedStart })
          : tm('ended.notStartedGeneric', { date: formattedStart }),
      };
    }
  }

  const formattedEnd = formatDate(endsOn);
  if (trimmedTitle && formattedEnd) {
    return {
      kind: 'ended',
      title: tm('ended.title'),
      body: tm('ended.body', { study: trimmedTitle, date: formattedEnd }),
    };
  }
  if (trimmedTitle) {
    return {
      kind: 'ended',
      title: tm('ended.title'),
      body: tm('ended.bodyNoDate', { study: trimmedTitle }),
    };
  }
  if (formattedEnd) {
    return {
      kind: 'ended',
      title: tm('ended.title'),
      body: tm('ended.bodyGenericDate', { date: formattedEnd }),
    };
  }

  return {
    kind: 'ended',
    title: tm('ended.title'),
    body: tm('ended.bodyGeneric'),
  };
}

/** Explains that prompts have stopped (or haven't started yet) and links to entries or studies. */
export default function StudyEndedScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const [title, setTitle] = useState('');
  const [startsOn, setStartsOn] = useState<string | null>(null);
  const [endedOn, setEndedOn] = useState<string | null>(null);
  const [studyStatus, setStudyStatus] = useState<string | null>(null);
  const [team, setTeam] = useState<TeamMemberLike[]>([]);

  // Cache-first load: show stored metadata right away, then refresh from /participation/me if a token exists.
  useEffect(() => {
    let active = true;

    const load = async () => {
      if (!id) {
        return;
      }

      const cached = await getParticipation(id).catch(() => null);
      if (active && cached) {
        setTitle(cached.title);
        setStartsOn(cached.startsOn);
        setEndedOn(cached.endsOn);
        setTeam(cached.team);
      }

      const token = await getDeviceToken(id).catch(() => null);
      if (!token) {
        return;
      }

      try {
        const { data } = await deviceClient(token).GET(
          '/api/v1/participation/me',
        );
        if (!active || !data) {
          return;
        }

        setTitle(data.study.title);
        setStartsOn(data.study.starts_on);
        setEndedOn(data.study.ends_on);
        setStudyStatus(data.study.status);
        setTeam(data.study.team);
        await saveParticipation({
          studyId: data.study.id,
          title: data.study.title,
          description: data.study.description,
          consentText: data.study.consent_text,
          team: data.study.team,
          maxPromptsPerDay: data.study.max_prompts_per_day,
          todayFreeEntryDisplay: data.study.today_free_entry_display,
          status: data.status,
          alias: data.alias,
          startsOn: data.study.starts_on,
          endsOn: data.study.ends_on,
          timezone: data.study.timezone,
        }).catch(() => undefined);
      } catch {
        // The cached card is enough when the phone is offline.
      }
    };

    void load();

    return () => {
      active = false;
    };
  }, [id]);

  // Reuse endedSummary so both not-started and ended cases share one layout.
  const summary = endedSummary({
    studyTitle: title,
    startsOn,
    endsOn: endedOn,
    studyStatus,
  });
  const notStarted = summary.kind === 'not_started';

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <BackLink label={tm('study.back')} onPress={() => router.back()} />

      <View style={styles.intro}>
        <View style={styles.icon}>
          <Ionicons
            name={notStarted ? 'calendar-outline' : 'happy-outline'}
            size={38}
            color={colors.primaryDark}
          />
        </View>
        <Text style={styles.title}>{summary.title}</Text>
        <Text style={styles.body}>{summary.body}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tm('ended.whatTitle')}</Text>
        {notStarted ? (
          <InfoRow
            body={tm('ended.notStartedRequestsBody')}
            icon="time-outline"
            title={tm('ended.notStartedRequests')}
          />
        ) : (
          <>
            <InfoRow
              body={tm('ended.noRequestsBody')}
              icon="notifications-off-outline"
              title={tm('ended.noRequests')}
            />
            <InfoRow
              body={tm('ended.waitingBody')}
              icon="cloud-upload-outline"
              title={tm('ended.waiting')}
            />
          </>
        )}
        <InfoRow
          body={
            team.length > 0
              ? tm('ended.contactBodyTeam', { team: formatTeam(team) })
              : tm('ended.contactBody')
          }
          icon="mail-outline"
          title={tm('ended.contact')}
        />
      </View>

      <View style={styles.spacer} />

      <Button
        labelSize={17}
        label={notStarted ? tm('ended.backStudies') : tm('ended.entries')}
        onPress={() =>
          router.replace(notStarted ? '/(tabs)/studies' : '/(tabs)/entries')
        }
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  intro: {
    alignItems: 'flex-start',
    gap: spacing.lg,
  },
  icon: {
    width: 72,
    height: 72,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 36,
    backgroundColor: colors.primarySoft,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    color: colors.text,
  },
  body: {
    fontFamily: fonts.regular,
    fontSize: 17,
    lineHeight: 26,
    color: colors.text,
  },
  card: {
    gap: spacing.lg,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    padding: spacing.lg,
    backgroundColor: colors.surface,
  },
  cardTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  spacer: {
    flexGrow: 1,
  },
});
