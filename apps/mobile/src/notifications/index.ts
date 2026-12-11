import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { Linking } from 'react-native';

import { deviceClientForStudy } from '@/api/client';
import { showTopBanner } from '@/components/TopBanner';
import { ta } from '@/i18n/ta';
import { td } from '@/i18n/td';
import { listAnsweredPromptIds } from '@/queue/outbox';
import { recordPromptShown } from '@/queue/promptEvents';
import {
  cachedActivityForPrompt,
  refreshPromptCache,
} from '@/queue/prompts';
import { getPoolCredential, updatePoolMember } from '@/state/actions';
import { emitParticipationChanged } from '@/state/participationEvents';
import {
  listParticipations,
  onParticipationStatusChange,
  saveParticipation,
} from '@/state/participations';
import { focusStudyOutsideReact } from '@/state/studyFocus';

import {
  cancelLocalNotification,
  cancelStudyLocalNotifications,
  syncLocalPlan,
} from './localPlan';
import { ensureDefaultNotificationChannel } from './permission';

type EasExtra = {
  eas?: {
    projectId?: unknown;
  };
};

let started = false;
// Opening a prompt from a notification before the first screen has settled lets the redirect
// from the root route replace the record screen with Today. The navigation waits for the Today
// screen to mount, which only happens after that redirect.
let navigationReady = false;
let pendingPromptId: string | null = null;
let pendingDecisionStudyId: string | null = null;
let pendingPoolInvitationId: string | null = null;
const handledNotifications = new Set<string>();
// Tracks prompts already announced in the foreground this session so a push arriving right after
// a local notification (or vice versa) never flashes a second banner for the same prompt.
const foregroundNotifiedPrompts = new Set<string>();

