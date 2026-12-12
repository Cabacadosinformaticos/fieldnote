// Manual invite/study code entry screen when the participant does not scan a QR code.
// Accepts 12-char personal invite codes or 8-char poster study codes and forwards to /join/invitation.
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { readInviteCode } from '@/components/join/savedInvitation';
import { Screen } from '@/components/Screen';
import { t } from '@/i18n/pt';
import { useJoinSession } from '@/state/join';
import { colors, fonts, radii, spacing, typography } from '@/theme';

const CODE_LENGTH = 12;
const STUDY_CODE_LENGTH = 8;
const MAX_INPUT_LENGTH = 14; // 12 chars + 2 dashes (XXXX-XXXX-XXXX)

// Strips non-alphanumeric chars (including dashes) and groups into 4-char blocks.
function formatCode(value: string): string {
  const characters = value
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
    .slice(0, CODE_LENGTH);

  return characters.replace(/(.{4})/g, '$1-').replace(/-$/, '');
}

/** Screen for typing an invitation or study poster code. */
export default function CodeScreen() {
  const { code: sessionCode, startJoin } = useJoinSession();
  const [code, setCode] = useState(() => (sessionCode ? formatCode(sessionCode) : ''));
  const length = code.replace(/-/g, '').length;
  const isComplete = length === CODE_LENGTH || length === STUDY_CODE_LENGTH;

  // Hydrate from a previously saved "decide later" code only when the session has none.
  useEffect(() => {
    // Returning from a failed lookup keeps the typed code in session instead of replacing it
    // with an older "Decidir mais tarde" code.
    if (sessionCode) {
      return;
    }

    let active = true;

    void readInviteCode().then((saved) => {
      if (active && saved) {
        setCode(formatCode(saved));
      }
    });

    return () => {
      active = false;
    };
  }, [sessionCode]);

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
      </View>

      <View style={styles.intro}>
        <Text style={typography.title}>{t('code.title')}</Text>
        <Text style={[typography.body, styles.bodyText]}>{t('code.body')}</Text>
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>{t('code.label')}</Text>
        <TextInput
          accessibilityLabel={t('code.label')}
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect={false}
          maxLength={MAX_INPUT_LENGTH}
          onChangeText={(value) => setCode(formatCode(value))}
          placeholder={t('code.placeholder')}
          placeholderTextColor={colors.textMuted}
          spellCheck={false}
          style={styles.input}
          value={code}
        />
        <Text style={styles.help}>{t('code.help')}</Text>
      </View>

      <Button
        disabled={!isComplete}
        label={t('common.continue')}
        onPress={() => {
          startJoin(code.replace(/-/g, ''));
          router.push('/join/invitation');
        }}
      />

      <Card style={styles.infoCard}>
        <Ionicons name="information-circle-outline" size={20} color={colors.primary} />
        <Text style={styles.infoText}>{t('code.info')}</Text>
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
