// Research pool opt-in introduction screen explaining voluntary participation and privacy.
// Automatically skips to /pool/settings if the device already holds a pool credential.
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import type { ComponentProps } from 'react';
import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { accountHref } from '@/components/account/navigation';
import { getPoolCredential } from '@/state/actions';
import { ta, type AccountKey } from '@/i18n/ta';
import { colors, fonts, radii, spacing } from '@/theme';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const reasons: {
  icon: IoniconName;
  title: AccountKey;
  body: AccountKey;
}[] = [
  {
    icon: 'hand-left-outline',
    title: 'pool.voluntaryTitle',
    body: 'pool.voluntaryBody',
  },
  {
    icon: 'list-outline',
    title: 'pool.askTitle',
    body: 'pool.askBody',
  },
  {
    icon: 'eye-off-outline',
    title: 'pool.privacyTitle',
    body: 'pool.privacyBody',
  },
  {
    icon: 'log-out-outline',
    title: 'pool.exitTitle',
    body: 'pool.exitBody',
  },
];

/** Intro screen inviting the user to join the participant pool. */
export default function PoolIntroScreen() {
  const insets = useSafeAreaInsets();
  const [isMember, setIsMember] = useState(false);
  const autoRedirectChecked = useRef(false);

  // Re-check credential on every focus so returning from /pool/settings shows member state,
  // while initial arrival when already a member skips straight to /pool/settings once.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      void getPoolCredential()
        .then((credential) => {
          if (!active) {
            return;
          }
          const member = Boolean(credential);
          setIsMember(member);
          if (member && !autoRedirectChecked.current) {
            autoRedirectChecked.current = true;
            router.replace(accountHref('/pool/settings'));
            return;
          }
          autoRedirectChecked.current = true;
        })
        .catch(() => undefined); // silent catch: no credential just means stay on the intro
      return () => {
        active = false;
      };
    }, []),
  );

  return (
    <Screen
      contentStyle={[
        styles.content,
        { paddingBottom: Math.max(spacing.xxl, insets.bottom + spacing.xl) },
      ]}
    >
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
      </View>

      <View style={styles.intro}>
        <Text style={styles.title}>{ta('pool.title')}</Text>
        <Text style={styles.body}>{ta('pool.body')}</Text>
      </View>

      <View style={styles.card}>
        {reasons.map((reason) => (
          <View key={reason.title} style={styles.reason}>
            <View style={styles.reasonIcon}>
              <Ionicons
                name={reason.icon}
                size={22}
                color={colors.primary}
              />
            </View>
            <View style={styles.reasonText}>
              <Text style={styles.reasonTitle}>{ta(reason.title)}</Text>
              <Text style={styles.reasonBody}>{ta(reason.body)}</Text>
            </View>
          </View>
        ))}
      </View>

      <View style={styles.spacer} />

      <View style={styles.actions}>
        {isMember ? (
          <>
            <View style={styles.memberBanner}>
              <Ionicons name="checkmark-circle" size={20} color={colors.primaryDark} />
              <Text style={styles.memberBannerText}>{ta('pool.memberBadge')}</Text>
            </View>
            <Button
              label={ta('pool.manage')}
              onPress={() => router.push(accountHref('/pool/settings'))}
            />
          </>
        ) : (
          <Button
            label={ta('pool.join')}
            onPress={() => router.push(accountHref('/pool/profile'))}
          />
        )}
        <Pressable
          accessibilityRole="button"
          onPress={() => router.back()}
          style={({ pressed }) => [styles.notNow, pressed && styles.pressed]}
        >
          <Text style={styles.notNowLabel}>
            {isMember ? ta('common.back') : ta('pool.notNow')}
          </Text>
        </Pressable>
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
  intro: {
    gap: 10,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.56,
    color: colors.text,
  },
  body: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  card: {
    gap: spacing.lg,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.card,
    paddingVertical: 18,
    paddingHorizontal: 18,
    backgroundColor: colors.surface,
  },
  reason: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
  },
  reasonIcon: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  reasonText: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
  reasonTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  reasonBody: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textBody,
  },
  spacer: {
    flexGrow: 1,
  },
  actions: {
    gap: 10,
  },
  memberBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.primarySoft,
  },
  memberBannerText: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.primaryDark,
  },
  notNow: {
    minHeight: 48,
    paddingVertical: spacing.xs,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notNowLabel: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 24,
    textDecorationLine: 'underline',
    color: colors.primaryDark,
  },
  pressed: {
    opacity: 0.8,
  },
});
