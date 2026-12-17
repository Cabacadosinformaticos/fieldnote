// Manual pairing code entry screen (XXXX-XXXX-XXXX) for researcher team diaries.

import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import { formatTeamPairingCode, pairTeamDevice } from '@/team/pairing';
import { colors, fonts, radii, spacing, typography } from '@/theme';

const CODE_LENGTH = 12;
const MAX_INPUT_LENGTH = 14; // 12 characters + 2 dashes (XXXX-XXXX-XXXX)

/** Allows typing a 12-character team pairing code or auto-submits a QR handoff from /join/scan. */
export default function TeamCodeScreen() {
  const params = useLocalSearchParams<{ code?: string; autoPair?: string }>();
  const initialFormatted = params.code ? formatTeamPairingCode(params.code) : '';
  const [code, setCode] = useState(initialFormatted);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoSubmitted = useRef(false);

  const cleanLength = code.replace(/-/g, '').length;
  const isComplete = cleanLength === CODE_LENGTH;

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(teamHref('/team'));
    }
  };

  const submitCode = useCallback(async (raw: string) => {
    setSubmitting(true);
    setError(null);
    const outcome = await pairTeamDevice(raw);
    if (outcome.ok) {
      router.replace(teamHref(`/team/${outcome.studyId}`));
      return;
    }
    setSubmitting(false);
    setError(outcome.message);
  }, []);

  // When /join/scan forwards a fieldnote-team: QR payload, redeem it right away without extra taps.
  useEffect(() => {
    if (
      params.autoPair === '1' &&
      params.code &&
      !autoSubmitted.current &&
      params.code.replace(/[^a-z0-9]/gi, '').length === CODE_LENGTH
    ) {
      autoSubmitted.current = true;
      void submitCode(params.code);
    }
  }, [params.autoPair, params.code, submitCode]);

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={handleBack} />
      </View>

      <View style={styles.intro}>
        <Text style={typography.title}>{tt('team.code.title')}</Text>
        <Text style={[typography.body, styles.bodyText]}>{tt('team.code.body')}</Text>
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>{tt('team.code.label')}</Text>
        <TextInput
          accessibilityLabel={tt('team.code.label')}
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect={false}
          editable={!submitting}
          maxLength={MAX_INPUT_LENGTH}
          onChangeText={(value) => {
            setCode(formatTeamPairingCode(value));
            if (error) {
              setError(null);
            }
          }}
          placeholder={tt('team.code.placeholder')}
          placeholderTextColor={colors.textMuted}
          spellCheck={false}
          style={styles.input}
          value={code}
        />
        <Text style={styles.help}>{tt('team.code.help')}</Text>
      </View>

      {error ? (
        <View style={styles.errorBox}>
          <Ionicons name="alert-circle-outline" size={20} color="#9B1C1C" />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <Button
        disabled={!isComplete || submitting}
        label={submitting ? tt('team.code.submitting') : tt('team.code.submit')}
        onPress={() => {
          void submitCode(code);
        }}
      />

      <Card style={styles.infoCard}>
        <Ionicons name="information-circle-outline" size={20} color={colors.primary} />
        <Text style={styles.infoText}>{tt('team.code.info')}</Text>
      </Card>
    </Screen>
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
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  intro: {
    gap: 10,
  },
  bodyText: {
    color: colors.textBody,
  },
  field: {
    gap: 10,
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  input: {
    height: 60,
    borderRadius: radii.lg,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.lg,
    fontFamily: fonts.mono,
    fontSize: 22,
    letterSpacing: 2.2,
    color: colors.text,
  },
  help: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: '#EDB4B4',
    backgroundColor: '#FDECEC',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  errorText: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  infoCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    borderRadius: radii.xxl,
    padding: spacing.lg,
  },
  infoText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 21,
    color: colors.text,
  },
});
