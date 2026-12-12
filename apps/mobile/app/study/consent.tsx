// Read-only accepted consent screen (/study/consent).
// Fetches the signed consent snapshot from the API, falling back to locally cached consent offline.

import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { deviceClientForStudy } from '@/api/client';
import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConsentText, type ConsentStudy } from '@/components/join/ConsentText';
import { formatDate } from '@/components/join/format';
import { tm } from '@/i18n/tm';
import { Screen } from '@/components/Screen';
import {
  getParticipation,
  type Participation,
} from '@/state/participations';
import { colors, fonts, radii, spacing, typography } from '@/theme';

// Short Portuguese month names used by the timezone-aware date formatter.
const MONTHS = [
  'jan.',
  'fev.',
  'mar.',
  'abr.',
  'mai.',
  'jun.',
  'jul.',
  'ago.',
  'set.',
  'out.',
  'nov.',
  'dez.',
];

// Matches AcceptedConsentOut from services/api/app/schemas/participation.py.
// Kept narrow here because export-types-all.cmd exited before regenerating the mobile schema.
type AcceptedConsent = {
  study_id: string;
  study_title: string;
  version: string;
  accepted_at: string;
  text: string | null;
  is_snapshot: boolean;
};

type ConsentGetResult = {
  data?: AcceptedConsent;
  error?: unknown;
  response: Response;
};

type ConsentClient = {
  GET: (path: '/api/v1/participation/me/consent') => Promise<ConsentGetResult>;
};

type ApiErrorBody = {
  error?: {
    code?: string;
  };
};

type LoadState =
  | { kind: 'loading' }
  | { kind: 'loaded'; consent: AcceptedConsent; cached: Participation | null }
  | { kind: 'not_found'; studyTitle: string | null }
  | { kind: 'offline'; cached: Participation | null };

/** Formats an ISO timestamp in the study's IANA timezone so late-night acceptances don't shift a day. */
function formatDateInTimezone(
  isoValue: string,
  timezone?: string | null,
): string {
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  // Prefer the study's time zone so a late-night acceptance does not shift by a day on the phone.
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
      }).formatToParts(date);
      const day = Number(parts.find((part) => part.type === 'day')?.value);
      const month = Number(parts.find((part) => part.type === 'month')?.value);
      const year = Number(parts.find((part) => part.type === 'year')?.value);
      if (day >= 1 && month >= 1 && month <= 12 && year > 0) {
        return `${day} ${MONTHS[month - 1]} ${year}`;
      }
    } catch {
      // Unknown IANA zone on an older runtime: fall back to the local date formatter below.
    }
  }

  return formatDate(isoValue);
}

/**
 * Formats the version and acceptance date line shown above the read-only consent text.
 *
 * // Examples:
 * // formatAcceptedLine('1.0', '2026-10-09T14:30:00Z', 'Europe/Lisbon') -> 'Versão 1.0, aceite a 9 out. 2026'
 * // formatAcceptedLine('2.1', '2026-10-09T23:30:00Z', 'Europe/Lisbon') -> 'Versão 2.1, aceite a 10 out. 2026'
 * // formatAcceptedLine('1.0', 'invalid-date', null) -> 'Versão 1.0'
 */
export function formatAcceptedLine(
  version: string,
  acceptedAt: string,
  timezone?: string | null,
): string {
  const formatted = formatDateInTimezone(acceptedAt, timezone);
  if (!formatted) {
    return tm('consentView.versionOnly', { version });
  }
  return tm('consentView.versionAccepted', { version, date: formatted });
}

// Adapt local cache or API consent payload into ConsentText's prop shape.
function studyFromCache(cached: Participation): ConsentStudy {
  return {
    title: cached.title,
    description: cached.description,
    consent_text: cached.consentText,
    team: cached.team,
    starts_on: cached.startsOn,
    ends_on: cached.endsOn,
  };
}

function studyFromConsent(
  consent: AcceptedConsent,
  cached: Participation | null,
): ConsentStudy {
  return {
    title: consent.study_title,
    description: cached?.description ?? null,
    consent_text: consent.text,
    team: cached?.team ?? [],
    starts_on: cached?.startsOn,
    ends_on: cached?.endsOn,
  };
}

// Treat both HTTP 404 and explicit consent_not_found codes as missing consent.
function isConsentNotFound(response: Response, error: unknown): boolean {
  if (response.status === 404) {
    return true;
  }
  return (error as ApiErrorBody | undefined)?.error?.code === 'consent_not_found';
}

