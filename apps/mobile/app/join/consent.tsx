// Primary join consent screen with a scrollable terms card and pinned accept/decline footer.
// Separate from consent-text.tsx so the footer buttons stay visible without scrolling.
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { ConsentDeclineDialog } from '@/components/join/ConsentDeclineDialog';
import { ConsentText } from '@/components/join/ConsentText';
import { StepProgress, joinStepPosition } from '@/components/join/StepProgress';
import { Screen } from '@/components/Screen';
import { tj } from '@/i18n/tj';
import { useJoinSession } from '@/state/join';
import { colors, fonts, radii, spacing, typography } from '@/theme';

/** Join consent screen with pinned actions and an inner scrollable consent card. */
export default function ConsentScreen() {
  const [declineVisible, setDeclineVisible] = useState(false);
  const { lookup, setAnswers } = useJoinSession();

  // Closes the decline confirmation dialog and leaves the join flow.
  const leaveStudy = () => {
    setDeclineVisible(false);
    router.replace('/');
  };

  // Redirect if opened directly without an active invitation lookup in session.
  useEffect(() => {
    if (!lookup) {
      router.replace('/join/code');
    }
  }, [lookup]);

  if (!lookup) {
    return null;
  }

  const hasQuestions = lookup.questions.length > 0;
  const { step, total } = joinStepPosition('consent', hasQuestions);

  // Skip the screening questions step when the study defines none.
  const acceptConsent = () => {
    if (hasQuestions) {
      router.push('/join/questions');
    } else {
      setAnswers([]);
      router.push('/join/availability');
    }
  };

  // scroll={false} on Screen so the footer buttons stay pinned at the bottom.
  return (
    <Screen contentStyle={styles.content} scroll={false}>
      <StatusBar style="dark" />

      <View style={styles.main}>
        <View style={styles.header}>
          <BackButton onPress={() => router.back()} />
        </View>

        <StepProgress
          filled={step}
          total={total}
          label={tj('consent.step', { step, total })}
        />

        <View style={styles.intro}>
          <Text style={typography.title}>{tj('consent.title')}</Text>
          <Text style={styles.subtitle}>
            {tj('consent.subtitle', {
              title: lookup.study.title,
              version: lookup.consent_version,
            })}
          </Text>
        </View>

        <View style={styles.card}>
          <ScrollView
            accessibilityLabel={tj('consent.scrollLabel')}
            contentContainerStyle={styles.cardContent}
            showsVerticalScrollIndicator
          >
            <ConsentText study={lookup.study} />
            <Text style={styles.closing}>{tj('consent.closing')}</Text>
          </ScrollView>
        </View>
      </View>

      <View style={styles.footer}>
        <Text style={styles.footerNote}>{tj('consent.footerNote')}</Text>
        <Button label={tj('consent.accept')} onPress={acceptConsent} />
        <Button
          label={tj('consent.decline')}
          onPress={() => setDeclineVisible(true)}
          variant="secondary"
        />
      </View>

      <ConsentDeclineDialog
        onClose={() => setDeclineVisible(false)}
        onLeave={leaveStudy}
        visible={declineVisible}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
  },
  main: {
    flex: 1,
    gap: 14,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  intro: {
    gap: 4,
  },
  subtitle: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  card: {
    flex: 1,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  cardContent: {
    gap: 18,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.xl,
  },
  closing: {
    fontFamily: fonts.semibold,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
  },
  footer: {
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    paddingTop: 14,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
    backgroundColor: colors.surface,
  },
  footerNote: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textMuted,
  },
});