function projectId(): string | null {
  const extra = Constants.expoConfig?.extra as EasExtra | undefined;
  const value = extra?.eas?.projectId;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

async function registerForParticipation(
  studyId: string,
  pushToken: string,
): Promise<void> {
  const client = await deviceClientForStudy(studyId).catch(() => null);
  if (!client) {
    return;
  }
  await client
    .PUT('/api/v1/participation/me/push-token', {
      body: { push_token: pushToken },
    })
    .catch(() => undefined);
}

/** Reads the Expo push token without ever showing an OS permission prompt. */
export async function getExpoPushTokenSilently(): Promise<string | null> {
  const id = projectId();
  if (!id) {
    return null;
  }

  const permission = await Notifications.getPermissionsAsync().catch(
    () => null,
  );
  if (!permission?.granted) {
    return null;
  }

  return Notifications.getExpoPushTokenAsync({ projectId: id })
    .then((result) => result.data)
    .catch(() => null);
}

/**
 * Registers the phone silently. The OS dialog is only shown from the explicit "Permitir avisos"
 * action, so a participant who has not granted permission is never asked at launch.
 */
async function registerPushTokens(): Promise<void> {
  const token = await getExpoPushTokenSilently();
  if (!token) {
    return;
  }

  const participations = await listParticipations().catch(() => []);
  for (const participation of participations) {
    await registerForParticipation(participation.studyId, token);
  }

  const poolCredential = await getPoolCredential().catch(() => null);
  if (poolCredential) {
    await updatePoolMember(poolCredential, { push_token: token }).catch(
      () => undefined,
    );
  }
}

/**
 * Asks for the OS permission from the "Permitir avisos" button. When Android no longer lets the
 * app ask, the only way to turn notifications on is the system settings, so it opens them and
 * returns true so the screen stays there for the participant to try again on the way back.
 */
export async function enableNotifications(): Promise<boolean> {
  await ensureDefaultNotificationChannel();
  const permission = await Notifications.getPermissionsAsync().catch(
    () => null,
  );

  if (!permission?.granted) {
    if (permission?.canAskAgain === false) {
      await Linking.openSettings().catch(() => undefined);
      return true;
    }

    const granted = await Notifications.requestPermissionsAsync()
      .then((response) => response.granted)
      .catch(() => false);
    if (!granted) {
      return false;
    }
  }

  await registerPushTokens().catch(() => undefined);
  void syncLocalPlan({ force: true });
  return false;
}

/**
 * Called when the first screen with the tabs has mounted. Only then can a prompt pushed by a
 * notification keep the record screen on top instead of being replaced by the Today redirect.
 */
export function notificationNavigationReady(): void {
  navigationReady = true;
  const promptId = pendingPromptId;
  pendingPromptId = null;
  if (promptId) {
    void openPrompt(promptId);
  }
  const studyId = pendingDecisionStudyId;
  pendingDecisionStudyId = null;
  if (studyId) {
    void openParticipationDecision(studyId);
  }
  const poolInvitationId = pendingPoolInvitationId;
  pendingPoolInvitationId = null;
  if (poolInvitationId) {
    openPoolInvitation(poolInvitationId);
  }
  // A response that launched the app is not readable this early at the root layout; it only
  // becomes available once the first screen is mounted. Ask again here, where it is.
  void Notifications.getLastNotificationResponseAsync()
    .then((response) => (response ? handleResponse(response) : undefined))
    .catch(() => undefined);
}

async function openPrompt(promptId: string): Promise<void> {
  if (!navigationReady) {
    pendingPromptId = promptId;
    return;
  }

  const cached = await cachedActivityForPrompt(promptId).catch(() => null);
  const answered = await listAnsweredPromptIds().catch(() => new Set<string>());
  if (answered.has(promptId)) {
    showTopBanner({
      icon: 'checkmark-circle-outline',
      title: td('notification.answeredTitle'),
      body: td('notification.answeredBody'),
      key: `prompt:${promptId}`,
    });
    router.replace('/(tabs)');
    return;
  }

  const refreshed = await refreshPromptCache().catch(() => null);
  const activity =
    refreshed?.prompts.find((item) => item.promptId === promptId) ??
    (refreshed?.online
      ? null
      : cached &&
          Number.isFinite(Date.parse(cached.closesAt)) &&
          Date.parse(cached.closesAt) >= Date.now()
        ? cached
        : null);

  if (!activity) {
    // The local close time distinguishes an answered prompt from one that has expired.
    if (refreshed?.online) {
      const closed =
        cached !== null &&
        Number.isFinite(Date.parse(cached.closesAt)) &&
        Date.parse(cached.closesAt) < Date.now();
      showTopBanner({
        icon: 'time-outline',
        title: closed
          ? td('notification.closedTitle')
          : td('notification.unavailableTitle'),
        body: closed
          ? td('notification.closedBody')
          : td('notification.unavailableBody'),
        key: `prompt:${promptId}`,
      });
    } else {
      showTopBanner({
        icon: 'cloud-offline-outline',
        title: td('notification.unavailableTitle'),
        body: td('notification.unavailableBody'),
        key: `prompt:${promptId}`,
      });
    }
    router.replace('/(tabs)');
    return;
  }

  focusStudyOutsideReact(activity.studyId);
  router.push({
    pathname: '/record/[activityId]',
    params: activity.promptId
      ? { activityId: activity.id, promptId: activity.promptId }
      : { activityId: activity.id },
  });
}

function decisionStudyIdFrom(data: unknown): string | null {
  if (!data || typeof data !== 'object') {
    return null;
  }
  const record = data as Record<string, unknown>;
  return record.kind === 'participation_decision' &&
    typeof record.study_id === 'string'
    ? record.study_id
    : null;
}

function poolInvitationIdFrom(data: unknown): string | null {
  if (!data || typeof data !== 'object') {
    return null;
  }
  const record = data as Record<string, unknown>;
  if (record.kind !== 'pool_invitation') {
    return null;
  }
  if (typeof record.invitation_id === 'string' && record.invitation_id.length > 0) {
    return record.invitation_id;
  }
  if (typeof record.invitationId === 'string' && record.invitationId.length > 0) {
    return record.invitationId;
  }
  return null;
}

function openPoolInvitation(invitationId: string): void {
  if (!navigationReady) {
    pendingPoolInvitationId = invitationId;
    return;
  }

  router.push({
    pathname: '/pool/invite',
    params: { invitationId },
  });
}

async function openParticipationDecision(studyId: string): Promise<void> {
  if (!navigationReady) {
    pendingDecisionStudyId = studyId;
    return;
  }

  try {
    const client = await deviceClientForStudy(studyId);
    if (!client) {
      showTopBanner({
        icon: 'cloud-offline-outline',
        title: td('notification.unavailableTitle'),
        body: td('notification.unavailableBody'),
        key: `participation:${studyId}`,
      });
      return;
    }

    const { data } = await client.GET('/api/v1/participation/me');
    if (!data) {
      showTopBanner({
        icon: 'cloud-offline-outline',
        title: td('notification.unavailableTitle'),
        body: td('notification.unavailableBody'),
        key: `participation:${studyId}`,
      });
      return;
    }

    await saveParticipation({
      studyId: data.study.id,
      title: data.study.title,
      description: data.study.description,
      team: data.study.team,
      maxPromptsPerDay: data.study.max_prompts_per_day,
      todayFreeEntryDisplay: data.study.today_free_entry_display,
      status: data.status,
      alias: data.alias,
      startsOn: data.study.starts_on,
      endsOn: data.study.ends_on,
      timezone: data.study.timezone,
    });
    emitParticipationChanged();

    if (data.status === 'active') {
      focusStudyOutsideReact(studyId);
      router.replace('/(tabs)');
    } else {
      router.push({
        pathname: '/join/waiting',
        params: { studyId },
      });
    }
  } catch {
    showTopBanner({
      icon: 'cloud-offline-outline',
      title: td('notification.unavailableTitle'),
      body: td('notification.unavailableBody'),
      key: `participation:${studyId}`,
    });
  }
}

/**
 * A notification shown in the foreground makes the prompt visible, so its first appearance is
 * reported even if Today has not refreshed yet. A missing prompt or study only skips the report.
 */
async function reportForegroundShown(promptId: string): Promise<void> {
  try {
    let activity = await cachedActivityForPrompt(promptId);
    if (!activity) {
      const refreshed = await refreshPromptCache();
      activity =
        refreshed.prompts.find((item) => item.promptId === promptId) ?? null;
    }
    if (activity) {
      await recordPromptShown(activity.studyId, promptId);
    }
  } catch {
    // Reporting is best effort and must never disturb the banner.
  }
}

function promptIdFrom(data: unknown): string | null {
  if (!data || typeof data !== 'object') {
    return null;
  }
  const record = data as Record<string, unknown>;
  if (typeof record.prompt_id === 'string') {
    return record.prompt_id;
  }
  if (typeof record.promptId === 'string') {
    return record.promptId;
  }
  return null;
}

function isReplanNotification(data: unknown): boolean {
  if (!data || typeof data !== 'object') {
    return false;
  }
  const record = data as Record<string, unknown>;
  return (
    record.kind === 'replan' ||
    record.kind === 'plan_updated' ||
    record.replan === true
  );
}

async function handleResponse(
  response: Notifications.NotificationResponse,
): Promise<void> {
  const request = response.notification.request;
  if (handledNotifications.has(request.identifier)) {
    return;
  }
  handledNotifications.add(request.identifier);

  const poolInvitationId = poolInvitationIdFrom(request.content.data);
  if (poolInvitationId) {
    openPoolInvitation(poolInvitationId);
  } else {
    const studyId = decisionStudyIdFrom(request.content.data);
    if (studyId) {
      await openParticipationDecision(studyId);
    } else {
      const promptId = promptIdFrom(request.content.data);
      if (promptId) {
        void cancelLocalNotification(promptId, {
          excludeNotificationId: request.identifier,
        });
        await openPrompt(promptId);
      }
    }
  }
  await Notifications.clearLastNotificationResponseAsync().catch(
    () => undefined,
  );
}

export function startNotifications(): void {
  if (started) {
    return;
  }
  started = true;

  void ensureDefaultNotificationChannel();

  onParticipationStatusChange((studyId, status) => {
    if (status === 'active') {
      void syncLocalPlan({ force: true });
    } else {
      void cancelStudyLocalNotifications(studyId);
    }
  });

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: false,
      shouldShowList: false,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });

  Notifications.addNotificationReceivedListener((notification) => {
    // Only the prompt id is trusted; the banner text is always generic.
    const data = notification.request.content.data;
    if (isReplanNotification(data)) {
      void syncLocalPlan({ force: true });
      return;
    }

    const poolInvitationId = poolInvitationIdFrom(data);
    if (poolInvitationId) {
      showTopBanner({
        icon: 'mail-outline',
        title: ta('poolInvite.notificationTitle'),
        body: ta('poolInvite.notificationBody'),
        action: {
          label: ta('poolInvite.notificationView'),
          onPress: () => {
            openPoolInvitation(poolInvitationId);
          },
        },
        key: `pool:${poolInvitationId}`,
      });
      return;
    }

    const studyId = decisionStudyIdFrom(data);
    if (studyId) {
      showTopBanner({
        icon: 'notifications-outline',
        title: td('notification.participationDecisionTitle'),
        body: td('notification.participationDecisionBody'),
        action: {
          label: td('notification.view'),
          onPress: () => {
            void openParticipationDecision(studyId);
          },
        },
        key: `participation:${studyId}`,
      });
      return;
    }

    const promptId = promptIdFrom(data);
    if (promptId) {
      void cancelLocalNotification(promptId, {
        excludeNotificationId: notification.request.identifier,
      });
      if (foregroundNotifiedPrompts.has(promptId)) {
        return;
      }
      foregroundNotifiedPrompts.add(promptId);
      void reportForegroundShown(promptId);
    }
    showTopBanner({
      icon: 'notifications-outline',
      title: td('notification.foregroundTitle'),
      body: td('notification.foregroundBody'),
      action: promptId
        ? {
            label: td('notification.open'),
            onPress: () => {
              void openPrompt(promptId);
            },
          }
        : undefined,
      key: promptId ? `prompt:${promptId}` : undefined,
    });
  });

  Notifications.addNotificationResponseReceivedListener((response) => {
    void handleResponse(response);
  });

  void registerPushTokens().catch(() => undefined);
  void syncLocalPlan();
}
