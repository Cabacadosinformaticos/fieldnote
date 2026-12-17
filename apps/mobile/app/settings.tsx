// App settings and global data-erasure screen (/settings).
// Links to account, pool, notifications, consents, and runs the "APAGAR" flow across all studies.

import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { deviceClient } from '@/api/client';
import { readApiErrorCode } from '@/api/errors';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { ToggleSwitch } from '@/components/account/ToggleSwitch';
import { BackLink } from '@/components/more/BackLink';
import { Bullets } from '@/components/more/Bullets';
import { SettingsRow } from '@/components/more/SettingsRow';
import { moreHref } from '@/components/more/navigation';
import { formatDate } from '@/components/join/format';
import { useKeyboardHeight } from '@/components/team/useKeyboardHeight';
import { tm } from '@/i18n/tm';
import {
  clearAccountToken,
  clearPendingRecovery,
  clearPoolCredential,
  clearStudyQueue,
  deleteAccount,
  deleteParticipationLocal,
  getAccount,
  getAccountToken,
  getPendingAccountToken,
  getPoolCredential,
  getPoolMember,
  isErasableStatus,
  leavePool,
  setErasureDue,
  summariseErasures,
  type AccountOut,
  type ErasureAttemptResult,
} from '@/state/actions';
import { useJoinSession } from '@/state/join';
import {
  getDeviceToken,
  listParticipations,
  saveParticipation,
} from '@/state/participations';
import { colors, fonts, radii, spacing } from '@/theme';