/** Read-only view of the consent a participant accepted for one study. */
export default function AcceptedConsentScreen() {
  const params = useLocalSearchParams<{ studyId?: string }>();
  const studyId =
    typeof params.studyId === 'string' && params.studyId.trim()
      ? params.studyId.trim()
      : null;

  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  // Bump attempt counter to re-run the fetch effect after a transient network error.
  const retry = useCallback(() => {
    setState({ kind: 'loading' });
    setAttempt((current) => current + 1);
  }, []);

  // Load cached participation + device client together, then fetch the live signed consent.
  useEffect(() => {
    if (!studyId) {
      router.replace('/(tabs)/studies');
      return;
    }

    let active = true; // prevents setState after unmount or rapid studyId changes

    const load = async () => {
      const [cached, client] = await Promise.all([
        getParticipation(studyId).catch(() => null),
        deviceClientForStudy(studyId).catch(() => null),
      ]);

      if (!active) {
        return;
      }

      // Neither cached locally nor carrying a device token: treat as an unknown study.
      if (!cached && !client) {
        router.replace('/(tabs)/studies');
        return;
      }

      // Have local cache but no device token -> render offline cached copy right away.
      if (!client) {
        setState({ kind: 'offline', cached });
        return;
      }

      try {
        // Cast needed until OpenAPI codegen includes /me/consent in the generated client types.
        const consentClient = client as unknown as ConsentClient;
        const { data, error, response } = await consentClient.GET(
          '/api/v1/participation/me/consent',
        );
        if (!active) {
          return;
        }

        if (data) {
          setState({ kind: 'loaded', consent: data, cached });
          return;
        }

        if (isConsentNotFound(response, error)) {
          setState({ kind: 'not_found', studyTitle: cached?.title ?? null });
          return;
        }

        setState({ kind: 'offline', cached });
      } catch {
        if (active) {
          setState({ kind: 'offline', cached });
        }
      }
    };

    void load();

    return () => {
      active = false;
    };
  }, [studyId, attempt]);

  if (!studyId) {
    return null;
  }

  const studyTitle =
    state.kind === 'loaded'
      ? state.consent.study_title
      : state.kind === 'not_found'
        ? state.studyTitle
        : state.kind === 'offline'
          ? state.cached?.title ?? null
          : null;

  // When offline with stored consent metadata, hide the warning banner since we have the full snapshot.
  const hasStoredConsentMeta =
    state.kind === 'offline' && Boolean(state.cached?.consentVersion);

  const versionLine =
    state.kind === 'loaded'
      ? formatAcceptedLine(
          state.consent.version,
          state.consent.accepted_at,
          state.cached?.timezone,
        )
      : state.kind === 'offline' && state.cached?.consentVersion
        ? formatAcceptedLine(
            state.cached.consentVersion,
            state.cached.consentedAt ?? '',
            state.cached.timezone,
          )
        : null;

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
      </View>

      <View style={styles.intro}>
        <Text style={typography.title}>{tm('consentView.title')}</Text>
        {studyTitle ? <Text style={styles.studyTitle}>{studyTitle}</Text> : null}
        {versionLine ? <Text style={styles.meta}>{versionLine}</Text> : null}
      </View>

      {state.kind === 'loading' ? (
        <Card style={styles.card}>
          <View
            accessibilityLabel={tm('study.loading')}
            accessible
            style={styles.skeleton}
          >
            <View style={[styles.skeletonBar, styles.skeletonShort]} />
            <View style={styles.skeletonBar} />
            <View style={styles.skeletonBar} />
            <View style={[styles.skeletonBar, styles.skeletonMedium]} />
            <View style={[styles.skeletonBar, styles.skeletonShort]} />
            <View style={styles.skeletonBar} />
            <View style={[styles.skeletonBar, styles.skeletonMedium]} />
          </View>
        </Card>
      ) : null}

      {state.kind === 'loaded' ? (
        <Card style={styles.card}>
          <ConsentText study={studyFromConsent(state.consent, state.cached)} />
        </Card>
      ) : null}

      {state.kind === 'not_found' ? (
        <Card style={styles.card}>
          <View style={styles.stateBlock}>
            <Ionicons
              name="document-text-outline"
              size={24}
              color={colors.textMuted}
            />
            <Text style={styles.stateTitle}>
              {tm('consentView.notFoundTitle')}
            </Text>
            <Text style={styles.stateBody}>
              {tm('consentView.notFoundBody')}
            </Text>
          </View>
        </Card>
      ) : null}

      {state.kind === 'offline' ? (
        <>
          {hasStoredConsentMeta ? null : (
            <View style={styles.noticeCard}>
              <View style={styles.noticeRow}>
                <Ionicons
                  name="cloud-offline-outline"
                  size={20}
                  color={colors.primaryDark}
                />
                <Text style={styles.noticeText}>
                  {state.cached
                    ? tm('consentView.offlineNotice')
                    : tm('consentView.loadError')}
                </Text>
              </View>
              <Button
                label={tm('consentView.retry')}
                onPress={retry}
                variant="secondary"
              />
            </View>
          )}

          {state.cached ? (
            <Card style={styles.card}>
              <ConsentText study={studyFromCache(state.cached)} />
            </Card>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 14,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  intro: {
    gap: 4,
  },
  studyTitle: {
    fontFamily: fonts.bold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  meta: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  card: {
    borderRadius: radii.card,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.xl,
  },
  skeleton: {
    gap: 12,
  },
  skeletonBar: {
    height: 16,
    width: '100%',
    borderRadius: radii.sm,
    backgroundColor: colors.disabledBackground,
  },
  skeletonShort: {
    width: '45%',
    height: 20,
  },
  skeletonMedium: {
    width: '78%',
  },
  stateBlock: {
    gap: spacing.sm,
  },
  stateTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  stateBody: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textBody,
  },
  noticeCard: {
    gap: spacing.md,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    padding: spacing.lg,
    backgroundColor: colors.primarySoft,
  },
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  noticeText: {
    minWidth: 0,
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.primaryDark,
  },
});
