// Study detail screen (/study/[id]).
// Shows status badges, dates, research team, consent link, and state-driven actions (leave, return, erase).

import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { deviceClient, type components } from '@/api/client';
import { apiErrorMessage, networkErrorMessage } from '@/api/errors';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { Note } from '@/components/account/Note';
import { StudyDetailsTabBar } from '@/components/daily/DailyTabBar';
import {
  formatDate,
  formatPeriod,
  teamMembers,
  type TeamMemberLike,
} from '@/components/join/format';
import { BackLink } from '@/components/more/BackLink';
import { Bullets } from '@/components/more/Bullets';
import { SettingsRow } from '@/components/more/SettingsRow';
import { StatusPill, type StatusTone } from '@/components/more/StatusPill';
import { moreHref } from '@/components/more/navigation';
import { tm } from '@/i18n/tm';
import {
  clearStudyQueue,
  deleteParticipationLocal,
  getErasureDue,
  isStudyEnded,
  setErasureDue,
  type ParticipantStatus,
} from '@/state/actions';
import {
  getDeviceToken,
  getParticipation,
  saveParticipation,
  type Participation,
  type ParticipationInput,
} from '@/state/participations';
import { colors, fonts, radii, spacing } from '@/theme';

type ParticipantMe = components['schemas']['ParticipantMeOut'];

type StatusView = { label: string; tone: StatusTone };

export type StudyDetailAction =
  | 'leave'
  | 'return'
  | 'cancel_request'
  | 'erase'
  | 'remove_local'
  | 'open_removed'
  | 'open_erasure';

/**
 * Single action table by participation state for the study detail screen (AP-047).
 *
 * // Examples:
 * // actionsFor('active', false) -> ['leave', 'erase']
 * // actionsFor('active', true) -> ['erase']
 * // actionsFor('withdrawn', false) -> ['return', 'erase']
 * // actionsFor('pending_approval', false) -> ['cancel_request', 'erase']
 * // actionsFor('declined', false) -> ['remove_local']
 * // actionsFor('removed', false) -> ['open_removed']
 * // actionsFor('erasure_scheduled', false) -> ['open_erasure']
 */
export function actionsFor(
  status: ParticipantStatus,
  ended = false,
): StudyDetailAction[] {
  switch (status) {
    case 'active':
      return ended ? ['erase'] : ['leave', 'erase'];
    case 'withdrawn':
      return ended ? ['erase'] : ['return', 'erase'];
    case 'pending_approval':
      return ended ? ['erase'] : ['cancel_request', 'erase'];
    case 'declined':
      return ['remove_local'];
    case 'removed':
      return ['open_removed'];
    case 'erasure_scheduled':
      return ['open_erasure'];
  }
}

type StudyDetailModel = {
  studyId: string;
  title: string;
  description: string | null;
  team: TeamMemberLike[];
  startsOn: string | null;
  endsOn: string | null;
  timezone: string | null;
  studyStatus: string | null;
  status: ParticipantStatus;
  erasureDueAt: string | null;
  erasureRequestedAt: string | null;
};

// Maps live /participation/me response into the screen view model.
function detailFromMe(me: ParticipantMe): StudyDetailModel {
  return {
    studyId: me.study.id,
    title: me.study.title,
    description: me.study.description,
    team: me.study.team,
    startsOn: me.study.starts_on,
    endsOn: me.study.ends_on,
    timezone: me.study.timezone,
    studyStatus: me.study.status,
    status: me.status,
    erasureDueAt: me.erasure_due_at,
    erasureRequestedAt: me.erasure_requested_at,
  };
}

// Offline fallback built from SQLite participation cache plus any stored erasure due date.
function detailFromCache(
  cached: Participation,
  erasureDueAt: string | null,
): StudyDetailModel {
  return {
    studyId: cached.studyId,
    title: cached.title,
    description: cached.description,
    team: cached.team,
    startsOn: cached.startsOn,
    endsOn: cached.endsOn,
    timezone: cached.timezone,
    studyStatus: null,
    status: erasureDueAt ? 'erasure_scheduled' : cached.status,
    erasureDueAt,
    erasureRequestedAt: null,
  };
}

