// Bundled privacy policy screen opened from Settings (offline-ready, no API calls).
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, Text, View } from 'react-native';

import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { BackLink } from '@/components/more/BackLink';
import { tm, type MoreKey } from '@/i18n/tm';
import { colors, fonts, radii, spacing } from '@/theme';

type PrivacySection = {
  title: MoreKey;
  paragraphs: MoreKey[];
};

// hardcoded section list so it works even in airplane mode
const SECTIONS: PrivacySection[] = [
  {
    title: 'privacy.collectTitle',
    paragraphs: ['privacy.collectP1', 'privacy.collectP2', 'privacy.collectP3'],
  },
  {
    title: 'privacy.whoTitle',
    paragraphs: ['privacy.whoP1', 'privacy.whoP2'],
  },
  {
    title: 'privacy.whereTitle',
    paragraphs: ['privacy.whereP1', 'privacy.whereP2'],
  },
  {
    title: 'privacy.phoneTitle',
    paragraphs: ['privacy.phoneP1'],
  },
  {
    title: 'privacy.eraseTitle',
    paragraphs: ['privacy.eraseP1', 'privacy.eraseP2', 'privacy.eraseP3'],
  },
  {
    title: 'privacy.notificationsTitle',
    paragraphs: ['privacy.notificationsP1'],
  },
  {
    title: 'privacy.accountTitle',
    paragraphs: ['privacy.accountP1'],
  },
  {
    title: 'privacy.poolTitle',
    paragraphs: ['privacy.poolP1'],
  },
  {
    title: 'privacy.contactTitle',
    paragraphs: ['privacy.contactP1'],
  },
];

/** Static app privacy policy reachable from Settings without any network call. */
export default function PrivacyPolicyScreen() {
  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackLink label={tm('common.back')} onPress={() => router.back()} />
        <Text style={styles.title}>{tm('privacy.title')}</Text>
        <Text style={styles.version}>{tm('privacy.version')}</Text>
      </View>

      <Card style={styles.card}>
        <Text style={styles.paragraph}>{tm('privacy.intro')}</Text>

        {SECTIONS.map((section) => (
          <View key={section.title} style={styles.section}>
            <Text style={styles.heading}>{tm(section.title)}</Text>
            {section.paragraphs.map((key) => (
              <Text key={key} style={styles.paragraph}>
                {tm(key)}
              </Text>
            ))}
          </View>
        ))}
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
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.28,
    color: colors.text,
  },
  version: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  card: {
    gap: 20,
    borderRadius: radii.card,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.xl,
  },
  section: {
    gap: 8,
  },
  heading: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.09,
    color: colors.text,
  },
  paragraph: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
  },
});
