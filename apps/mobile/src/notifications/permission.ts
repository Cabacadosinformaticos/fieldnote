// Android notification channel setup and OS permission state helpers.
import {
  AndroidImportance,
  getPermissionsAsync,
  setNotificationChannelAsync,
} from 'expo-notifications';
// Android notification channel setup and OS permission state helpers.
import { Platform } from 'react-native';

// Android notification channel setup and OS permission state helpers.
import { td } from '@/i18n/td';

export const DEFAULT_NOTIFICATION_CHANNEL_ID = 'default'; // Must match backend Expo push channelId.

export type NotificationPermissionState = 'enabled' | 'disabled' | 'blocked';

export type NotificationPermissionAction = 'enable' | 'open_settings';

type PermissionSnapshot = {
  granted: boolean;
  canAskAgain?: boolean;
};

/**
 * Maps the OS permission object to the three states shown in notification settings.
 *
 * // Examples:
 * // notificationStateFromPermission({ granted: true, canAskAgain: true }) -> 'enabled'
 * // notificationStateFromPermission({ granted: false, canAskAgain: true }) -> 'disabled'
 * // notificationStateFromPermission({ granted: false, canAskAgain: false }) -> 'blocked'
 */
export function notificationStateFromPermission(
  permission: PermissionSnapshot | null | undefined,
): NotificationPermissionState {
  if (!permission) {
    return 'disabled';
  }
  if (permission.granted) {
    return 'enabled';
  }
  if (permission.canAskAgain === false) {
    return 'blocked';
  }
  return 'disabled';
}

/**
 * Picks the primary button action: ask via the OS prompt only when the system still allows it;
 * otherwise open Android settings (both to unblock and to turn off already-enabled notifications).
 *
 * // Examples:
 * // notificationActionForState('disabled') -> 'enable'
 * // notificationActionForState('blocked') -> 'open_settings'
 * // notificationActionForState('enabled') -> 'open_settings'
 */
export function notificationActionForState(
  state: NotificationPermissionState,
): NotificationPermissionAction {
  return state === 'disabled' ? 'enable' : 'open_settings';
}

/** Reads the current OS notification permission without prompting the participant. */
export async function readNotificationPermissionState(): Promise<NotificationPermissionState> {
  const permission = await getPermissionsAsync().catch(() => null);
  return notificationStateFromPermission(permission);
}

/** True only when the OS currently allows this app to post notifications. */
export async function hasNotificationPermission(): Promise<boolean> {
  const permission = await getPermissionsAsync().catch(() => null);
  return Boolean(permission?.granted);
}

/**
 * Ensures the Android notification channel exists with HIGH importance before the first
 * permission request (required on Android 13+) and before scheduling local notifications.
 */
export async function ensureDefaultNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') {
    return;
  }
  await setNotificationChannelAsync(
    DEFAULT_NOTIFICATION_CHANNEL_ID,
    {
      name: td('notification.channelName'),
      importance: AndroidImportance.HIGH,
      sound: 'default',
      vibrationPattern: [0, 250, 250, 250], // Two short pulses (delay, vibrate, pause, vibrate) in ms.
    },
  ).catch(() => undefined);
}
