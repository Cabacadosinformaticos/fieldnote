// Two-step email linking/sign-in flow: collects an email address, sends a 6-digit OTP, and verifies it.
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { apiErrorMessage } from '@/api/errors';
import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { CodeInput } from '@/components/account/CodeInput';
import { Note } from '@/components/account/Note';
import { accountHref } from '@/components/account/navigation';
import {
  formatCountdown,
  useResendCountdown,
} from '@/components/account/resendCountdown';
import { ta } from '@/i18n/ta';
import {
  applyAccountParticipations,
  applySignIn,
  clearPendingRecovery,
  getAccountToken,
  linkableCredentials,
  requestEmailCode,
  verifyEmailCode,
} from '@/state/actions';
import { useJoinSession } from '@/state/join';
import { colors, fonts, radii, spacing } from '@/theme';

// Masks the local part before '@' so the confirmation screen doesn't echo the full email.
function maskEmail(address: string): string {
  const at = address.indexOf('@');

  if (at <= 0) {
    return '•••';
  }

  return `${address.charAt(0)}•••${address.slice(at)}`;
}

// Basic shape check so the send button stays disabled until the address looks like an email.
function looksLikeEmail(address: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address.trim());
}

// Handles both adding an email to an existing account and signing in with email from scratch.
export default function AccountEmailScreen() {
  const { returnToInvitation, setLookup, setReturnToInvitation } = useJoinSession();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { secondsLeft, restart, stop } = useResendCountdown(step === 'code');

  // If there's already an account token, pass it along so the API attaches this email to it.
  useEffect(() => {
    void getAccountToken().then(setToken).catch(() => undefined);
  }, []);

  // Validates basic email shape and asks the API to send the 6-digit verification code.
  const send = async () => {
    const address = email.trim();
    if (!looksLikeEmail(address)) {
      setError(ta('account.error'));
      return;
    }

    setBusy(true);
    setError(null);
    const { error: apiError } = await requestEmailCode(address, token);
    setBusy(false);
    if (apiError !== null) {
      setError(apiErrorMessage(apiError));
      return;
    }

    setCode('');
    restart();
    setStep('code');
  };

  // Re-sends the OTP once the cooldown timer reaches zero.
  const resend = async () => {
    const address = email.trim();
    if (!looksLikeEmail(address) || secondsLeft > 0 || resending || busy) {
      return;
    }

    setResending(true);
    setError(null);
    const { error: apiError } = await requestEmailCode(address, token);
    setResending(false);
    if (apiError !== null) {
      setError(apiErrorMessage(apiError));
      return;
    }

    setCode('');
    restart();
  };

  // Verifies the 6-digit code; API returns either a full sign-in payload or updated participations.
  const verify = async () => {
    if (code.length !== 6) {
      return;
    }

    setBusy(true);
    setError(null);
    const credentials = await linkableCredentials();
    const { data, error: apiError } = await verifyEmailCode(
      email.trim(),
      code,
      credentials,
      token,
    );
    setBusy(false);
    if (!data) {
      setError(apiErrorMessage(apiError));
      return;
    }

    // No existing session on this device -> full restore path.
    if ('account_token' in data) {
      await applySignIn(data);
      await clearPendingRecovery().catch(() => undefined);
      router.replace(accountHref('/account/restored'));
      return;
    }

    // Email was attached to the already-signed-in account; sync its participations and go back.
    await applyAccountParticipations(data);
    if (returnToInvitation) {
      setLookup(null);
      setReturnToInvitation(false);
      router.dismissTo('/join/invitation');
      return;
    }
    router.replace(accountHref('/settings'));
  };

  if (step === 'code') {
    return (
      <Screen contentStyle={styles.content}>
        <StatusBar style="dark" />

        <View style={styles.header}>
          <BackButton
            onPress={() => {
              stop();
              setStep('email');
            }}
          />
        </View>

        <Text style={styles.title}>{ta('accountEmail.codeTitle')}</Text>
        <Text style={styles.body}>
          {ta('accountEmail.codeBodyBefore')}
          <Text style={styles.strong}>{maskEmail(email)}</Text>
          {ta('accountEmail.codeBodyAfter')}
        </Text>

        <CodeInput
          label={ta('accountEmail.codeLabel')}
          onChange={setCode}
          value={code}
        />
        <Text style={styles.help}>{ta('accountEmail.codeHelp')}</Text>

        <View style={styles.resendRow}>
          {secondsLeft > 0 ? (
            <Text style={styles.resend}>
              {ta('accountEmail.resend', { time: formatCountdown(secondsLeft) })}
            </Text>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: resending || busy }}
              disabled={resending || busy}
              onPress={() => {
                void resend();
              }}
              style={({ pressed }) => [
                styles.linkButton,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.change}>
                {resending
                  ? ta('accountEmail.resending')
                  : ta('accountEmail.resendNow')}
              </Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              stop();
              setStep('email');
              setCode('');
              setError(null);
            }}
            style={({ pressed }) => [
              styles.linkButton,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.change}>{ta('accountEmail.change')}</Text>
          </Pressable>
        </View>

        <Note body={ta('accountEmail.spam')} icon="mail-outline" />
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <View style={styles.spacer} />

        <Button
          disabled={code.length !== 6 || busy || resending}
          label={ta('accountEmail.confirm')}
          onPress={() => {
            void verify();
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
      </View>

      <Text style={styles.title}>{ta('accountEmail.title')}</Text>
      <Text style={styles.body}>{ta('accountEmail.body')}</Text>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>{ta('accountEmail.label')}</Text>
        <TextInput
          accessibilityLabel={ta('accountEmail.label')}
          autoCapitalize="none"
          autoComplete="email"
          autoCorrect={false}
          keyboardType="email-address"
          onChangeText={setEmail}
          placeholder={ta('common.emailPlaceholder')}
          placeholderTextColor={colors.textMuted}
          style={styles.input}
          value={email}
        />
      </View>

      <Note body={ta('accountEmail.privacy')} icon="eye-off-outline" />
      <Note
        body={ta('accountEmail.warning')}
        icon="warning-outline"
        tone="warning"
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.spacer} />

      <Button
        disabled={busy || !looksLikeEmail(email)}
        label={ta('accountEmail.send')}
        onPress={() => {
          void send();
        }}
      />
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
  body: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  strong: {
    fontFamily: fonts.bold,
    color: colors.text,
  },
  field: {
    gap: 6,
  },
  fieldLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  input: {
    height: 52,
    borderWidth: 2,
    borderColor: '#858EA1',
    borderRadius: radii.md,
    paddingHorizontal: 14,
    fontFamily: fonts.regular,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  help: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  resendRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  resend: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textMuted,
  },
  linkButton: {
    minHeight: 48,
    justifyContent: 'center',
  },
  change: {
    paddingHorizontal: spacing.xs,
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    textDecorationLine: 'underline',
    color: colors.primaryDark,
  },
  pressed: {
    opacity: 0.75,
  },
  error: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  spacer: {
    flexGrow: 1,
  },
});
