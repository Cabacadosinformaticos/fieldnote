import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConsentDeclineDialog } from '@/components/join/ConsentDeclineDialog';
import { ConsentText } from '@/components/join/ConsentText';
import { StepProgress, joinStepPosition } from '@/components/join/StepProgress';
import { Screen } from '@/components/Screen';
import { tj } from '@/i18n/tj';
import { useJoinSession } from '@/state/join';
import { colors, fonts, radii, spacing, typography } from '@/theme';

/** Join consent screen kept strictly for an active join lookup (read-only views live in /study/consent). */
export default function ConsentTextScreen() {
  const [declineVisible, setDeclineVisible] = useState(false);
  const { lookup, setAnswers } = useJoinSession();

  // Confirms decline in the modal and exits the join flow.
  const leaveStudy = () => {
    setDeclineVisible(false);
    router.replace('/');
  };

  // Bounce back to code entry if someone lands here without an active lookup.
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

  // Advances to screening questions if the study has any, otherwise straight to availability.
  const acceptConsent = () => {
    if (hasQuestions) {
      router.push('/join/questions');
    } else {
      setAnswers([]);
      router.push('/join/availability');
    }
  };

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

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

      <Card style={styles.card}>
        <ConsentText study={lookup.study} />
        <Text style={styles.closing}>{tj('consent.closing')}</Text>
      </Card>

      <View style={styles.actions}>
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
    gap: 14,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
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
    gap: 18,
    borderRadius: radii.card,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
  },
  closing: {
    fontFamily: fonts.semibold,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
  },
  actions: {
    gap: 10,
  },
});