/** Loads local study count, account state, and pool status on focus, and handles full-device erasure. */
export default function SettingsScreen() {
  const { setReturnToInvitation } = useJoinSession();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [confirmation, setConfirmation] = useState('');
  const [confirmFocused, setConfirmFocused] = useState(false);
  const [count, setCount] = useState(0);
  const [singleConsentStudyId, setSingleConsentStudyId] = useState<string | null>(
    null,
  );
  const [account, setAccount] = useState<AccountOut | null>(null);
  const [hasAccountToken, setHasAccountToken] = useState(false);
  const [hasPool, setHasPool] = useState(false);
  const [poolSince, setPoolSince] = useState<string | null>(null);
  const [poolPaused, setPoolPaused] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteAccountToo, setDeleteAccountToo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Require typing APAGAR explicitly before enabling the destructive button.
  const ready = confirmation.trim().toUpperCase() === 'APAGAR';

  // Keep the APAGAR field above the keyboard once it opens.
  useEffect(() => {
    if (!confirmFocused || keyboardHeight <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 80);
    return () => clearTimeout(timer);
  }, [confirmFocused, keyboardHeight]);

  // Reads local participations first, then fetches confirmed/pending account and pool metadata.
  const load = useCallback(async () => {
    const rows = await listParticipations().catch(() => []);
    const accepted = rows.filter((row) => row.status !== 'declined');
    setCount(accepted.length);
    // Jump straight to the consent screen if the person is only in a single study.
    setSingleConsentStudyId(accepted.length === 1 ? accepted[0].studyId : null);

    const confirmedToken = await getAccountToken().catch(() => null);
    const pendingToken = confirmedToken
      ? null
      : await getPendingAccountToken().catch(() => null);
    setHasAccountToken(Boolean(confirmedToken));
    const displayToken = confirmedToken ?? pendingToken; // show pending recovery state until confirmed
    if (displayToken) {
      const { data } = await getAccount(displayToken);
      setAccount(data);
    } else {
      setAccount(null);
    }

    const credential = await getPoolCredential().catch(() => null);
    setHasPool(Boolean(credential));
    if (credential) {
      const { data } = await getPoolMember(credential);
      if (data) {
        setPoolSince(formatDate(data.joined_at));
        setPoolPaused(data.invitations_paused);
      }
    } else {
      setPoolSince(null);
      setPoolPaused(false);
    }
  }, []);

  // Re-sync whenever returning from account, pool, or consent sub-screens.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  /** Refreshes a single study from the server to fetch its authoritative erasure_due_at timestamp. */
  const fetchServerErasureDue = async (
    studyId: string,
    token: string,
  ): Promise<string | null> => {
    const { data } = await deviceClient(token).GET('/api/v1/participation/me');
    if (!data) {
      return null;
    }

    await saveParticipation({
      studyId: data.study.id,
      title: data.study.title,
      status: data.status,
      alias: data.alias,
      startsOn: data.study.starts_on,
      endsOn: data.study.ends_on,
      timezone: data.study.timezone,
    }).catch(() => undefined);
    await setErasureDue(data.study.id, data.erasure_due_at).catch(
      () => undefined,
    );
    return data.erasure_due_at;
  };

  /**
   * Schedules erasure across all local studies, leaves the pool, and optionally deletes the account.
   * Continues past individual failures and summarises progress so retries stay idempotent.
   */
  const runEraseAll = async (shouldDeleteAccount: boolean) => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    const rows = await listParticipations().catch(() => []);
    const results: ErasureAttemptResult[] = [];

    for (const row of rows) {
      // Declined entries keep no server data (409 erasure_not_applicable); remove locally only.
      if (row.status === 'declined') {
        await deleteParticipationLocal(row.studyId).catch(() => undefined);
        continue;
      }

      if (row.status !== 'erasure_scheduled' && !isErasableStatus(row.status)) {
        continue;
      }

      const token = await getDeviceToken(row.studyId).catch(() => null);
      if (!token) {
        results.push({ ok: false, dueAt: null });
        continue;
      }

      try {
        // Already scheduled on server: refresh due date and ensure local outbox is cleared.
        if (row.status === 'erasure_scheduled') {
          const dueAt = await fetchServerErasureDue(row.studyId, token);
          if (!dueAt) {
            results.push({ ok: false, dueAt: null });
            continue;
          }
          try {
            await clearStudyQueue(row.studyId);
            results.push({ ok: true, dueAt });
          } catch {
            results.push({ ok: false, dueAt });
          }
          continue;
        }

        const { data, error: apiError } = await deviceClient(token).POST(
          '/api/v1/participation/me/erasure',
          { body: { confirmation: 'APAGAR' } }, // yeah, APAGAR is hardcoded on the API side too
        );

        if (data) {
          await saveParticipation({
            studyId: data.study.id,
            title: data.study.title,
            status: data.status,
            alias: data.alias,
            startsOn: data.study.starts_on,
            endsOn: data.study.ends_on,
            timezone: data.study.timezone,
          }).catch(() => undefined);
          await setErasureDue(data.study.id, data.erasure_due_at).catch(
            () => undefined,
          );
          try {
            await clearStudyQueue(row.studyId);
            results.push({ ok: true, dueAt: data.erasure_due_at });
          } catch {
            results.push({ ok: false, dueAt: data.erasure_due_at });
          }
          continue;
        }

        const code = readApiErrorCode(apiError);
        if (code === 'erasure_already_scheduled') {
          // Retrying after a partial failure treats an already-scheduled study as success (AP-021).
          const dueAt = await fetchServerErasureDue(row.studyId, token);
          try {
            await clearStudyQueue(row.studyId);
            results.push({ ok: Boolean(dueAt), dueAt });
          } catch {
            results.push({ ok: false, dueAt });
          }
          continue;
        }

        if (code === 'erasure_not_applicable') {
          // Study can't be erased server-side (e.g. already purged); drop local copy.
          await deleteParticipationLocal(row.studyId).catch(() => undefined);
          continue;
        }

        results.push({ ok: false, dueAt: null });
      } catch {
        results.push({ ok: false, dueAt: null });
      }
    }

    let otherFailed = false;
    // Leave the participant pool if enrolled; invalid_pool_credential means it's already gone.
    const credential = await getPoolCredential().catch(() => null);
    if (credential) {
      const { error: apiError } = await leavePool(credential);
      if (
        apiError === null ||
        readApiErrorCode(apiError) === 'invalid_pool_credential'
      ) {
        await clearPoolCredential().catch(() => undefined);
      } else {
        otherFailed = true;
      }
    }

    // Only delete the account if the user toggled it on in the confirmation sheet.
    if (shouldDeleteAccount) {
      const accountToken = await getAccountToken().catch(() => null);
      if (accountToken) {
        const { error: apiError } = await deleteAccount(accountToken, false);
        if (
          apiError === null ||
          readApiErrorCode(apiError) === 'invalid_account_token'
        ) {
          await clearAccountToken().catch(() => undefined);
          await clearPendingRecovery().catch(() => undefined);
        } else {
          otherFailed = true;
        }
      }
    }

    const summary = summariseErasures(results);
    setBusy(false);
    setConfirmOpen(false);
    await load();

    // Stay on Settings and surface partial progress if any study, pool, or account step failed.
    if (summary.failed > 0 || otherFailed) {
      if (summary.total > 0 && summary.failed > 0) {
        setError(
          tm('settings.erasePartial', {
            scheduled: summary.scheduled,
            total: summary.total,
          }),
        );
      } else if (summary.total > 0) {
        setError(tm('settings.erasePartialOther'));
      } else {
        setError(tm('settings.eraseError'));
      }
      return;
    }

    setConfirmation('');

    if (summary.scheduled > 0 && summary.latestDueAt) {
      router.push({
        pathname: '/erase/scheduled',
        params: {
          scope: 'all',
          due: summary.latestDueAt,
          requested: new Date().toISOString(),
        },
      });
      return;
    }

    // No studies remain to schedule: send the person back to the welcome screen (AP-021).
    router.dismissAll();
    router.replace('/');
  };

  // If an account exists, ask via ConfirmSheet whether to delete the account as well.
  const startEraseAll = () => {
    if (!ready || busy) {
      return;
    }

    if (hasAccountToken) {
      setDeleteAccountToo(false);
      setConfirmOpen(true);
      return;
    }

    void runEraseAll(false);
  };

  const accountSubtitle = account
    ? account.confirmed
      ? tm('settings.accountCreated')
      : tm('settings.accountPending')
    : tm('settings.accountBody');

  const poolSubtitle = poolSince
    ? tm('settings.poolMember', {
        date: poolSince,
        state: poolPaused ? tm('settings.poolPaused') : tm('settings.poolActive'),
      })
    : tm('settings.poolBody');

  return (
    <Screen
      contentStyle={styles.staticContent}
      edges={['top']}
      scroll={false}
    >
      <StatusBar style="dark" />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.content,
          {
            paddingBottom: spacing.lg + insets.bottom + keyboardHeight,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={styles.scroll}
      >
      <View style={styles.header}>
        <BackLink label={tm('common.back')} onPress={() => router.back()} />
        <Text style={styles.title}>{tm('settings.title')}</Text>
      </View>

      <View style={styles.preferencesCard}>
        <SettingsRow
          divider
          icon="person-outline"
          onPress={() => {
            setReturnToInvitation(false);
            router.push(moreHref('/account'));
          }}
          subtitle={accountSubtitle}
          title={tm('settings.account')}
        />
        {/* PT/EN selector removed until English exists. */}
        <SettingsRow
          divider
          icon="people-outline"
          onPress={() =>
            router.push(moreHref(hasPool ? '/pool/settings' : '/pool'))
          }
          subtitle={poolSubtitle}
          title={tm('settings.pool')}
        />
        <SettingsRow
          divider
          icon="notifications-outline"
          onPress={() => router.push(moreHref('/notification-settings'))}
          subtitle={tm('settings.notificationsBody')}
          title={tm('settings.notifications')}
        />
        <SettingsRow
          divider
          icon="document-text-outline"
          onPress={() =>
            router.push(
              singleConsentStudyId
                ? moreHref(
                    `/study/consent?studyId=${encodeURIComponent(singleConsentStudyId)}`,
                  )
                : moreHref('/consents'),
            )
          }
          subtitle={tm('settings.consentsBody')}
          title={tm('settings.consents')}
        />
        <SettingsRow
          icon="shield-outline"
          onPress={() => router.push(moreHref('/privacy'))}
          title={tm('settings.privacy')}
        />
      </View>

      <View style={styles.dangerCard}>
        <Text style={styles.dangerTitle}>
          <Ionicons name="trash-outline" size={20} color="#9B1C1C" />{' '}
          {tm('settings.myData')}
        </Text>
        <Bullets
          compact
          items={[
            count === 1
              ? tm('settings.eraseB1One')
              : tm('settings.eraseB1', { count }),
            tm('settings.eraseB2'),
            tm('settings.eraseB3'),
            tm('settings.eraseB4'),
          ]}
        />

        <View style={styles.confirmBlock}>
          <Text style={styles.confirmLabel}>{tm('settings.confirmLabel')}</Text>
          <TextInput
            accessibilityLabel={tm('settings.confirmLabel')}
            autoCapitalize="characters"
            autoCorrect={false}
            onBlur={() => setConfirmFocused(false)}
            onChangeText={setConfirmation}
            onFocus={() => setConfirmFocused(true)}
            placeholder={tm('settings.confirmPlaceholder')}
            placeholderTextColor={colors.textMuted}
            spellCheck={false}
            style={styles.input}
            value={confirmation}
          />
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready || busy }}
          disabled={!ready || busy}
          onPress={startEraseAll}
          style={({ pressed }) => [
            styles.eraseButton,
            ready ? styles.eraseButtonOn : styles.eraseButtonOff,
            pressed && ready && !busy && styles.pressed,
          ]}
        >
          <Ionicons
            name="trash-outline"
            size={18}
            color={ready ? colors.white : '#9B1C1C'}
          />
          <Text style={[styles.eraseLabel, ready && styles.eraseLabelOn]}>
            {busy ? tm('settings.erasing') : tm('settings.eraseCta')}
          </Text>
        </Pressable>

        {notice ? <Text style={styles.notice}>{notice}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>

      <View style={styles.spacer} />

      <Text style={styles.version}>{tm('settings.version')}</Text>

      <ConfirmSheet
        body={tm('settings.eraseConfirmBody')}
        cancelLabel={tm('common.cancel')}
        confirmLabel={
          busy
            ? tm('settings.erasing')
            : deleteAccountToo
              ? tm('settings.eraseConfirmWithAccount')
              : tm('settings.eraseConfirmKeepAccount')
        }
        disabled={busy}
        onCancel={() => {
          if (!busy) {
            setConfirmOpen(false);
          }
        }}
        onConfirm={() => {
          void runEraseAll(deleteAccountToo);
        }}
        title={tm('settings.eraseConfirmTitle')}
        tone="danger"
        visible={confirmOpen}
      >
        <View style={styles.sheetToggleRow}>
          <Text style={styles.sheetToggleLabel}>
            {tm('settings.eraseDeleteAccount')}
          </Text>
          <ToggleSwitch
            label={tm('settings.eraseDeleteAccount')}
            onChange={setDeleteAccountToo}
            value={deleteAccountToo}
          />
        </View>
        <Text style={styles.sheetHint}>
          {deleteAccountToo
            ? tm('settings.eraseDeleteAccountBody')
            : tm('settings.eraseKeepAccountBody')}
        </Text>
      </ConfirmSheet>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  staticContent: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    gap: spacing.sm,
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.lg,
  },
  header: {
    gap: 2,
    paddingBottom: spacing.xs,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.28,
    color: colors.text,
  },
  preferencesCard: {
    overflow: 'hidden',
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  dangerCard: {
    gap: spacing.sm,
    borderRadius: radii.card,
    borderWidth: 2,
    borderColor: '#9B1C1C',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
  },
  dangerTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: '#9B1C1C',
  },
  confirmBlock: {
    gap: 6,
    marginTop: spacing.xs,
  },
  confirmLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  input: {
    height: 52,
    borderRadius: radii.md,
    borderWidth: 2,
    borderColor: '#858EA1',
    paddingHorizontal: 14,
    fontFamily: fonts.mono,
    fontSize: 17,
    letterSpacing: 1.36,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  eraseButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: radii.lg,
  },
  eraseButtonOn: {
    backgroundColor: '#9B1C1C',
  },
  eraseButtonOff: {
    backgroundColor: '#FDECEC',
    opacity: 0.6,
  },
  eraseLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    color: '#9B1C1C',
  },
  eraseLabelOn: {
    color: colors.white,
  },
  notice: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.successText,
  },
  error: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  version: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textMuted,
  },
  spacer: {
    flexGrow: 1,
  },
  pressed: {
    opacity: 0.82,
  },
  sheetToggleRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  sheetToggleLabel: {
    minWidth: 0,
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  sheetHint: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
});