/** Derives status pills next to the study title; erasure_scheduled can coexist with ended. */
function statusPillsFor(detail: StudyDetailModel, ended: boolean): StatusView[] {
  switch (detail.status) {
    case 'pending_approval':
      return [{ label: tm('studies.pending'), tone: 'now' }];
    case 'withdrawn':
      return [{ label: tm('studies.withdrawn'), tone: 'ended' }];
    case 'removed':
      return [{ label: tm('studies.removed'), tone: 'erasing' }];
    case 'declined':
      return [{ label: tm('studies.declined'), tone: 'ended' }];
    case 'erasure_scheduled': {
      const pills: StatusView[] = [];
      if (ended) {
        pills.push({ label: tm('studies.ended'), tone: 'ended' });
      }
      pills.push({
        label: tm('studies.erasing', {
          date: detail.erasureDueAt ? formatDate(detail.erasureDueAt) : '',
        }),
        tone: 'erasing',
      });
      return pills;
    }
    default:
      return ended
        ? [{ label: tm('studies.ended'), tone: 'ended' }]
        : [{ label: tm('studies.active'), tone: 'active' }];
  }
}

// Converts API response into the shape expected by local SQLite saveParticipation.
function rowModel(me: ParticipantMe): ParticipationInput {
  return {
    studyId: me.study.id,
    title: me.study.title,
    description: me.study.description,
    consentText: me.study.consent_text,
    team: me.study.team,
    maxPromptsPerDay: me.study.max_prompts_per_day,
    todayFreeEntryDisplay: me.study.today_free_entry_display,
    status: me.status,
    alias: me.alias,
    startsOn: me.study.starts_on,
    endsOn: me.study.ends_on,
    timezone: me.study.timezone,
  };
}

type SheetKind = 'leave' | 'cancel_request' | 'remove_local' | null;

/** Route wrapper pairing the study details view with the study-scoped bottom tab bar. */
export default function StudyDetailsRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <View style={styles.root}>
      <StudyDetailsScreen id={id} />
      <StudyDetailsTabBar />
    </View>
  );
}

