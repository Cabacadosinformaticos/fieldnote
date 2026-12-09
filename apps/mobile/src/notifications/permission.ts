import * as Notifications from 'expo-notifications';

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
  const permission = await Notifications.getPermissionsAsync().catch(() => null);
  return notificationStateFromPermission(permission);
}
