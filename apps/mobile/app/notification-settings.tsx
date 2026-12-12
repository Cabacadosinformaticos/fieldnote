// Notification status screen reachable from Settings; lets the user enable alerts or jump to Android settings.
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { BackLink } from '@/components/more/BackLink';
import { InfoRow } from '@/components/more/InfoRow';
import { StatusPill, type StatusTone } from '@/components/more/StatusPill';
import { tm, type MoreKey } from '@/i18n/tm';
import { enableNotifications } from '@/notifications';
import {
  notificationActionForState,
  readNotificationPermissionState,
  type NotificationPermissionState,
} from '@/notifications/permission';
import { colors, fonts, radii, spacing } from '@/theme';

type StatePresentation = {
  icon: 'notifications-outline' | 'notifications-off-outline' | 'alert-circle-outline';
  tone: StatusTone;
  label: MoreKey;
  description: MoreKey;
};

const STATE_VIEW: Record<NotificationPermissionState, StatePresentation> = {
  enabled: {
    icon: 'notifications-outline',
    tone: 'active',
    label: 'notifSettings.stateEnabled',
    description: 'notifSettings.descEnabled',
  },
  disabled: {
    icon: 'notifications-off-outline',
    tone: 'ended',
    label: 'notifSettings.stateDisabled',
    description: 'notifSettings.descDisabled',
  },
  blocked: {
    icon: 'alert-circle-outline',
    tone: 'erasing',
    label: 'notifSettings.stateBlocked',
    description: 'notifSettings.descBlocked',
  },
};

/** Settings screen for notification status and Android permission management. */
export default function NotificationSettingsScreen() {
  const [state, setState] = useState<NotificationPermissionState>('disabled');
  const [busy, setBusy] = useState(false);

  // Queries OS notification permission state so the UI pill stays synced with system settings.
  const refresh = useCallback(async () => {
    const next = await readNotificationPermissionState();
    setState(next);
  }, []);

  // Re-check whenever this screen regains focus inside the navigation stack.
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  // isto tem de correr quando a app volta do menu do Android
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void refresh();
      }
    });

    return () => {
      subscription.remove();
    };
  }, [refresh]);

  const action = notificationActionForState(state);
  const view = STATE_VIEW[state];

  // Requests permission inline when allowed, or opens OS settings if previously blocked.
  const handlePrimary = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    try {
      if (action === 'enable') {
        await enableNotifications().catch(() => false);
      } else {
        await Linking.openSettings().catch(() => undefined);
      }
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackLink label={tm('common.back')} onPress={() => router.back()} />
        <Text style={styles.title}>{tm('notifSettings.title')}</Text>
      </View>

      <Card style={styles.statusCard}>
        <View style={styles.statusRow}>
          <View style={styles.iconTile}>
            <Ionicons name={view.icon} size={22} color={colors.primaryDark} />
          </View>
          <StatusPill label={tm(view.label)} tone={view.tone} />
        </View>
        <Text style={styles.description}>{tm(view.description)}</Text>
        <Button
          disabled={busy}
          icon={
            <Ionicons
              name={
                action === 'enable'
                  ? 'notifications-outline'
                  : 'settings-outline'
              }
              size={20}
              color={colors.white}
            />
          }
          label={tm(
            action === 'enable'
              ? 'notifSettings.enableCta'
              : 'notifSettings.openSettingsCta',
          )}
          onPress={() => {
            void handlePrimary();
          }}
        />
      </Card>

      <Card style={styles.infoCard}>
        <InfoRow
          body={tm('notifSettings.withoutBody')}
          icon="refresh-outline"
          title={tm('notifSettings.withoutTitle')}
        />
        <InfoRow
          body={tm('notifSettings.privacyBody')}
          icon="shield-checkmark-outline"
          title={tm('notifSettings.privacyTitle')}
        />
      </Card>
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
  statusCard: {
    gap: spacing.md,
    borderRadius: radii.card,
    padding: spacing.lg,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  iconTile: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  description: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textBody,
  },
  infoCard: {
    gap: spacing.lg,
    borderRadius: radii.card,
    padding: spacing.lg,
  },
});