/** Cache-first study detail view with live refresh, offline banner, and confirmation sheets. */
function StudyDetailsScreen({ id }: { id: string | undefined }) {
  const [detail, setDetail] = useState<StudyDetailModel | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Each focus refresh gets a generation so a stale request from before navigation cannot
  // overwrite a newer answer or raise the offline banner after a successful load.
  const requestGeneration = useRef(0);

  /**
   * Hydrates immediately from local cache, then refreshes from /participation/me when online.
   * Shows an offline banner if cached data exists, or an error card if nothing was cached.
   */
  const load = useCallback(async () => {
    if (!id) {
      setLoading(false);
      return;
    }

    const generation = requestGeneration.current + 1;
    requestGeneration.current = generation;
    const current = () => requestGeneration.current === generation;

    // Read SQLite and SecureStore in order so concurrent reads never race on mount.
    const cached = await getParticipation(id).catch(() => null);
    if (!current()) {
      return;
    }
    const cachedDue = await getErasureDue(id).catch(() => null);
    const deviceToken = await getDeviceToken(id).catch(() => null);
    if (!current()) {
      return;
    }

    if (cached) {
      setDetail(detailFromCache(cached, cachedDue));
      setLoading(false);
    }

    setToken(deviceToken);
    // Without a device token we can only display whatever was cached locally.
    if (!deviceToken) {
      if (cached) {
        setOffline(true);
      } else {
        setError(tm('study.loadError'));
      }
      setLoading(false);
      return;
    }

    try {
      const { data, error: apiError, response } = await deviceClient(
        deviceToken,
      ).GET('/api/v1/participation/me');
      if (!current()) {
        return;
      }
      if (!data) {
        // An HTTP answer means the server is reachable: only transport failures are offline.
        if (response?.status) {
          setOffline(false);
          setError(apiErrorMessage(apiError));
        } else if (cached) {
          setOffline(true);
        } else {
          setError(tm('study.loadError'));
        }
        return;
      }

      setDetail(detailFromMe(data));
      setOffline(false);
      setError(null);
      await saveParticipation(rowModel(data)).catch(() => undefined);
      await setErasureDue(data.study.id, data.erasure_due_at).catch(
        () => undefined,
      );
    } catch {
      if (!current()) {
        return;
      }
      if (cached) {
        setOffline(true);
      } else {
        setError(networkErrorMessage());
      }
    } finally {
      if (current()) {
        setLoading(false);
      }
    }
  }, [id]);

  // Re-fetch on focus (e.g. after returning from erasure or consent screens).
  useFocusEffect(
    useCallback(() => {
      void load();
      return () => {
        // Ignore the in-flight response once the screen blurs or unmounts.
        requestGeneration.current += 1;
      };
    }, [load]),
  );

  // Sync a fresh server payload to both component state and SQLite cache.
  const apply = async (next: ParticipantMe) => {
    setDetail(detailFromMe(next));
    setOffline(false);
    await saveParticipation(rowModel(next)).catch(() => undefined);
    await setErasureDue(next.study.id, next.erasure_due_at).catch(
      () => undefined,
    );
  };

  const openSheet = (kind: Exclude<SheetKind, null>) => {
    setSheetError(null);
    setSheet(kind);
  };

  // Block closing the confirmation sheet while an API call is still in flight.
  const closeSheet = () => {
    if (!busy) {
      setSheet(null);
      setSheetError(null);
    }
  };

  /** Withdraws an active participation via /me/leave (reversible via returnToStudy). */
  const leave = async () => {
    if (!token) {
      setSheetError(tm('study.leaveError'));
      return;
    }

    setBusy(true);
    setSheetError(null);
    try {
      const { data, error: apiError } = await deviceClient(token).POST(
        '/api/v1/participation/me/leave',
      );
      if (!data) {
        setSheetError(apiErrorMessage(apiError));
        return;
      }

      await apply(data);
      setSheet(null);
    } catch {
      setSheetError(tm('study.leaveError'));
    } finally {
      setBusy(false);
    }
  };

  /** Cancels a pending_approval join request by scheduling erasure and wiping the study queue. */
  const cancelPendingRequest = async () => {
    if (!token || !detail) {
      setSheetError(tm('study.cancelRequestError'));
      return;
    }

    // The API only allows /me/leave on active participations; pending_approval uses /me/erasure.
    setBusy(true);
    setSheetError(null);
    try {
      const { data, error: apiError } = await deviceClient(token).POST(
        '/api/v1/participation/me/erasure',
        { body: { confirmation: 'APAGAR' } },
      );
      if (!data) {
        setSheetError(apiErrorMessage(apiError));
        return;
      }

      await apply(data);
      await clearStudyQueue(data.study.id).catch(() => undefined);
      setSheet(null);
      router.replace({
        pathname: '/erase/scheduled',
        params: {
          scope: 'study',
          studyId: data.study.id,
          study: data.study.title,
          due: data.erasure_due_at ?? '',
          requested: data.erasure_requested_at ?? '',
        },
      });
    } catch {
      setSheetError(tm('study.cancelRequestError'));
    } finally {
      setBusy(false);
    }
  };

  /** Removes a declined study locally; nothing exists on the server for it. */
  const removeFromPhone = async () => {
    if (!detail) {
      return;
    }

    setBusy(true);
    setSheetError(null);
    try {
      await deleteParticipationLocal(detail.studyId);
      setSheet(null);
      router.replace('/(tabs)/studies');
    } catch {
      setSheetError(tm('study.loadError'));
    } finally {
      setBusy(false);
    }
  };

  /** Re-activates a withdrawn participation via /me/return. */
  const returnToStudy = async () => {
    if (!token) {
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const { data, error: apiError } = await deviceClient(token).POST(
        '/api/v1/participation/me/return',
      );
      if (!data) {
        setError(apiErrorMessage(apiError));
        return;
      }

      await apply(data);
    } catch {
      setError(tm('study.returnError'));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Screen contentStyle={styles.loadingContent} edges={['top']}>
        <StatusBar style="dark" />
        <ActivityIndicator color={colors.primary} size="large" />
        <Text style={styles.loadingText}>{tm('study.loading')}</Text>
      </Screen>
    );
  }

  if (!detail) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <View style={styles.header}>
          <BackLink label={tm('study.back')} onPress={() => router.back()} />
          <Text style={styles.title}>{tm('study.title')}</Text>
        </View>
        <View style={styles.card}>
          <Text style={styles.body}>{error ?? tm('study.loadError')}</Text>
        </View>
      </Screen>
    );
  }

  // Yes, we compute ended client-side too so cached offline views still reflect it.
  const ended = isStudyEnded({
    studyStatus: detail.studyStatus,
    endsOn: detail.endsOn,
    timezone: detail.timezone,
  });
  const pills = statusPillsFor(detail, ended);
  const actions = actionsFor(detail.status, ended);
  // remove_local renders as a standalone secondary button below instead of inside the action card.
  const sectionActions = actions.filter((action) => action !== 'remove_local');
  const canRemoveLocal = actions.includes('remove_local');

  return (
    <Screen contentStyle={styles.content} edges={['top']}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackLink label={tm('study.back')} onPress={() => router.back()} />
        <Text style={styles.title}>{tm('study.title')}</Text>
      </View>

      {offline ? (
        <Note
          body={tm('study.offline')}
          icon="cloud-offline-outline"
          tone="warning"
        />
      ) : null}

      <View style={styles.card}>
        <View style={styles.studyTop}>
          <Text style={styles.studyName}>{detail.title}</Text>
          <View style={styles.pills}>
            {pills.map((pill) => (
              <StatusPill key={pill.label} label={pill.label} tone={pill.tone} />
            ))}
          </View>
        </View>
        {detail.description ? (
          <Text style={styles.body}>{detail.description}</Text>
        ) : null}
        <Text style={styles.period}>
          {formatPeriod(detail.startsOn, detail.endsOn)}
        </Text>
        {detail.status === 'pending_approval' ? (
          <Text style={styles.body}>{tm('study.pendingBody')}</Text>
        ) : null}
      </View>

      <View style={styles.teamCard}>
        <Text style={styles.sectionLabel}>{tm('study.team')}</Text>
        {teamMembers(detail.team).map((member, index) => (
          <View
            key={`${member.email ?? member.name ?? index}`}
            style={styles.teamMember}
          >
            <Text style={styles.teamValue}>{member.name || member.email}</Text>
            {member.name && member.email ? (
              <Text style={styles.teamEmail}>{member.email}</Text>
            ) : null}
          </View>
        ))}
      </View>

      <Pressable
        accessibilityLabel={tm('study.rereadConsent')}
        accessibilityRole="button"
        onPress={() =>
          router.push(
            moreHref(`/study/consent?studyId=${encodeURIComponent(detail.studyId)}`),
          )
        }
        style={({ pressed }) => [styles.consentRow, pressed && styles.pressed]}
      >
        <Ionicons
          name="document-text-outline"
          size={20}
          color={colors.textMuted}
        />
        <Text style={styles.consentLabel}>{tm('study.rereadConsent')}</Text>
        <Ionicons
          name="chevron-forward"
          size={20}
          color={colors.textMuted}
        />
      </Pressable>

      {sectionActions.length > 0 ? (
        <View style={styles.leaveSection}>
          <Text style={styles.sectionLabel}>{tm('study.leaveOrErase')}</Text>
          <View style={styles.actionsCard}>
            {sectionActions.map((action, index) => {
              const divider = index < sectionActions.length - 1;
              switch (action) {
                case 'return':
                  return (
                    <SettingsRow
                      key={action}
                      divider={divider}
                      icon="return-down-back-outline"
                      onPress={() => {
                        void returnToStudy();
                      }}
                      subtitle={
                        busy ? tm('study.returning') : tm('study.returnBody')
                      }
                      title={tm('study.return')}
                    />
                  );
                case 'leave':
                  return (
                    <SettingsRow
                      key={action}
                      divider={divider}
                      icon="log-out-outline"
                      onPress={() => openSheet('leave')}
                      subtitle={tm('study.leaveBody')}
                      title={tm('study.leave')}
                    />
                  );
                case 'cancel_request':
                  return (
                    <SettingsRow
                      key={action}
                      divider={divider}
                      icon="close-circle-outline"
                      onPress={() => openSheet('cancel_request')}
                      subtitle={tm('study.cancelRequestBody')}
                      title={tm('study.cancelRequest')}
                    />
                  );
                case 'open_removed':
                  return (
                    <SettingsRow
                      key={action}
                      divider={divider}
                      icon="person-remove-outline"
                      onPress={() =>
                        router.push({
                          pathname: '/study/removed',
                          params: { id: detail.studyId },
                        })
                      }
                      subtitle={tm('study.openRemovedBody')}
                      title={tm('study.openRemoved')}
                    />
                  );
                case 'open_erasure':
                  return (
                    <SettingsRow
                      key={action}
                      divider={divider}
                      icon="refresh-outline"
                      onPress={() =>
                        router.push({
                          pathname: '/erase/scheduled',
                          params: {
                            scope: 'study',
                            studyId: detail.studyId,
                            study: detail.title,
                            due: detail.erasureDueAt ?? '',
                            requested: detail.erasureRequestedAt ?? '',
                          },
                        })
                      }
                      subtitle={tm('study.cancelErasureBody')}
                      title={tm('study.cancelErasure')}
                    />
                  );
                case 'erase':
                  return (
                    <SettingsRow
                      key={action}
                      danger
                      divider={divider}
                      icon="trash-outline"
                      onPress={() =>
                        router.push(moreHref(`/erase/${detail.studyId}`))
                      }
                      subtitle={tm('study.eraseBody')}
                      title={tm('study.erase')}
                    />
                  );
                default:
                  return null;
              }
            })}
          </View>
        </View>
      ) : null}

      {canRemoveLocal ? (
        <View style={styles.card}>
          <Text style={styles.body}>{tm('study.removeLocalBody')}</Text>
          <Button
            label={tm('study.removeLocal')}
            onPress={() => openSheet('remove_local')}
            variant="secondary"
          />
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Text style={styles.version}>{tm('settings.version')}</Text>

      <ConfirmSheet
        body={tm('study.leaveConfirmBody')}
        cancelLabel={tm('common.cancel')}
        confirmLabel={busy ? tm('study.leaving') : tm('study.leaveConfirm')}
        disabled={busy}
        error={sheetError}
        onCancel={closeSheet}
        onConfirm={() => {
          void leave();
        }}
        title={tm('study.leaveTitle')}
        tone="danger"
        visible={sheet === 'leave'}
      >
        <Bullets
          items={[
            tm('study.leaveB1'),
            tm('study.leaveB2'),
            tm('study.leaveB3'),
          ]}
        />
      </ConfirmSheet>

      <ConfirmSheet
        body={tm('study.cancelRequestConfirmBody')}
        cancelLabel={tm('common.cancel')}
        confirmLabel={
          busy
            ? tm('study.cancellingRequest')
            : tm('study.cancelRequestConfirm')
        }
        disabled={busy}
        error={sheetError}
        onCancel={closeSheet}
        onConfirm={() => {
          void cancelPendingRequest();
        }}
        title={tm('study.cancelRequestTitle')}
        tone="danger"
        visible={sheet === 'cancel_request'}
      />

      <ConfirmSheet
        body={tm('study.removeLocalConfirmBody')}
        cancelLabel={tm('common.cancel')}
        confirmLabel={
          busy ? tm('study.removingLocal') : tm('study.removeLocalConfirm')
        }
        disabled={busy}
        error={sheetError}
        onCancel={closeSheet}
        onConfirm={() => {
          void removeFromPhone();
        }}
        title={tm('study.removeLocalTitle')}
        tone="dark"
        visible={sheet === 'remove_local'}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    gap: spacing.md,
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  loadingContent: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  loadingText: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textMuted,
  },
  header: {
    gap: 2,
    paddingBottom: 0,
    marginBottom: -spacing.xs,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.28,
    color: colors.text,
  },
  card: {
    gap: 10,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    padding: spacing.lg,
    backgroundColor: colors.surface,
  },
  studyTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  studyName: {
    minWidth: 0,
    flex: 1,
    fontFamily: fonts.extrabold,
    fontSize: 20,
    lineHeight: 26,
    color: colors.text,
  },
  pills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6,
  },
  period: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  body: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textBody,
  },
  teamCard: {
    gap: 4,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    padding: spacing.lg,
    backgroundColor: colors.surface,
  },
  teamMember: {
    gap: 2,
  },
  teamValue: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  teamEmail: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.primary,
  },
  sectionLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0.78,
    textTransform: 'uppercase',
    color: colors.textMuted,
  },
  consentRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
  },
  consentLabel: {
    minWidth: 0,
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  leaveSection: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  actionsCard: {
    overflow: 'hidden',
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  error: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  version: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textMuted,
  },
  pressed: {
    opacity: 0.8,
  },
});
