// Notification permission onboarding screen shown at the end of joining (or from Settings).
// Explains why reminders matter before triggering the OS prompt.
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { LogoMark } from '@/components/LogoMark';
import { Screen } from '@/components/Screen';
import { InfoRow } from '@/components/more/InfoRow';
import { StepProgress } from '@/components/join/StepProgress';
import { tm } from '@/i18n/tm';
import { enableNotifications } from '@/notifications';
import { colors, fonts, radii, spacing } from '@/theme';

/** Permission primer screen that requests push/local notifications and routes onward. */
export default function NotificationsScreen() {
  const [busy, setBusy] = useState(false);
  const { next, studyId, step } = useLocalSearchParams<{
    next?: string;
    studyId?: string;
    step?: string;
  }>();
  // The join flow passes its step count: 3 without screening questions, 4 with them.
  const total = step === '3' ? 3 : 4;

  // A person waiting for the team's approval continues to the waiting screen.
  // Without `next` (opened outside the join flow), return to the caller instead of jumping to Today.
  const goOn = () => {
    if (!next) {
      router.back();
    } else if (next === 'waiting' && studyId) {
      router.replace({ pathname: '/join/waiting', params: { studyId } });
    } else {
      router.replace('/(tabs)');
    }
  };

  // Triggers the OS permission request; if redirected to Android settings, wait for return instead of navigating.
  const allow = async () => {
    if (busy) {
      return;
    }

    setBusy(true);
    const sentToSettings = await enableNotifications().catch(() => false);
    setBusy(false);
    if (!sentToSettings) {
      goOn();
    }
  };

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
      </View>

      {next ? (
        <StepProgress
          filled={total}
          total={total}
          label={tm('notifications.step', { step: total, total })}
        />
      ) : null}

      <Text style={styles.title}>{tm('notifications.title')}</Text>

      <View style={styles.preview}>
        <View
          accessibilityLabel={tm('notifications.sampleBody')}
          accessible
          style={styles.notification}
        >
          <View style={styles.notificationIcon}>
            <LogoMark scale={0.5} />
          </View>
          <View style={styles.notificationText}>
            <Text style={styles.notificationMeta}>
              {tm('notifications.sampleBrand')} · {tm('notifications.sampleWhen')}
            </Text>
            <Text style={styles.notificationBody}>
              {tm('notifications.sampleBody')}
            </Text>
          </View>
        </View>
        <Text style={styles.caption}>{tm('notifications.sampleCaption')}</Text>
      </View>

      <View style={styles.reasons}>
        <InfoRow
          body={tm('notifications.reason1')}
          icon="shield-checkmark-outline"
        />
        <InfoRow body={tm('notifications.reason2')} icon="time-outline" />
        <InfoRow body={tm('notifications.reason3')} icon="notifications-outline" />
      </View>

      <View style={styles.spacer} />

      <Text style={styles.androidNote}>{tm('notifications.androidNote')}</Text>

      <View style={styles.actions}>
        <Button
          icon={
            <Ionicons
              name="notifications-outline"
              size={22}
              color={colors.white}
            />
          }
          disabled={busy}
          label={tm('notifications.allow')}
          onPress={() => {
            void allow();
          }}
        />
        <Button
          label={tm('notifications.notNow')}
          onPress={goOn}
          variant="secondary"
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.lg,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
  },
  header: {
    height: 48,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.56,
    color: colors.text,
  },
  preview: {
    gap: spacing.md,
    borderRadius: radii.card,
    paddingVertical: 22,
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.primarySoft,
  },
  notification: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    borderRadius: radii.card,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 3,
  },
  notificationIcon: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    backgroundColor: colors.primary,
  },
  notificationText: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
  notificationMeta: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  notificationBody: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  caption: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textBody,
  },
  reasons: {
    gap: 14,
  },
  androidNote: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textMuted,
  },
  actions: {
    gap: 10,
  },
  spacer: {
    flexGrow: 1,
  },
});
