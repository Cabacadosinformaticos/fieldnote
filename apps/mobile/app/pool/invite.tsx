// Pool study invitation screen opened from push notifications or /pool/settings.
// Checks for existing participation on this device/account before handing off to the standard join flow.
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import type { ComponentProps } from 'react';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { deviceClient } from '@/api/client';
import { apiErrorMessage } from '@/api/errors';
import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { Note } from '@/components/account/Note';
import { accountHref } from '@/components/account/navigation';
import {
  formatDate,
  formatEntryTypes,
  formatPeriod,
  formatTeam,
} from '@/components/join/format';
import { ta } from '@/i18n/ta';
import { tj } from '@/i18n/tj';
import {
  declinePoolInvitation,
  getAccount,
  getAccountToken,
  getErasureDue,
  getPoolCredential,
  getPoolInvitation,
  type ParticipantStatus,
  type PoolInvitation,
} from '@/state/actions';
import { useJoinSession, type InvitationLookup } from '@/state/join';
import {
  getDeviceToken,
  getParticipation,
} from '@/state/participations';
import { focusStudyOutsideReact } from '@/state/studyFocus';
import { colors, fonts, radii, spacing } from '@/theme';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

type ExistingState = {
  status: ParticipantStatus;
  erasureDueAt: string | null;
};

