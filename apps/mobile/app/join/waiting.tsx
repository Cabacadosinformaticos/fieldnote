// Waiting room screen while a participant's join request awaits researcher approval.
// Polls /approval in the foreground and displays cached terminal outcomes when offline.
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import type { ComponentProps } from 'react';
import { useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import { deviceClientForStudy } from '@/api/client';
import { apiErrorMessage } from '@/api/errors';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { formatDate, formatDateTimeCompact } from '@/components/join/format';
import { Screen } from '@/components/Screen';
import { tj } from '@/i18n/tj';
import {
  deleteParticipationLocal,
  getErasureDue,
  setErasureDue,
} from '@/state/actions';
import { existingParticipationDates, useJoinSession } from '@/state/join';
import {
  getParticipation,
  listParticipations,
  updateParticipationStatus,
  type Participation,
} from '@/state/participations';
import { emitParticipationChanged } from '@/state/participationEvents';
import { useStudyFocus } from '@/state/studyFocus';
import { colors, fonts, radii, spacing, typography } from '@/theme';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

type TerminalState =
  | null
  | { kind: 'declined' }
  | { kind: 'removed' }
  | { kind: 'erasure_scheduled'; dueAt: string | null };

type PollNotice =
  | null
  | { kind: 'offline' }
  | { kind: 'server' }
  | { kind: 'http'; message: string };

const WAITING_ICON_BACKGROUND = '#FFF3D6';
const WAITING_ICON_COLOR = '#5C3900';
// 60 tries is roughly an hour on the 60 s tail, plenty before giving up.
const MAX_POLL_ATTEMPTS = 60;

/**
 * Progressive polling backoff: 5 s after the first check, 15 s after the second,
 * then 60 s up to MAX_POLL_ATTEMPTS so an abandoned screen stops polling (AP-017).
 *
 * // Examples:
 * // nextPollDelayMs(1) -> 5000
 * // nextPollDelayMs(2) -> 15000
 * // nextPollDelayMs(3) -> 60000
 * // nextPollDelayMs(60) -> null
 */
export function nextPollDelayMs(attempt: number): number | null {
  if (attempt >= MAX_POLL_ATTEMPTS) {
    return null;
  }
  if (attempt <= 1) {
    return 5000;
  }
  if (attempt === 2) {
    return 15000;
  }
  return 60000;
}

// Built on render rather than at module load so translations are never frozen early.
function nextSteps(): { icon: IoniconName; title: string; body: string }[] {
  return [
    {
      icon: 'notifications-outline',
      title: tj('waiting.acceptTitle'),
      body: tj('waiting.acceptBody'),
    },
    {
      icon: 'close-circle-outline',
      title: tj('waiting.declineTitle'),
      body: tj('waiting.declineBody'),
    },
    {
      icon: 'lock-closed-outline',
      title: tj('waiting.untilTitle'),
      body: tj('waiting.untilBody'),
    },
  ];
}

// Resolves icon and copy for terminal outcomes (declined, removed, or scheduled erasure).
function terminalHeading(state: Exclude<TerminalState, null>): {
  icon: IoniconName;
  title: string;
  body: string;
} {
  switch (state.kind) {
    case 'declined':
      return {
        icon: 'close-circle-outline',
        title: tj('waiting.declinedTitle'),
        body: tj('waiting.declinedBody'),
      };
    case 'removed':
      return {
        icon: 'remove-circle-outline',
        title: tj('waiting.removedTitle'),
        body: tj('waiting.removedBody'),
      };
    case 'erasure_scheduled': {
      const dueDate = state.dueAt ? formatDate(state.dueAt) : '';
      return {
        icon: 'trash-outline',
        title: tj('waiting.erasureTitle'),
        body: dueDate
          ? tj('waiting.erasureBody', { date: dueDate })
          : tj('waiting.erasureBodyNoDate'),
      };
    }
  }
}

/** Approval waiting screen that polls the backend and handles terminal study states. */
export default function WaitingScreen() {
  const { lookup, reset } = useJoinSession();
  const { focusStudy } = useStudyFocus();
  const params = useLocalSearchParams<{ studyId?: string }>();
  const studyId = params.studyId ?? lookup?.study.id ?? null;
  const [cached, setCached] = useState<Participation | null>(null);
  const [terminal, setTerminal] = useState<TerminalState>(null);
  const [pollNotice, setPollNotice] = useState<PollNotice>(null);
  const [missingToken, setMissingToken] = useState(false);
  const [pollPaused, setPollPaused] = useState(false);
  const [pollNonce, setPollNonce] = useState(0);
  const [removing, setRemoving] = useState(false);

  // Load locally cached participation and erasure due date so the screen renders offline.
  useEffect(() => {
    if (!studyId) {
      router.replace('/');
      return;
    }

    let active = true;

    Promise.all([
      getParticipation(studyId).catch(() => null),
      getErasureDue(studyId).catch(() => null),
    ])
      .then(([row, dueAt]) => {
        if (!active) {
          return;
        }
        setCached(row);
        if (row?.status === 'declined') {
          setTerminal({ kind: 'declined' });
        } else if (row?.status === 'removed') {
          setTerminal({ kind: 'removed' });
        } else if (row?.status === 'erasure_scheduled') {
          setTerminal({ kind: 'erasure_scheduled', dueAt });
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [studyId]);

  // Foreground-only polling loop with AppState pause/resume and exponential-ish backoff.
  useEffect(() => {
    if (!studyId) {
      return;
    }

    let active = true;
    let stopped = false;
    let inFlight = false;
    let attempts = 0;
    let appState: string = AppState.currentState ?? 'active';
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleNext = () => {
      if (!active || stopped || appState !== 'active') {
        return;
      }
      const delay = nextPollDelayMs(attempts);
      if (delay === null) {
        setPollPaused(true);
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        void poll();
      }, delay);
    };

    const poll = async () => {
      if (!active || stopped || inFlight || appState !== 'active') {
        return;
      }
      inFlight = true;
      attempts += 1;

      try {
        const client = await deviceClientForStudy(studyId);
        if (!active) {
          return;
        }
        if (!client) {
          // Device token missing locally: stop polling and prompt the user.
          setMissingToken(true);
          stopped = true;
          return;
        }

        setMissingToken(false);

        const { data, error, response } = await client.GET(
          '/api/v1/participation/me/approval',
        );
        if (!active) {
          return;
        }

        if (!data) {
          const status = response.status;
          // 4xx errors won't resolve on retry; 5xx leaves polling running as a server notice.
          if (status === 401 || status === 404) {
            setPollNotice({ kind: 'http', message: tj('waiting.httpError') });
            stopped = true;
            return;
          }
          if (status >= 400 && status < 500) {
            setPollNotice({ kind: 'http', message: apiErrorMessage(error) });
            stopped = true;
            return;
          }
          setPollNotice({ kind: 'server' });
        } else {
          setPollNotice(null);

          // Sync any non-pending status into local storage so the Studies tab stays current.
          if (data.status !== 'pending_approval') {
            await updateParticipationStatus(
              studyId,
              data.status,
              data.alias,
            ).catch(() => undefined);
            emitParticipationChanged();
          }

          if (data.status === 'active') {
            stopped = true;
            focusStudy(studyId);
            router.replace('/(tabs)');
            return;
          }

          if (data.status === 'declined') {
            stopped = true;
            setTerminal({ kind: 'declined' });
            return;
          }

          if (data.status === 'removed') {
            stopped = true;
            setTerminal({ kind: 'removed' });
            return;
          }

          if (data.status === 'erasure_scheduled') {
            stopped = true;
            let dueAt = await getErasureDue(studyId).catch(() => null);
            try {
              const me = await client.GET('/api/v1/participation/me');
              if (me.data?.erasure_due_at) {
                dueAt = me.data.erasure_due_at;
                await setErasureDue(studyId, dueAt).catch(() => undefined);
              }
            } catch {
              // Keep any locally stored due date when /me is unreachable.
            }
            if (active) {
              setTerminal({ kind: 'erasure_scheduled', dueAt });
            }
            return;
          }

          if (data.status === 'withdrawn') {
            stopped = true;
            router.replace('/(tabs)/studies');
            return;
          }
        }
      } catch {
        // Offline or network failure: keep the poll schedule alive and surface a notice.
        if (active) {
          setPollNotice({ kind: 'offline' });
        }
      } finally {
        inFlight = false;
      }

      scheduleNext();
    };

    // Pause timers when backgrounded; reset attempts when the user brings the app back.
    const subscription = AppState.addEventListener('change', (nextState) => {
      const wasBackground = appState !== 'active';
      appState = nextState;
      if (nextState !== 'active') {
        clearTimer();
        return;
      }
      if (wasBackground && active && !stopped) {
        attempts = 0;
        setPollPaused(false);
        clearTimer();
        void poll();
      }
    });

    if (appState === 'active') {
      void poll();
    }

    return () => {
      active = false;
      clearTimer();
      subscription.remove();
    };
  }, [focusStudy, pollNonce, studyId]);

  // Deletes local records for a declined request and routes to Studies or Welcome.
  const removeDeclinedFromPhone = async () => {
    if (!studyId || removing) {
      return;
    }

    setRemoving(true);
    try {
      await deleteParticipationLocal(studyId);
      emitParticipationChanged();
      reset();
      const remaining = await listParticipations().catch(() => []);
      router.replace(remaining.length > 0 ? '/(tabs)/studies' : '/');
    } finally {
      setRemoving(false);
    }
  };

  const studyTitle = lookup?.study.title ?? cached?.title ?? '';
  const { enteredAt: lookupEnteredAt } = existingParticipationDates(
    lookup?.existing_participation,
  );
  const requestedAt = cached?.enteredAt ?? lookupEnteredAt ?? null;
  const requestedDate = requestedAt ? formatDateTimeCompact(requestedAt) : '';
  const entryNote = requestedDate
    ? lookup
      ? tj('waiting.entryNote', {
          kind:
            lookup.code_kind === 'study'
              ? tj('waiting.kindStudy')
              : tj('waiting.kindPersonal'),
          date: requestedDate,
        })
      : tj('waiting.entryNoteDate', { date: requestedDate })
    : null;

  const heading = terminal ? terminalHeading(terminal) : null;
  const steps = nextSteps();

  const statusText = missingToken
    ? tj('waiting.noToken')
    : pollNotice?.kind === 'offline'
      ? tj('waiting.offline')
      : pollNotice?.kind === 'server'
        ? tj('waiting.serverError')
        : pollNotice?.kind === 'http'
          ? pollNotice.message
          : pollPaused
            ? tj('waiting.pollPaused')
            : null;

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.intro}>
        <View style={[styles.icon, terminal ? styles.iconTerminal : null]}>
          <Ionicons
            name={heading ? heading.icon : 'time-outline'}
            size={32}
            color={terminal ? colors.primaryDark : WAITING_ICON_COLOR}
          />
        </View>
        <Text style={typography.title}>
          {heading ? heading.title : tj('waiting.title')}
        </Text>
        <Text style={styles.body}>
          {heading ? heading.body : tj('waiting.body')}
        </Text>
      </View>

      {studyTitle ? (
        <Card style={styles.studyCard}>
          <Text style={styles.studyLabel}>{tj('waiting.studyLabel')}</Text>
          <Text style={styles.studyTitle}>{studyTitle}</Text>
          {entryNote && !terminal ? (
            <Text style={styles.studyNote}>{entryNote}</Text>
          ) : null}
        </Card>
      ) : null}

      {terminal?.kind === 'declined' ? (
        <Card style={styles.removeCard}>
          <Text style={styles.nextTitle}>{tj('waiting.removeTitle')}</Text>
          <Text style={styles.rowBody}>{tj('waiting.removeBody')}</Text>
          <Button
            disabled={removing}
            label={removing ? tj('waiting.removing') : tj('waiting.removeButton')}
            onPress={() => {
              void removeDeclinedFromPhone();
            }}
            variant="secondary"
          />
        </Card>
      ) : null}

      {terminal ? null : (
        <Card style={styles.nextCard}>
          <Text style={styles.nextTitle}>{tj('waiting.nextTitle')}</Text>
          <View style={styles.rows}>
            {steps.map((step) => (
              <View key={step.title} style={styles.row}>
                <View style={styles.rowIcon}>
                  <Ionicons name={step.icon} size={20} color={colors.primary} />
                </View>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{step.title}</Text>
                  <Text style={styles.rowBody}>{step.body}</Text>
                </View>
              </View>
            ))}
          </View>
        </Card>
      )}

      {statusText && !terminal ? (
        <Text style={styles.status}>{statusText}</Text>
      ) : null}

      {pollPaused && !terminal ? (
        <Button
          label={tj('waiting.checkNow')}
          onPress={() => {
            setPollPaused(false);
            setPollNonce((value) => value + 1);
          }}
          variant="secondary"
        />
      ) : null}

      {terminal ? null : <Text style={styles.note}>{tj('waiting.note')}</Text>}

      <View style={styles.spacer} />

      <Button
        label={tj('waiting.openStudies')}
        onPress={() => router.replace('/(tabs)/studies')}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: 20,
    paddingTop: 40,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  intro: {
    alignItems: 'flex-start',
    gap: 14,
  },
  icon: {
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.card,
    backgroundColor: WAITING_ICON_BACKGROUND,
  },
  iconTerminal: {
    backgroundColor: colors.primarySoft,
  },
  body: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  studyCard: {
    gap: 4,
    borderRadius: radii.card,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.xl,
  },
  studyLabel: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  studyTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.2,
    color: colors.text,
  },
  studyNote: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  removeCard: {
    gap: spacing.md,
    borderRadius: radii.card,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.xl,
  },
  nextCard: {
    gap: 14,
    borderRadius: radii.card,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.xl,
  },
  nextTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  rows: {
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
  rowTitle: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  rowBody: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 21,
    color: colors.textBody,
  },
  status: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  note: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 21,
    color: colors.textMuted,
  },
  spacer: {
    flexGrow: 1,
  },
});
