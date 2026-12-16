// Header sync-status button showing outbox queue state and opening a TopBanner with manual retry.

import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useTopBanner } from '@/components/TopBanner';
import { td } from '@/i18n/td';
import { useOutboxSummary } from '@/queue/hooks';
import { retryOutbox } from '@/queue/sender';
import { listParticipations } from '@/state/participations';
import { subscribeParticipationChanged } from '@/state/participationEvents';
import { colors, fonts, spacing } from '@/theme';

const waitingColors = {
  background: '#FFF3D6',
  border: '#F5D38A',
  text: '#5C3900',
} as const;

const errorColors = {
  background: '#FDECEC',
  border: '#EDB4B4',
  text: '#9B1C1C',
} as const;

/** Polls participation presence and outbox summary, opening a status banner (with Retry when waiting > 0). */
export function SyncStatus() {
  const { show } = useTopBanner();
  const retrying = useRef(false);
  const [hasParticipation, setHasParticipation] = useState(false);
  const { waiting, failed } = useOutboxSummary();
  const attention = failed > 0;
  const badge = waiting + failed;
  const noStudy = !hasParticipation && badge === 0;

  // Re-check whether any study is enrolled so the button stays muted ("sem estudo") before first join.
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void listParticipations()
        .then((rows) => {
          if (active) {
            setHasParticipation(rows.length > 0);
          }
        })
        .catch(() => undefined);
    };
    refresh();
    const unsubscribe = subscribeParticipationChanged(refresh);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const icon = noStudy
    ? 'cloud-outline'
    : attention
      ? 'alert-circle-outline'
      : waiting > 0
        ? 'cloud-offline-outline'
        : 'cloud-done-outline';
  const iconColor = noStudy
    ? colors.textMuted
    : attention
      ? errorColors.text
      : waiting > 0
        ? waitingColors.text
        : colors.successText;
  const iconBackground = noStudy
    ? colors.surface
    : attention
      ? errorColors.background
      : waiting > 0
        ? waitingColors.background
        : colors.successBackground;

  // Ref guard prevents overlapping retryOutbox runs if the user taps Retry twice quickly.
  const retry = async () => {
    if (retrying.current) {
      return;
    }
    retrying.current = true;
    const report = await retryOutbox().catch(() => null);
    retrying.current = false;
    if (report?.offline) {
      show({
        icon: 'cloud-offline-outline',
        iconColor: waitingColors.text,
        iconBackground: waitingColors.background,
        title: td('sync.offlineRetry'),
        key: 'sync.offline',
      });
    }
  };

  const openStatus = () => {
    // sem estudos ativos nem fila pendente, o toque não abre nada
    if (noStudy) {
      return;
    }
    const title = attention
      ? td('sync.failedTitle')
      : waiting > 0
        ? td('sync.waitingTitle')
        : td('sync.sentTitle');
    const body = attention
      ? td('sync.failedBody', { failed, waiting })
      : waiting > 0
        ? waiting === 1
          ? td('sync.waitingBodyOne')
          : td('sync.waitingBody', { count: waiting })
        : td('sync.sentBody');
    const note = attention
      ? td('sync.failedNote')
      : waiting > 0
        ? td('sync.waitingNote')
        : undefined;

    show({
      icon,
      iconColor,
      iconBackground,
      title,
      body,
      note,
      noteTone: attention ? 'error' : waiting > 0 ? 'warning' : undefined,
      key: waiting === 0 && !attention ? 'sync.sent' : undefined,
      action:
        waiting > 0
          ? {
              label: td('sync.retry'),
              onPress: () => {
                void retry();
              },
            }
          : undefined,
    });
  };

  return (
    <Pressable
      accessibilityHint={td('today.syncOpenHint')}
      accessibilityLabel={
        noStudy
          ? td('today.syncNoStudy')
          : attention
            ? failed === 1
              ? td('today.syncFailedOne')
              : td('today.syncFailed', { count: failed })
            : waiting > 0
              ? waiting === 1
                ? td('today.syncWaitingOne')
                : td('today.syncWaiting', { count: waiting })
              : td('today.syncSent')
      }
      accessibilityRole="button"
      onPress={openStatus}
      style={({ pressed }) => [
        styles.button,
        attention
          ? styles.buttonFailed
          : waiting > 0
            ? styles.buttonWaiting
            : styles.buttonSent,
        pressed && styles.pressed,
      ]}
    >
      <Ionicons name={icon} size={24} color={iconColor} />
      {badge > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
  },
  buttonSent: {
    backgroundColor: colors.successBackground,
  },
  buttonWaiting: {
    borderWidth: 1,
    borderColor: waitingColors.border,
    backgroundColor: waitingColors.background,
  },
  buttonFailed: {
    borderWidth: 1,
    borderColor: errorColors.border,
    backgroundColor: errorColors.background,
  },
  pressed: {
    opacity: 0.75,
  },
  badge: {
    position: 'absolute',
    top: -6,
    right: -6,
    minWidth: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: colors.background,
    backgroundColor: colors.accent,
  },
  badgeText: {
    fontFamily: fonts.extrabold,
    fontSize: 12,
    lineHeight: 16,
    color: '#131A2A',
  },
});
