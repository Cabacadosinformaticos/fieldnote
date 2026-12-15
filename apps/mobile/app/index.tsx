// Entry route ("/"): redirects participants who already joined a study straight to tabs,
// otherwise renders the onboarding welcome screen.
import { Ionicons } from '@expo/vector-icons';
import { Redirect, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { LogoMark } from '@/components/LogoMark';
import { Screen } from '@/components/Screen';
import { accountHref } from '@/components/account/navigation';
import { t } from '@/i18n/pt';
import { tt } from '@/i18n/tt';
import { listParticipations } from '@/state/participations';
import { teamHref } from '@/team/navigation';
import { listTeamSessions } from '@/team/session';
import { colors, fonts, radii, spacing, typography } from '@/theme';

type InitialRoute = 'loading' | 'tabs' | 'team' | 'welcome';

// Decides on startup whether to jump to the main tabs, team diary list, or onboarding.
export default function IndexRoute() {
  const [target, setTarget] = useState<InitialRoute>('loading');

  // Check local participations and team sessions only; offline startup still needs to route into the app.
  useEffect(() => {
    Promise.all([
      listParticipations().catch(() => []),
      listTeamSessions().catch(() => []),
    ])
      .then(([participations, teamSessions]) => {
        if (participations.length > 0) {
          setTarget('tabs');
        } else if (teamSessions.length > 0) {
          setTarget('team');
        } else {
          setTarget('welcome');
        }
      })
      .catch(() => setTarget('welcome'));
  }, []);

  // Wait for storage read before rendering so we don't flash Welcome for returning users.
  if (target === 'loading') {
    return null;
  }
  if (target === 'tabs') {
    return <Redirect href="/(tabs)" />;
  }
  if (target === 'team') {
    return <Redirect href={teamHref('/team')} />;
  }
  return <WelcomeScreen />;
}

// First-run welcome screen with QR scan, manual invite code, study pool, and account restore.
function WelcomeScreen() {
  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <View style={styles.brand}>
          <LogoMark />
          <Text style={styles.brandName}>{t('welcome.brand')}</Text>
        </View>
        {/* PT/EN selector removed until English exists. */}
      </View>

      <View style={styles.intro}>
        <Text style={typography.title}>{t('welcome.title')}</Text>
        <Text style={[typography.body, styles.bodyText]}>{t('welcome.body')}</Text>
      </View>

      <View
        accessibilityLabel={t('welcome.previewLabel')}
        accessibilityRole="image"
        style={styles.previewPanel}
      >
        <View style={styles.previewCard}>
          <View style={styles.previewTeamRow}>
            <View style={styles.previewAvatar}>
              <Ionicons name="person-outline" size={16} color={colors.textMuted} />
            </View>
            <Text style={styles.previewTeam}>{t('welcome.previewTeam')}</Text>
          </View>
          <View style={[styles.skeleton, styles.skeletonFull]} />
          <View style={[styles.skeleton, styles.skeletonShort]} />
          <View style={styles.previewCodeRow}>
            <QrMini />
            <Text style={styles.previewCode}>{t('welcome.previewCode')}</Text>
          </View>
        </View>
      </View>

      <View style={styles.spacer} />

      <View style={styles.actions}>
        <Button
          label={t('welcome.scanQr')}
          icon={<Ionicons name="qr-code-outline" size={22} color={colors.white} />}
          onPress={() => router.push('/join/scan')}
        />
        <Button
          label={t('welcome.writeCode')}
          variant="secondary"
          icon={<Ionicons name="keypad-outline" size={22} color={colors.text} />}
          onPress={() => router.push('/join/code')}
        />

        <Pressable
          accessibilityLabel={t('welcome.poolTitle')}
          accessibilityRole="button"
          onPress={() => router.push(accountHref('/pool'))}
          style={({ pressed }) => [
            styles.poolCard,
            pressed && styles.pressed,
          ]}
        >
          <View style={styles.poolIcon}>
            <Ionicons name="people-outline" size={24} color={colors.primary} />
          </View>
          <View style={styles.poolText}>
            <Text style={styles.poolTitle}>{t('welcome.poolTitle')}</Text>
            <Text style={styles.poolBody}>{t('welcome.poolBody')}</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
        </Pressable>

        <Pressable
          accessibilityRole="link"
          onPress={() => router.push(accountHref('/account/restore'))}
          style={styles.accountLink}
        >
          <Text style={styles.accountLinkText}>{t('welcome.alreadyHaveAccount')}</Text>
        </Pressable>

        <Pressable
          accessibilityRole="link"
          onPress={() => router.push(teamHref('/team/scan'))}
          style={styles.researcherLink}
        >
          <Text style={styles.researcherLinkText}>{tt('welcome.researcherLink')}</Text>
        </Pressable>
      </View>
    </Screen>
  );
}

// Little decorative QR placeholder in the preview card; the bottom-right square is dashed on purpose.
function QrMini() {
  return (
    <View style={styles.qrMini}>
      <View style={[styles.qrCorner, styles.qrTopLeft]} />
      <View style={[styles.qrCorner, styles.qrTopRight]} />
      <View style={[styles.qrCorner, styles.qrBottomLeft]} />
      <View style={[styles.qrCorner, styles.qrBottomRight]} />
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxl,
    gap: spacing.xxl,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  brandName: {
    fontFamily: fonts.extrabold,
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.4,
    color: colors.text,
  },
  intro: {
    gap: 10,
  },
  bodyText: {
    color: colors.textBody,
  },
  previewPanel: {
    backgroundColor: colors.primarySoft,
    borderRadius: radii.card,
    paddingVertical: spacing.lg,
    alignItems: 'center',
  },
  previewCard: {
    width: 220,
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.xl,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  previewTeamRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  previewAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.disabledBackground,
  },
  previewTeam: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textBody,
  },
  skeleton: {
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.divider,
  },
  skeletonFull: {
    width: '100%',
  },
  skeletonShort: {
    width: '70%',
  },
  previewCodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: spacing.xs,
  },
  previewCode: {
    fontFamily: fonts.mono,
    fontSize: 14,
    lineHeight: 20,
    letterSpacing: 0.84,
    color: colors.textMuted,
  },
  qrMini: {
    width: 48,
    height: 48,
  },
  qrCorner: {
    position: 'absolute',
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 3,
    borderColor: '#C4CBDB',
  },
  qrTopLeft: {
    top: 0,
    left: 0,
  },
  qrTopRight: {
    top: 0,
    right: 0,
  },
  qrBottomLeft: {
    bottom: 0,
    left: 0,
  },
  qrBottomRight: {
    bottom: 0,
    right: 0,
    borderStyle: 'dashed',
  },
  spacer: {
    flexGrow: 1,
  },
  actions: {
    gap: spacing.md,
  },
  poolCard: {
    minHeight: 76,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.xxl,
  },
  poolIcon: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.lg,
    backgroundColor: colors.primarySoft,
  },
  poolText: {
    flex: 1,
    gap: 2,
  },
  poolTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  poolBody: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  accountLink: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountLinkText: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 24,
    textDecorationLine: 'underline',
    color: colors.primaryDark,
  },
  researcherLink: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  researcherLinkText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    textDecorationLine: 'underline',
    color: colors.textMuted,
  },
  pressed: {
    opacity: 0.8,
  },
});
