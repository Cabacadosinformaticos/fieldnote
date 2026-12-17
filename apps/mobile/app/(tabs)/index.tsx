// Today tab: main daily screen showing the focused study's open prompt, free entries,
// participation state notices, and offline sync status.
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import {
  AppState,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { FreeEntrySection } from '@/components/daily/FreeEntrySection';
import { SyncStatus } from '@/components/daily/SyncStatus';
import { captureTypeIcons, captureTypeLabelKeys } from '@/components/daily/captureType';
import {
  clockOf,
  longDateToday,
} from '@/components/daily/entryFormat';
import { studyLineOf } from '@/components/daily/studyLine';
import { studyStateOf } from '@/components/more/studyState';
import { td } from '@/i18n/td';
import type { DailyTranslationKey } from '@/i18n/daily';
import {
  notificationNavigationReady,
  startNotifications,
} from '@/notifications';
import { syncLocalPlan } from '@/notifications/localPlan';
import { startQueue } from '@/queue';
import { recordPromptShown } from '@/queue/promptEvents';
import { cacheFreeEntry, forgetFreeEntry, loadTodayPrompts } from '@/queue/prompts';
import type { FreeEntryActivity, PromptActivity } from '@/queue/types';
import type {
  Participation,
  ParticipationStatus,
} from '@/state/participations';
import {
  subscribeParticipationChanged,
} from '@/state/participationEvents';
import { useStudyFocus } from '@/state/studyFocus';
import { colors, fonts, radii, spacing } from '@/theme';

// Formats when the prompt went out or is scheduled, falling back to an open-window label.
function requestedAt(activity: PromptActivity): string {
  if (activity.sentAt) {
    return td('today.requestAsked', { time: clockOf(activity.sentAt) });
  }
  if (activity.scheduledAt) {
    return td('today.requestScheduled', {
      time: clockOf(activity.scheduledAt),
    });
  }
  return td('today.requestOpen');
}

// Joins the allowed capture types into a readable "X or Y" hint for the prompt card.
function typeLabels(activity: PromptActivity): string {
  if (activity.captureTypes.length === 0) {
    return td('today.unsupportedTypes');
  }
  return activity.captureTypes
    .map((type) => td(captureTypeLabelKeys[type]))
    .join(td('common.listOr'));
}

// Maps non-active participation statuses to the explanation key shown on Today.
function statusMessage(status: ParticipationStatus): DailyTranslationKey {
  switch (status) {
    case 'pending_approval':
      return 'today.status.pending_approval';
    case 'declined':
      return 'today.status.declined';
    case 'withdrawn':
      return 'today.status.withdrawn';
    case 'removed':
      return 'today.status.removed';
    case 'erasure_scheduled':
      return 'today.status.erasure_scheduled';
    default:
      return 'today.status.pending_approval';
  }
}

// Main daily landing tab after onboarding or study join.
export default function TodayScreen() {
  const { focusedStudyId } = useStudyFocus();
  const [activities, setActivities] = useState<PromptActivity[]>([]);
  const [freeActivities, setFreeActivities] = useState<FreeEntryActivity[]>([]);
  const [participations, setParticipations] = useState<Participation[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [studyStatuses, setStudyStatuses] = useState<Record<string, string>>({});

  // Pulls today's prompts (API + cached fallback) and syncs local notification plan when online.
  const load = useCallback(async () => {
    try {
      const result = await loadTodayPrompts({ refreshDisplay: true });
      // The prompt is on Today now, so its first appearance is reported (FR-19). The write is
      // queued on the phone and never blocks or fails the screen.
      for (const activity of result.activities) {
        if (activity.promptId) {
          void recordPromptShown(activity.studyId, activity.promptId).catch(
            () => undefined,
          );
        }
      }
      setActivities(result.activities);
      setFreeActivities(result.freeActivities);
      setParticipations(result.participations);
      setStudyStatuses(result.studyStatuses);
      // Only refresh local notification triggers when online so offline mode keeps the last valid plan.
      if (!result.offline) {
        void syncLocalPlan();
      }
    } catch {
      // The cached request stays on screen; the sync indicator reports the connection.
    } finally {
      setLoading(false);
    }
  }, []);

  // Boot background queue and notification listeners once Today mounts.
  useEffect(() => {
    startQueue();
    startNotifications();
    // The Today tab is mounted only after the root redirect has run, so a notification can now
    // push its record screen without being replaced.
    notificationNavigationReady();
  }, []);

  // Reload prompts when returning from background or when another screen updates a participation.
  useEffect(() => {
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void load();
      }
    });
    const unsubscribe = subscribeParticipationChanged(() => {
      void load();
    });
    return () => {
      appState.remove();
      unsubscribe();
    };
  }, [load]);

  // Also reload on tab focus so answered prompts disappear immediately after /record.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Pull-to-refresh handler; keeps the spinner tied to the reload promise.
  // Note: refreshing is separate from loading so pull-to-refresh doesn't blank the current cards.
  const refresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const active = participations.filter(
    (participation) => participation.status === 'active',
  );
  // The studies tab chooses which study Today shows; without a choice, the first active one.
  const primaryParticipation =
    participations.find(
      (participation) => participation.studyId === focusedStudyId,
    ) ??
    active[0] ??
    participations[0];
  const primaryState = primaryParticipation
    ? studyStateOf(
        primaryParticipation,
        studyStatuses[primaryParticipation.studyId],
        new Date(),
      )
    : null;
  const focusedActive = primaryState === 'active';
  // Today shows one study and one request; the Studies tab counts the requests of other studies.
  const primary = activities.find(
    (activity) => activity.studyId === primaryParticipation?.studyId,
  );
  // The researcher chooses what Today shows below an open request.
  const todayFreeEntryDisplay =
    primaryParticipation?.todayFreeEntryDisplay ?? 'both';
  const visibleFreeActivities = primaryParticipation
    ? freeActivities.filter(
        (activity) => activity.studyId === primaryParticipation.studyId,
      )
    : freeActivities;

  // Opens the recorder for a scheduled prompt; ignores activities with no supported capture type on this build.
  const openActivity = (activity: PromptActivity) => {
    if (activity.captureTypes.length === 0) {
      return;
    }
    // An activity can be both prompted and free; this answer belongs to the prompt.
    void forgetFreeEntry(activity.id).catch(() => undefined);
    router.push({
      pathname: '/record/[activityId]',
      params: activity.promptId
        ? { activityId: activity.id, promptId: activity.promptId }
        : { activityId: activity.id },
    });
  };

  // Caches the free-entry activity metadata first so /record can open it offline too.
  const openFreeEntry = (activity: FreeEntryActivity) => {
    if (activity.captureTypes.length === 0) {
      return;
    }
    void cacheFreeEntry(activity)
      .catch(() => undefined)
      .then(() => {
        router.push({
          pathname: '/record/[activityId]',
          params: { activityId: activity.id },
        });
      });
  };

  // Routes the user to the status-specific screen when the focused study isn't currently active.
  const openParticipationState = () => {
    if (!primaryParticipation) {
      return;
    }

    switch (primaryParticipation.status) {
      case 'pending_approval':
      case 'declined':
        router.push({
          pathname: '/join/waiting',
          params: { studyId: primaryParticipation.studyId },
        });
        return;
      case 'withdrawn':
        router.push({
          pathname: '/study/[id]',
          params: { id: primaryParticipation.studyId },
        });
        return;
      case 'removed':
        router.push({
          pathname: '/study/removed',
          params: { id: primaryParticipation.studyId },
        });
        return;
      case 'erasure_scheduled':
        router.push({
          pathname: '/erase/scheduled',
          params: {
            scope: 'study',
            studyId: primaryParticipation.studyId,
            study: primaryParticipation.title,
          },
        });
        return;
      default:
        router.push({
          pathname: '/study/ended',
          params: { id: primaryParticipation.studyId },
        });
    }
  };

  return (
    <Screen
      contentStyle={styles.content}
      edges={['top']}
      onRefresh={() => {
        void refresh();
      }}
      refreshing={refreshing}
    >
      <StatusBar style="dark" />

      <View style={styles.header}>
        <Text numberOfLines={1} style={styles.studyLine}>
          {studyLineOf(primaryParticipation, focusedActive)}
        </Text>
        <View style={styles.headerRow}>
          <View style={styles.headerText}>
            <Text style={styles.title}>{td('today.title')}</Text>
            <Text style={styles.date}>{longDateToday()}</Text>
          </View>
          <SyncStatus />
        </View>
      </View>

      {loading ? (
        <View style={styles.loadingCard}>
          <ActivityIndicator color={colors.primaryDark} />
          <Text style={styles.loadingText}>{td('today.loading')}</Text>
        </View>
      ) : null}

      {!loading && participations.length === 0 ? (
        <View style={styles.emptyCard}>
          <View style={styles.emptyIcon}>
            <Ionicons name="leaf-outline" size={28} color={colors.primaryDark} />
          </View>
          <Text style={styles.emptyTitle}>{td('today.noStudyTitle')}</Text>
          <Text style={styles.emptyBody}>{td('today.noStudyBody')}</Text>
          <Button
            label={td('today.enterStudy')}
            onPress={() => router.push('/join/code')}
          />
        </View>
      ) : null}

      {!loading &&
      participations.length > 0 &&
      primaryState === 'active' &&
      !primary &&
      visibleFreeActivities.length > 0 ? (
        <FreeEntrySection
          activities={visibleFreeActivities}
          main
          onOpen={openFreeEntry}
        />
      ) : null}

      {!loading &&
      primaryParticipation &&
      primaryState === 'ended' ? (
        <View style={styles.noRequestCard}>
          <View style={styles.noRequestIcon}>
            <Ionicons
              name="checkmark-circle-outline"
              size={24}
              color={colors.primaryDark}
            />
          </View>
          <View style={styles.noRequestText}>
            <Text style={styles.noRequestTitle}>{td('today.endedTitle')}</Text>
            <Text style={styles.noRequestBody}>{td('today.endedBody')}</Text>
            <Button
              label={td('today.endedAction')}
              onPress={() =>
                router.push({
                  pathname: '/study/ended',
                  params: { id: primaryParticipation.studyId },
                })
              }
              variant="secondary"
            />
          </View>
        </View>
      ) : null}

      {!loading &&
      primaryParticipation &&
      primaryState !== 'active' &&
      primaryState !== 'ended' ? (
        <View style={styles.noRequestCard}>
          <View style={styles.noRequestIcon}>
            <Ionicons name="information-circle-outline" size={24} color={colors.primaryDark} />
          </View>
          <View style={styles.noRequestText}>
            <Text style={styles.noRequestBody}>
              {td(statusMessage(primaryParticipation.status))}
            </Text>
            <Button
              label={td('today.statusAction')}
              onPress={openParticipationState}
              variant="secondary"
            />
          </View>
        </View>
      ) : null}

      {!loading &&
      participations.length > 0 &&
      primaryState === 'active' &&
      !primary ? (
        <View style={styles.noRequestCard}>
          <View style={styles.noRequestIcon}>
            <Ionicons
              name={
                focusedActive
                  ? 'notifications-outline'
                  : 'hourglass-outline'
              }
              size={24}
              color={colors.primaryDark}
            />
          </View>
          <View style={styles.noRequestText}>
            <Text style={styles.noRequestTitle}>
              {td('today.noRequestTitle')}
            </Text>
            <Text style={styles.noRequestBody}>
              {td('today.noRequestBody')}
            </Text>
          </View>
        </View>
      ) : null}

      {primary && primaryState === 'active' ? (
        <View style={styles.requestCard}>
          <Text style={styles.asked}>{requestedAt(primary)}</Text>
          <Text style={styles.requestTitle}>{primary.title}</Text>
          <Text style={styles.requestBody}>
            {primary.instructions || td('record.noInstructions')}
          </Text>

          <View style={styles.spacer} />

          <View style={styles.meta}>
            <View style={styles.metaRow}>
              <Ionicons
                name={
                  primary.captureTypes[0]
                    ? captureTypeIcons[primary.captureTypes[0]]
                    : 'help-circle-outline'
                }
                size={20}
                color={colors.white}
              />
              <Text style={styles.metaText}>
                {td('today.requestMeta', {
                  types: typeLabels(primary),
                  minutes: primary.expectedMinutes,
                })}
              </Text>
            </View>
            <View style={styles.metaRow}>
              <Ionicons name="time-outline" size={20} color={colors.white} />
              <Text style={[styles.metaText, styles.metaTextStrong]}>
                {td('today.closesAt', { time: clockOf(primary.closesAt) })}
              </Text>
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityState={{
              disabled: primary.captureTypes.length === 0,
            }}
            disabled={primary.captureTypes.length === 0}
            onPress={() => openActivity(primary)}
            style={({ pressed }) => [
              styles.answerButton,
              primary.captureTypes.length === 0 && styles.answerDisabled,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.answerLabel}>
              {primary.captureTypes.length === 0
                ? td('today.unsupportedAnswer')
                : td('today.answerNow')}
            </Text>
            <Ionicons name="arrow-forward" size={22} color={colors.text} />
          </Pressable>
        </View>
      ) : null}

      {!loading &&
      primary &&
      primaryState === 'active' &&
      todayFreeEntryDisplay !== 'request_only' &&
      (todayFreeEntryDisplay === 'notice' ||
        visibleFreeActivities.length === 0) ? (
        <FreeEntrySection
          activities={[]}
          main={false}
          unavailable
          onOpen={openFreeEntry}
        />
      ) : null}

      {!loading &&
      primary &&
      primaryState === 'active' &&
      todayFreeEntryDisplay === 'both' &&
      visibleFreeActivities.length > 0 ? (
        <FreeEntrySection
          activities={visibleFreeActivities}
          main={false}
          onOpen={openFreeEntry}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.lg,
    gap: spacing.md,
  },
  header: {
    gap: 2,
    paddingBottom: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  studyLine: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.28,
    color: colors.text,
  },
  date: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  loadingCard: {
    minHeight: 160,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  loadingText: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textMuted,
  },
  // The open request and the free entry share the screen at about 70/30.
  requestCard: {
    flexGrow: 7,
    flexBasis: 0,
    minHeight: 360,
    paddingTop: spacing.xxl,
    paddingHorizontal: 22,
    paddingBottom: 22,
    borderRadius: radii.hero,
    backgroundColor: colors.primaryDark,
  },
  asked: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.white,
    opacity: 0.85,
  },
  requestTitle: {
    marginTop: 14,
    fontFamily: fonts.extrabold,
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.32,
    color: colors.white,
  },
  requestBody: {
    marginTop: 14,
    fontFamily: fonts.regular,
    fontSize: 18,
    lineHeight: 27,
    color: colors.white,
    opacity: 0.95,
  },
  spacer: {
    flexGrow: 1,
    minHeight: spacing.xl,
  },
  meta: {
    gap: spacing.sm,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  metaText: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.white,
    opacity: 0.95,
  },
  metaTextStrong: {
    fontFamily: fonts.bold,
  },
  answerButton: {
    height: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginTop: 14,
    borderRadius: radii.xl,
    backgroundColor: colors.accent,
  },
  answerDisabled: {
    opacity: 0.5,
  },
  answerLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 20,
    lineHeight: 26,
    color: colors.text,
  },
  noRequestCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingVertical: 18,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.card,
    backgroundColor: colors.primarySoft,
  },
  noRequestIcon: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    backgroundColor: colors.surface,
  },
  noRequestText: {
    flex: 1,
    gap: 2,
  },
  noRequestTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  noRequestBody: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 22,
    color: colors.textBody,
  },
  emptyCard: {
    gap: spacing.md,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 28,
    backgroundColor: colors.primarySoft,
  },
  emptyTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 24,
    lineHeight: 30,
    color: colors.text,
  },
  emptyBody: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  pressed: {
    opacity: 0.82,
  },
});