// Maps an already-present participation status to its status card and jump-to action.
function existingStateCard(
  existing: ExistingState,
  studyId: string,
): {
  icon: IoniconName;
  title: string;
  body: string;
  primaryLabel?: string;
  onPrimary?: () => void;
} {
  switch (existing.status) {
    case 'active':
      return {
        icon: 'checkmark-circle-outline',
        title: ta('poolInvite.alreadyActiveTitle'),
        body: ta('poolInvite.alreadyActiveBody'),
        primaryLabel: ta('poolInvite.openStudy'),
        onPrimary: () => {
          focusStudyOutsideReact(studyId);
          router.replace('/(tabs)');
        },
      };
    case 'pending_approval':
      return {
        icon: 'time-outline',
        title: ta('poolInvite.alreadyPendingTitle'),
        body: ta('poolInvite.alreadyPendingBody'),
        primaryLabel: ta('poolInvite.openWaiting'),
        onPrimary: () => {
          router.replace({ pathname: '/join/waiting', params: { studyId } });
        },
      };
    case 'withdrawn':
      return {
        icon: 'return-down-back-outline',
        title: ta('poolInvite.alreadyWithdrawnTitle'),
        body: ta('poolInvite.alreadyWithdrawnBody'),
        primaryLabel: ta('poolInvite.openDetails'),
        onPrimary: () => {
          router.replace({ pathname: '/study/[id]', params: { id: studyId } });
        },
      };
    case 'removed':
      return {
        icon: 'remove-circle-outline',
        title: tj('invitation.removedTitle'),
        body: tj('invitation.removedBody'),
      };
    case 'erasure_scheduled': {
      const dueDate = existing.erasureDueAt ? formatDate(existing.erasureDueAt) : '';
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

// Checks live device endpoint, local cache, and account list (cheapest/freshest order) for prior participation.
async function detectExistingParticipation(
  studyId: string,
): Promise<ExistingState | null> {
  const token = await getDeviceToken(studyId).catch(() => null);
  if (token) {
    try {
      const { data } = await deviceClient(token).GET('/api/v1/participation/me');
      if (data) {
        return {
          status: data.status,
          erasureDueAt: data.erasure_due_at,
        };
      }
    } catch {
      // Fall back to cached local card below when offline.
    }
  }

  const cached = await getParticipation(studyId).catch(() => null);
  if (cached) {
    const due = await getErasureDue(studyId).catch(() => null);
    return { status: cached.status, erasureDueAt: due };
  }

  // Fallback to account participations in case they joined from another device.
  const accountToken = await getAccountToken().catch(() => null);
  if (accountToken) {
    const { data } = await getAccount(accountToken);
    const matched = data?.participations.find((row) => row.study.id === studyId);
    if (matched) {
      return {
        status: matched.status,
        erasureDueAt: matched.erasure_due_at,
      };
    }
  }

  return null;
}

/** Displays a pool invitation, guards against duplicate participation, and handles accept/decline. */
export default function PoolInviteScreen() {
  const params = useLocalSearchParams<{ id?: string; invitationId?: string }>();
  const invitationId =
    typeof params.invitationId === 'string' && params.invitationId.length > 0
      ? params.invitationId
      : typeof params.id === 'string'
        ? params.id
        : '';
  const { startPoolJoin } = useJoinSession();
  const [credential, setCredential] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<PoolInvitation | null>(null);
  const [existing, setExisting] = useState<ExistingState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDecline, setShowDecline] = useState(false);
  const [showLater, setShowLater] = useState(false);

  // Loads the pool invitation by id and checks whether the participant is already in this study.
  useEffect(() => {
    let active = true;

    const load = async () => {
      const stored = await getPoolCredential().catch(() => null);
      if (!active) {
        return;
      }
      if (!stored || !invitationId) {
        setError(ta('poolInvite.loadError'));
        return;
      }

      setCredential(stored);
      const { data } = await getPoolInvitation(stored, invitationId);
      if (!active) {
        return;
      }
      if (!data) {
        setError(ta('poolInvite.loadError'));
        return;
      }

      setInvitation(data);
      const found = await detectExistingParticipation(data.study.id);
      if (active) {
        setExisting(found);
      }
    };

    void load();

    return () => {
      active = false;
    };
  }, [invitationId]);

  // Bridges the pool invitation into the shared join session and enters /join/consent.
  const startJoinFlow = () => {
    if (!invitation) {
      return;
    }

    // Feed the standard join flow (consent -> questions -> hours -> notifications) with this
    // pool invitation so pool acceptance follows the exact same steps as code acceptance (AP-022).
    const maybeQuestions = (
      invitation as PoolInvitation & {
        questions?: InvitationLookup['questions'];
      }
    ).questions;
    const lookup: InvitationLookup = {
      code_kind: 'personal',
      study: invitation.study,
      requires_approval: false,
      requires_account: false,
      consent_version: invitation.consent_version,
      questions: Array.isArray(maybeQuestions) ? maybeQuestions : [],
      existing_participation: null,
    };

    startPoolJoin(invitation.id, lookup);
    router.push('/join/consent');
  };

  // Declines the invitation on the server and returns to pool settings.
  const decline = async () => {
    if (!credential || !invitation) {
      return;
    }

    setShowDecline(false);
    setBusy(true);
    setError(null);
    const { error: apiError } = await declinePoolInvitation(
      credential,
      invitation.id,
    );
    setBusy(false);

    if (apiError !== null) {
      setError(apiErrorMessage(apiError));
      return;
    }

    router.replace(accountHref('/pool/settings'));
  };

  if (!invitation) {
    return (
      <Screen contentStyle={styles.content}>
        <StatusBar style="dark" />
        <View style={styles.header}>
          <BackButton onPress={() => router.back()} />
        </View>
        <Text style={styles.body}>
          {error ?? ta('account.loading')}
        </Text>
      </Screen>
    );
  }

  const study = invitation.study;

  if (existing) {
    const stateCard = existingStateCard(existing, study.id);
    return (
      <Screen contentStyle={styles.content}>
        <StatusBar style="dark" />
        <View style={styles.header}>
          <BackButton onPress={() => router.back()} />
        </View>
        <Text style={styles.title}>{stateCard.title}</Text>
        <View style={styles.stateCard}>
          <Ionicons name={stateCard.icon} size={28} color={colors.primaryDark} />
          <Text style={styles.stateTitle}>{study.title}</Text>
          <Text style={styles.stateText}>{stateCard.body}</Text>
        </View>
        <View style={styles.spacer} />
        <View style={styles.actions}>
          {stateCard.primaryLabel && stateCard.onPrimary ? (
            <Button
              label={stateCard.primaryLabel}
              onPress={stateCard.onPrimary}
            />
          ) : null}
          <Button
            label={ta('common.back')}
            onPress={() => router.back()}
            variant={stateCard.primaryLabel ? 'secondary' : 'primary'}
          />
        </View>
      </Screen>
    );
  }

  if (invitation.status !== 'sent') {
    const expired = invitation.status === 'expired';
    return (
      <Screen contentStyle={styles.content}>
        <StatusBar style="dark" />
        <View style={styles.header}>
          <BackButton onPress={() => router.back()} />
        </View>
        <Text style={styles.title}>
          {expired ? ta('poolInvite.expiredTitle') : ta('poolInvite.answeredTitle')}
        </Text>
        <View style={styles.stateCard}>
          <Ionicons
            name={expired ? 'time-outline' : 'checkmark-circle-outline'}
            size={28}
            color={colors.primaryDark}
          />
          <Text style={styles.stateTitle}>{study.title}</Text>
          <Text style={styles.stateText}>
            {expired ? ta('poolInvite.expiredBody') : ta('poolInvite.answeredBody')}
          </Text>
        </View>
        <View style={styles.spacer} />
        <Button label={ta('common.back')} onPress={() => router.back()} />
      </Screen>
    );
  }

  const details: { icon: IoniconName; label: string; value: string }[] = [
    {
      icon: 'person-outline',
      label: ta('poolInvite.team'),
      value: formatTeam(study.team),
    },
    {
      icon: 'calendar-outline',
      label: ta('poolInvite.duration'),
      value: formatPeriod(study.starts_on, study.ends_on),
    },
    {
      icon: 'notifications-outline',
      label: ta('poolInvite.requests'),
      value: ta('poolInvite.requestsFormat', {
        perDay: study.requests_per_day,
        minutes: study.expected_minutes_per_day,
      }),
    },
    {
      icon: 'camera-outline',
      label: ta('poolInvite.records'),
      value: formatEntryTypes(study.entry_types),
    },
    {
      icon: 'location-outline',
      label: ta('poolInvite.location'),
      value: ta(
        study.captures_location
          ? 'poolInvite.locationYes'
          : 'poolInvite.locationNo',
      ),
    },
  ];

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
      </View>

      <Text style={styles.title}>{ta('poolInvite.title')}</Text>

      <Note
        body={ta('poolInvite.reason', { concelho: invitation.concelho })}
        icon="information-circle-outline"
        tone="info"
      />

      <View style={styles.card}>
        <View style={styles.studyIntro}>
          <Text style={styles.studyTitle}>{study.title}</Text>
          {study.description ? (
            <Text style={styles.studyBody}>{study.description}</Text>
          ) : null}
          <Text style={styles.expiry}>
            {ta('poolInvite.expiry', {
              received: formatDate(invitation.sent_at),
              expires: formatDate(invitation.expires_at),
            })}
          </Text>
        </View>

        <View style={styles.divider} />

        <View style={styles.details}>
          {details.map((detail) => (
            <View key={detail.label} style={styles.detailRow}>
              <View style={styles.detailIcon}>
                <Ionicons
                  name={detail.icon}
                  size={20}
                  color={colors.primary}
                />
              </View>
              <View style={styles.detailText}>
                <Text style={styles.detailLabel}>{detail.label}</Text>
                <Text style={styles.detailValue}>{detail.value}</Text>
              </View>
            </View>
          ))}
        </View>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.spacer} />

      <View style={styles.actions}>
        <Button
          disabled={busy}
          label={ta('poolInvite.accept')}
          onPress={startJoinFlow}
        />
        <Button
          disabled={busy}
          label={busy ? ta('poolInvite.declining') : ta('poolInvite.decline')}
          onPress={() => setShowDecline(true)}
          variant="secondary"
        />
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowLater(true)}
          style={({ pressed }) => [styles.later, pressed && styles.pressed]}
        >
          <Text style={styles.laterLabel}>{ta('poolInvite.later')}</Text>
        </Pressable>
      </View>

      <ConfirmSheet
        body={ta('poolInvite.declineBody')}
        cancelLabel={ta('poolInvite.declineBack')}
        confirmLabel={ta('poolInvite.declineConfirm')}
        onCancel={() => setShowDecline(false)}
        onConfirm={() => {
          void decline();
        }}
        title={ta('poolInvite.declineTitle')}
        tone="dark"
        visible={showDecline}
      />

      <ConfirmSheet
        body={ta('poolInvite.laterBody', {
          date: formatDate(invitation.expires_at),
        })}
        confirmLabel={ta('poolInvite.laterOk')}
        onCancel={() => setShowLater(false)}
        onConfirm={() => setShowLater(false)}
        title={ta('poolInvite.laterTitle')}
        visible={showLater}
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
  stateCard: {
    alignItems: 'center',
    gap: spacing.md,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.card,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.surface,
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
  card: {
    gap: spacing.md,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.card,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.surface,
  },
  studyIntro: {
    gap: 6,
  },
  studyTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.22,
    color: colors.text,
  },
  studyBody: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.textBody,
  },
  expiry: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  divider: {
    height: 1,
    backgroundColor: colors.divider,
  },
  details: {
    gap: 10,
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
    minWidth: 0,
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
  error: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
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
