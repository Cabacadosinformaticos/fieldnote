// Foreground GPS route-tracking banner shown on recording screens when trackRoute is enabled.

import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Location from 'expo-location';

import { td } from '@/i18n/td';
import {
  routeKeyFor,
  routeState,
  setRoutePermissionDenied,
  setRoutePermissionRequired,
  startRouteTracking,
  stopRouteTracking,
  subscribeRouteState,
  type RouteTrackerState,
} from '@/queue/routeTracker';
import type { PromptActivity } from '@/queue/types';
import { colors, fonts, radii, spacing } from '@/theme';

type RouteTrackingNoticeProps = {
  activity: PromptActivity;
};

/** Starts/stops route tracking with screen focus and prompts for location permission if not yet granted. */
export function RouteTrackingNotice({ activity }: RouteTrackingNoticeProps) {
  const key = routeKeyFor(activity.id, activity.promptId);
  const [state, setState] = useState<RouteTrackerState>(routeState);

  useEffect(() => subscribeRouteState(setState), []);

  // Track only while this recording screen is focused; leaving the screen stops GPS updates.
  useFocusEffect(
    useCallback(() => {
      if (!activity.trackRoute) {
        return undefined;
      }
      void startRouteTracking(key).catch(() => undefined);
      return stopRouteTracking;
    }, [activity.trackRoute, key]),
  );

  // sem tracking neste pedido, não mostramos nada
  if (!activity.trackRoute) {
    return null;
  }

  // Ask for foreground permission only on explicit tap, then start tracking immediately if granted.
  const activateLocation = async () => {
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {
        if (permission.status === 'denied') {
          setRoutePermissionDenied(permission.canAskAgain);
        } else {
          setRoutePermissionRequired(permission.canAskAgain);
        }
        return;
      }
      await startRouteTracking(key);
    } catch {
      setState({ status: 'error', canAskAgain: false });
    }
  };

  if (state.status === 'tracking') {
    return (
      <View style={styles.notice} accessibilityLiveRegion="polite">
        <Ionicons name="navigate-outline" size={18} color={colors.primaryDark} />
        <Text style={styles.message}>{td('route.tracking')}</Text>
      </View>
    );
  }

  return (
    <View style={styles.permissionNotice} accessibilityLiveRegion="polite">
      <View style={styles.messageRow}>
        <Ionicons name="location-outline" size={18} color={colors.primaryDark} />
        <Text style={styles.message}>
          {state.status === 'permission-denied'
            ? td('route.denied')
            : state.status === 'error'
              ? td('route.error')
              : td('route.permission')}
        </Text>
      </View>
      {state.status === 'permission-required' ||
      (state.status === 'permission-denied' && state.canAskAgain) ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => void activateLocation()}
          style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        >
          <Text style={styles.buttonLabel}>{td('route.activate')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  permissionNotice: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  messageRow: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  message: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 19,
    color: colors.textBody,
  },
  button: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.md,
    backgroundColor: colors.primary,
  },
  buttonLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.white,
  },
  pressed: {
    opacity: 0.82,
  },
});
