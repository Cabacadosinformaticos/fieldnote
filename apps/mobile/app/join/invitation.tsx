// Invitation lookup and summary screen: entry point after scanning a QR or typing a code.
// Resolves the study details, routes existing participations to their state screen, or starts consent.
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import type { ComponentProps } from 'react';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { accountClient, api } from '@/api/client';
import { getAndroidId } from '@/api/device';
import { apiErrorMessage, networkErrorMessage } from '@/api/errors';
import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { accountHref } from '@/components/account/navigation';
import {
  formatDate,
  formatEntryTypes,
  formatPeriod,
  formatRequestsPerDay,
  formatTeam,
} from '@/components/join/format';
import {
  clearInviteCode,
  saveInviteCode,
} from '@/components/join/savedInvitation';
import { Screen } from '@/components/Screen';
import { t } from '@/i18n/pt';
import { tj } from '@/i18n/tj';
import { getAccountToken } from '@/state/actions';
import { useJoinSession } from '@/state/join';
import { colors, fonts, radii, spacing, typography } from '@/theme';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

type BlockedKind = 'removed' | 'erasure_scheduled' | 'declined';

type ViewState =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | {
      kind: 'blocked';
      status: BlockedKind;
      studyTitle: string | null;
      erasureDueAt: string | null;
    }
  | {
      kind: 'error';
      title: string;
      body: string;
      retryable: boolean;
    };

type ApiErrorBody = {
  error?: {
    code?: string;
  };
};

// Safely extracts the API error.code string from an unknown error payload.
function readErrorCode(error: unknown): string | null {
  const code = (error as ApiErrorBody | undefined)?.error?.code;
  return typeof code === 'string' && code.length > 0 ? code : null;
}

/**
 * Maps an existing blocked participation status to its dedicated state card copy (AP-018).
 *
 * // Examples:
 * // blockedStateView('declined', null).title -> 'Entrada não aceite'
 * // blockedStateView('erasure_scheduled', '2026-10-16T14:00:00Z').body -> contains '16 out. 2026'
 */
function blockedStateView(
  status: BlockedKind,
  erasureDueAt: string | null,
): { icon: IoniconName; title: string; body: string } {
  switch (status) {
    case 'removed':
      return {
        icon: 'remove-circle-outline',
        title: tj('invitation.removedTitle'),
        body: tj('invitation.removedBody'),
      };
    case 'erasure_scheduled': {
      const dueDate = erasureDueAt ? formatDate(erasureDueAt) : '';
      return {
        icon: 'trash-outline',
        title: tj('invitation.erasureTitle'),
        body: dueDate
          ? tj('invitation.erasureBody', { date: dueDate })
          : tj('invitation.erasureBodyNoDate'),
      };
    }
    case 'declined':
      return {
        icon: 'close-circle-outline',
        title: tj('invitation.declinedTitle'),
        body: tj('invitation.declinedBody'),
      };
  }
}

/**
 * Classifies lookup failures into permanent vs retryable errors with specific messages (AP-028).
 *
 * // Examples:
 * // classifyLookupError('code_expired', 404, null) -> { kind: 'error', retryable: false, ... }
 * // classifyLookupError(null, 503, null) -> { kind: 'error', retryable: true, ... }
 * // classifyLookupError('participation_removed', 409, null) -> { kind: 'blocked', status: 'removed', ... }
 */
function classifyLookupError(
  errorCode: string | null,
  httpStatus: number,
  rawError: unknown,
): ViewState {
  if (errorCode === 'participation_removed') {
    return { kind: 'blocked', status: 'removed', studyTitle: null, erasureDueAt: null };
  }
  if (errorCode === 'erasure_scheduled') {
    return {
      kind: 'blocked',
      status: 'erasure_scheduled',
      studyTitle: null,
      erasureDueAt: null,
    };
  }
  if (errorCode === 'entry_declined') {
    return { kind: 'blocked', status: 'declined', studyTitle: null, erasureDueAt: null };
  }

  switch (errorCode) {
    case 'code_expired':
    case 'invite_expired':
      return {
        kind: 'error',
        title: tj('invitation.codeExpiredTitle'),
        body: tj('error.codeExpired'),
        retryable: false,
      };
    case 'code_used':
    case 'code_already_used':
    case 'invite_used':
      return {
        kind: 'error',
        title: tj('invitation.codeUsedTitle'),
        body: tj('error.codeUsed'),
        retryable: false,
      };
    case 'study_closed':
      return {
        kind: 'error',
        title: tj('invitation.studyClosedTitle'),
        body: tj('error.studyClosed'),
        retryable: false,
      };
    case 'too_many_attempts':
      return {
        kind: 'error',
        title: tj('invitation.loadErrorTitle'),
        body: tj('error.tooManyAttempts'),
        retryable: true,
      };
    case 'invalid_code':
      return {
        kind: 'error',
        title: tj('invitation.loadErrorTitle'),
        body: tj('error.invalidCode'),
        retryable: false,
      };
    default:
      return {
        kind: 'error',
        title: tj('invitation.loadErrorTitle'),
        body: apiErrorMessage(rawError),
        retryable: httpStatus >= 500,
      };
  }
}

/** Fetches and renders an invitation or study poster card before consent. */
export default function InvitationScreen() {
  const {
    code,
    lookup,
    reset,
    returnToInvitation,
    setLookup,
    setReturnToInvitation,
  } = useJoinSession();
  const [view, setView] = useState<ViewState>(() =>
    lookup && !returnToInvitation ? { kind: 'ready' } : { kind: 'loading' },
  );
  const [attempt, setAttempt] = useState(0);
  const [showDecline, setShowDecline] = useState(false);
  const [showLater, setShowLater] = useState(false);

  // Coming back from the account detour forces a fresh lookup with the new account token
  // so existing participations linked to that account are detected (AP-020).
  useFocusEffect(
    useCallback(() => {
      if (returnToInvitation) {
        setReturnToInvitation(false);
        setLookup(null);
        setView({ kind: 'loading' });
      }
    }, [returnToInvitation, setLookup, setReturnToInvitation]),
  );

  // Runs the invitation lookup whenever code/attempt changes and we don't already have a result.
  useEffect(() => {
    if (returnToInvitation) {
      return;
    }

    if (lookup) {
      return;
    }

    if (!code) {
      router.replace('/join/code');
      return;
    }

    let active = true;

    const lookupCode = async () => {
      setView({ kind: 'loading' });

      try {
        // Attach the account token if signed in so the server can match existing participations.
        const accountToken = await getAccountToken().catch(() => null);
        const body = { code, android_id: getAndroidId() };
        let result = await (accountToken ? accountClient(accountToken) : api).POST(
          '/api/v1/participation/invitations/lookup',
          { body },
        );

        // If a stale account token fails auth on lookup, retry once anonymously so the card
        // still loads and can prompt for account sign-in if the code requires one.
        if (!result.data && accountToken && result.response.status === 401) {
          result = await api.POST('/api/v1/participation/invitations/lookup', { body });
        }

        if (!active) {
          return;
        }

        if (result.error || !result.data) {
          setView(
            classifyLookupError(
              readErrorCode(result.error),
              result.response.status,
              result.error,
            ),
          );
          return;
        }

        // yes, we look up the token twice if requires_account is true, keeps the branches clean
        if (result.data.requires_account) {
          const currentAccountToken = await getAccountToken().catch(() => null);
          if (!currentAccountToken) {
            setLookup(result.data);
            router.replace(accountHref('/join/account'));
            return;
          }
        }

        // Route straight to the right screen if this device/account already touched this study.
        const existing = result.data.existing_participation;
        if (existing) {
          switch (existing.status) {
            case 'active':
              setLookup(result.data);
              router.replace('/join/already');
              return;
            case 'pending_approval':
              setLookup(result.data);
              router.replace({
                pathname: '/join/waiting',
                params: { studyId: result.data.study.id },
              });
              return;
            case 'withdrawn':
              setLookup(result.data);
              router.replace('/join/return');
              return;
            case 'declined':
            case 'removed':
            case 'erasure_scheduled':
              setView({
                kind: 'blocked',
                status: existing.status,
                studyTitle: result.data.study.title,
                erasureDueAt: existing.erasure_due_at,
              });
              return;
          }
        }

        setLookup(result.data);
        setView({ kind: 'ready' });
      } catch {
        // Offline or transport failure: keep the screen retryable.
        if (active) {
          setView({
            kind: 'error',
            title: tj('invitation.loadErrorTitle'),
            body: networkErrorMessage(),
            retryable: true,
          });
        }
      }
    };

    void lookupCode();

    return () => {
      active = false;
    };
  }, [attempt, code, lookup, returnToInvitation, setLookup]);

  const study = lookup?.study;
  const poster = lookup?.code_kind === 'study';

  const details: { icon: IoniconName; label: string; value: string }[] =
    study && lookup
      ? [
          {
            icon: 'people-outline',
            label: t('invitation.teamLabel'),
            value: formatTeam(study.team),
          },
          {
            icon: 'calendar-outline',
            label: t('invitation.durationLabel'),
            value: formatPeriod(study.starts_on, study.ends_on),
          },
          {
            icon: 'notifications-outline',
            label: t('invitation.requestsLabel'),
            value: formatRequestsPerDay(
              study.requests_per_day,
              study.expected_minutes_per_day,
            ),
          },
          {
            icon: 'camera-outline',
            label: t('invitation.recordsLabel'),
            value: formatEntryTypes(study.entry_types),
          },
          {
            icon: 'location-outline',
            label: t('invitation.locationLabel'),
            value: study.captures_location
              ? tj('invitation.locationValue')
              : tj('invitation.locationNone'),
          },
        ]
      : [];

  // Keep the typed code in session when backing out of an error or blocked card (AP-028).
  const goBackKeepingCode = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/join/code');
    }
  };

  // Clears any saved code and resets the join session when the user declines.
  const leave = () => {
    setShowDecline(false);
    void clearInviteCode();
    reset();
    router.replace('/');
  };

  // Saves the code locally so the participant can pick up the invitation later.
  const decideLater = () => {
    if (code) {
      void saveInviteCode(code);
    }
    setShowLater(false);
  };

  // Avoid a loading flash when returning to this screen with a lookup already in memory.
  const effectiveView: ViewState =
    !returnToInvitation && lookup && view.kind === 'loading'
      ? { kind: 'ready' }
      : view;

  const blockedView =
    effectiveView.kind === 'blocked'
      ? blockedStateView(effectiveView.status, effectiveView.erasureDueAt)
      : null;

  const insets = useSafeAreaInsets();

  return (
    <Screen scroll={false} contentStyle={styles.staticRoot} edges={['top']}>
      <StatusBar style="dark" />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          poster ? styles.contentPoster : styles.contentCode,
          effectiveView.kind !== 'ready' && {
            paddingBottom: Math.max(spacing.xl, insets.bottom + spacing.md),
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={styles.scroll}
      >
        <View style={styles.header}>
          <BackButton onPress={goBackKeepingCode} />
        </View>

        {effectiveView.kind === 'ready' && study && lookup ? (
          <>
            <Text style={typography.title}>{t('invitation.title')}</Text>

            <Card style={styles.studyCard}>
              <View style={styles.studyIntro}>
                <Text style={typography.heading}>{study.title}</Text>
                {study.description ? (
                  <Text style={styles.description}>{study.description}</Text>
                ) : null}
                {lookup.code_kind === 'study' ? (
                  <Text style={styles.codeKind}>
                    {lookup.requires_approval
                      ? tj('invitation.studyCodeNote')
                      : tj('invitation.studyCodeImmediate')}
                  </Text>
                ) : null}
              </View>

              <View style={styles.divider} />

              <View style={styles.details}>
                {details.map((detail) => (
                  <View key={detail.label} style={styles.detailRow}>
                    <View style={styles.detailIcon}>
                      <Ionicons name={detail.icon} size={20} color={colors.primary} />
                    </View>
                    <View style={styles.detailText}>
                      <Text style={styles.detailLabel}>{detail.label}</Text>
                      <Text style={styles.detailValue}>{detail.value}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </Card>

            {lookup.requires_approval ? (
              <View style={styles.approvalBox}>
                <Ionicons
                  name="information-circle-outline"
                  size={20}
                  color={colors.primaryDark}
                />
                <Text style={styles.approvalText}>{tj('invitation.approvalNotice')}</Text>
              </View>
            ) : null}
          </>
        ) : effectiveView.kind === 'blocked' && blockedView ? (
          <>
            <Text style={typography.title}>{blockedView.title}</Text>

            <Card style={styles.stateCard}>
              <Ionicons
                name={blockedView.icon}
                size={28}
                color={colors.primaryDark}
              />
              {effectiveView.studyTitle ? (
                <Text style={styles.stateTitle}>{effectiveView.studyTitle}</Text>
              ) : null}
              <Text style={styles.stateText}>{blockedView.body}</Text>
            </Card>

            <View style={styles.spacer} />

            <View style={styles.actions}>
              <Button label={t('common.back')} onPress={goBackKeepingCode} />
            </View>
          </>
        ) : effectiveView.kind === 'error' ? (
          <>
            <Text style={typography.title}>{effectiveView.title}</Text>

            <Card style={styles.stateCard}>
              <Ionicons
                name="alert-circle-outline"
                size={28}
                color={colors.primaryDark}
              />
              <Text style={styles.stateText}>{effectiveView.body}</Text>
            </Card>

            <View style={styles.spacer} />

            <View style={styles.actions}>
              {effectiveView.retryable ? (
                <Button
                  label={tj('invitation.retry')}
                  onPress={() => setAttempt((value) => value + 1)}
                />
              ) : null}
              <Button
                label={t('common.back')}
                variant={effectiveView.retryable ? 'secondary' : 'primary'}
                onPress={goBackKeepingCode}
              />
            </View>
          </>
        ) : (
          <>
            <Card style={styles.stateCard}>
              <ActivityIndicator color={colors.primary} size="small" />
              <Text style={styles.stateText}>{tj('invitation.loading')}</Text>
            </Card>

            <View style={styles.spacer} />
          </>
        )}
      </ScrollView>

      {effectiveView.kind === 'ready' && study && lookup ? (
        <View
          style={[
            styles.stickyFooter,
            { paddingBottom: Math.max(spacing.md, insets.bottom + spacing.xs) },
          ]}
        >
          <Button
            label={t('invitation.accept')}
            onPress={() => router.push('/join/consent')}
          />
          <View style={styles.secondaryActions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowDecline(true)}
              style={({ pressed }) => [styles.secondaryLink, pressed && styles.pressed]}
            >
              <Text style={styles.secondaryLinkText}>{t('invitation.decline')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowLater(true)}
              style={({ pressed }) => [styles.secondaryLink, pressed && styles.pressed]}
            >
              <Text style={styles.laterLabel}>{tj('invitation.later')}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <ConfirmSheet
        body={tj(
          lookup?.code_kind === 'study'
            ? 'invitation.declineBodyPoster'
            : 'invitation.declineBodyPersonal',
        )}
        cancelLabel={tj('invitation.declineBack')}
        confirmLabel={tj('invitation.declineConfirm')}
        onCancel={() => setShowDecline(false)}
        onConfirm={leave}
        title={tj('invitation.declineTitle')}
        tone="dark"
        visible={showDecline}
      />

      <ConfirmSheet
        body={tj('invitation.laterBody')}
        confirmLabel={tj('invitation.laterOk')}
        onCancel={() => setShowLater(false)}
        onConfirm={decideLater}
        title={tj('invitation.laterTitle')}
        visible={showLater}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  staticRoot: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  stickyFooter: {
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    backgroundColor: colors.background,
  },
  secondaryActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-around',
    gap: spacing.sm,
  },
  secondaryLink: {
    minHeight: 40,
    paddingHorizontal: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryLinkText: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.textBody,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
    gap: spacing.lg,
  },
  contentCode: {
    paddingBottom: 12,
  },
  // poster layout is slightly tighter so everything fits above the fold
  contentPoster: {
    gap: 12,
    paddingBottom: 24,
  },
  header: {
    height: 48,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  studyCard: {
    gap: spacing.lg,
    padding: spacing.xl,
  },
  studyIntro: {
    gap: 6,
  },
  description: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textBody,
  },
  codeKind: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 19,
    color: colors.textMuted,
  },
  divider: {
    height: 1,
    backgroundColor: colors.divider,
  },
  details: {
    gap: 14,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
  },
  detailIcon: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  detailText: {
    flex: 1,
    gap: 1,
  },
  detailLabel: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  detailValue: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  approvalBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    borderRadius: radii.xl,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.primarySoft,
  },
  approvalText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  stateCard: {
    alignItems: 'center',
    gap: spacing.md,
    borderRadius: radii.card,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
  },
  stateTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    textAlign: 'center',
    color: colors.text,
  },
  stateText: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    color: colors.textBody,
  },
  spacer: {
    flexGrow: 1,
  },
  actions: {
    gap: 10,
  },
  later: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  laterLabel: {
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
