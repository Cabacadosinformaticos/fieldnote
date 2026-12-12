// Shared React context and API orchestration for the multi-step study join wizard.
// Handles invite-code joins, volunteer-pool invitations and account-detour returns.

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

import { accountClient, api, deviceClient } from '@/api/client';
import { getAndroidId } from '@/api/device';
import { apiErrorMessage, networkErrorMessage, readApiErrorCode } from '@/api/errors';
import type { components } from '@/api/schema';
import { ta } from '@/i18n/ta';
import { tj } from '@/i18n/tj';
import {
  acceptPoolInvitation,
  getAccount,
  getAccountToken,
  getPoolCredential,
} from '@/state/actions';
import { emitParticipationChanged } from '@/state/participationEvents';
import {
  getDeviceToken,
  getParticipation,
  participationFromMe,
  saveDeviceToken,
  saveParticipation,
  type ConsentSnapshot,
  type ParticipantMe,
  type ParticipationStatus,
} from '@/state/participations';
import { focusStudyOutsideReact } from '@/state/studyFocus';

export type InvitationLookup = components['schemas']['InvitationLookupResponse'];
export type ExistingParticipation = NonNullable<InvitationLookup['existing_participation']>;
export type StudyAnswer = components['schemas']['StudyAnswerIn'];
export type AvailabilityInput = components['schemas']['AvailabilityUpdate'];
export type AcceptOutcome = components['schemas']['InvitationAcceptResponse']['outcome'];

// Narrow view of the date fields added to ExistingParticipationOut; kept here because
// export-types-all.cmd exits after regenerating the dashboard schema without `call` on npm.
type ExistingParticipationDates = {
  entered_at?: string | null;
  left_at?: string | null;
};

/**
 * Reads `entered_at` and `left_at` from `existing_participation` (AP-040).
 *
 * // Examples:
 * // existingParticipationDates({ entered_at: '2026-10-09T10:00:00Z', left_at: null }) -> { enteredAt: '2026-10-09T10:00:00Z', leftAt: null }
 * // existingParticipationDates(null) -> { enteredAt: null, leftAt: null }
 */
export function existingParticipationDates(
  existing: (ExistingParticipation & ExistingParticipationDates) | null | undefined,
): { enteredAt: string | null; leftAt: string | null } {
  const dated = existing as ExistingParticipationDates | null | undefined;
  return {
    enteredAt: dated?.entered_at ?? null,
    leftAt: dated?.left_at ?? null,
  };
}

export type AcceptInvitationResult =
  | {
      ok: true;
      outcome: AcceptOutcome;
      deviceToken: string;
      participant: ParticipantMe;
    }
  | {
      ok: false;
      error: string;
      errorCode: string | null;
      network: boolean;
    };

// Tracks the active pool invitation for acceptInvitation without changing app/join/availability.tsx.
let activePoolInvitation: { invitationId: string; studyId: string } | null = null;

// Picks the right explanation when a pool join fails with already_participating.
async function statusMessageForExistingStudy(studyId: string): Promise<string> {
  let status: ParticipationStatus | null = null;
  // Prefer the local SQLite cache; fall back to the account endpoint on a fresh device.
  const cached = await getParticipation(studyId).catch(() => null);
  if (cached) {
    status = cached.status;
  } else {
    const accountToken = await getAccountToken().catch(() => null);
    if (accountToken) {
      const { data } = await getAccount(accountToken);
      const matched = data?.participations.find((row) => row.study.id === studyId);
      status = matched?.status ?? null;
    }
  }

  switch (status) {
    case 'removed':
      return tj('error.participationRemoved');
    case 'erasure_scheduled':
      return tj('error.erasureScheduled');
    case 'declined':
      return tj('error.entryDeclined');
    case 'withdrawn':
      return ta('poolInvite.alreadyWithdrawnBody');
    case 'pending_approval':
      return ta('poolInvite.alreadyPendingBody');
    default:
      return ta('poolInvite.alreadyParticipating');
  }
}

// Completes a join that started from a volunteer-pool invitation instead of an invite code.
async function acceptPoolInvitationInFlow(
  lookup: InvitationLookup,
  invitationId: string,
  answers: StudyAnswer[],
): Promise<AcceptInvitationResult> {
  const credential = await getPoolCredential().catch(() => null);
  if (!credential) {
    // Shouldn't happen mid-flow, but bail cleanly if the pool credential disappeared.
    return {
      ok: false,
      error: ta('poolInvite.acceptError'),
      errorCode: 'invalid_pool_credential',
      network: false,
    };
  }

  const studyId = lookup.study.id;
  const accepted = await acceptPoolInvitation(credential, invitationId, {
    android_id: getAndroidId() ?? null,
    locale: 'pt',
    consent_version: lookup.consent_version,
    answers,
  });

  if (!accepted.data) {
    const errorCode = readApiErrorCode(accepted.error);
    if (errorCode === 'already_participating') {
      return {
        ok: false,
        error: await statusMessageForExistingStudy(studyId),
        errorCode,
        network: false,
      };
    }
    const isNetwork =
      typeof accepted.error === 'object' &&
      accepted.error !== null &&
      'network' in accepted.error;
    // Distinguish network timeouts/offline from server validation errors for the UI.
    return {
      ok: false,
      error: isNetwork ? networkErrorMessage() : apiErrorMessage(accepted.error),
      errorCode,
      network: isNetwork,
    };
  }

  const deviceToken = accepted.data.device_token;
  await saveDeviceToken(studyId, deviceToken);

  const authed = deviceClient(deviceToken);
  // Seed a fallback ParticipantMe from the pool response in case /me fails right after.
  let participant: ParticipantMe = {
    id: accepted.data.participant.id,
    study: accepted.data.participant.study,
    status: accepted.data.participant.status,
    alias: accepted.data.participant.alias,
    locale: 'pt',
    entered_at: new Date().toISOString(),
    left_at: null,
    availability_any_time: false,
    has_consent: accepted.data.participant.has_consent,
    push_token_registered: false,
    erasure_requested_at: null,
    erasure_due_at: null,
    status_before_erasure: null,
  };
  try {
    const me = await authed.GET('/api/v1/participation/me');
    if (me.data) {
      participant = me.data;
    }
  } catch {
    // Keep the summary returned by the pool accept route when /me fails transiently.
  }

  const consentSnapshot: ConsentSnapshot = {
    consentText: lookup.study.consent_text,
    consentVersion: lookup.consent_version,
    consentedAt: new Date().toISOString(),
  };

  await saveParticipation(participationFromMe(participant, consentSnapshot));
  emitParticipationChanged();
  focusStudyOutsideReact(participant.study.id);
  // só limpar depois de guardar a participação, senão uma nova tentativa perde o convite
  activePoolInvitation = null;

  return {
    ok: true,
    outcome: accepted.data.outcome,
    deviceToken,
    participant,
  };
}

/**
 * Accepts or resumes an invitation in one place across join/availability, join/return and
 * join/already (AP-004, AP-039). Persists the rotated device token, refreshes /participation/me
 * to store the full local card (plus the write-once consent snapshot on fresh join), and
 * focuses the study before returning.
 */
export async function acceptInvitation(
  lookup: InvitationLookup,
  code: string,
  answers: StudyAnswer[] = [],
  options?: { recordConsent?: boolean },
): Promise<AcceptInvitationResult> {
  // Pool joins reuse the same availability screen without a code, so branch to the pool endpoint here.
  if (
    !code &&
    activePoolInvitation &&
    activePoolInvitation.studyId === lookup.study.id
  ) {
    return acceptPoolInvitationInFlow(
      lookup,
      activePoolInvitation.invitationId,
      answers,
    );
  }

  const studyId = lookup.study.id;
  // hardcoded 'pt' for now while the app only ships in Portuguese
  const body = {
    code,
    android_id: getAndroidId(),
    locale: 'pt' as const,
    consent_version: lookup.consent_version,
    answers,
  };

  try {
    // Attach the account token if present so the server links the study; otherwise reuse device token or go anon.
    const storedToken = await getDeviceToken(studyId).catch(() => null);
    const accountToken = await getAccountToken().catch(() => null);
    const fallbackClient = storedToken ? deviceClient(storedToken) : api;

    let accepted = await (accountToken ? accountClient(accountToken) : fallbackClient).POST(
      '/api/v1/participation/invitations/accept',
      { body },
    );

    // If a stale or unconfirmed account token sits on the phone for a code that does not require
    // an account, retry once without the account header so the participant is not blocked.
    if (!accepted.data && accountToken && !lookup.requires_account) {
      const errorCode = readApiErrorCode(accepted.error);
      if (errorCode === 'invalid_account_token' || errorCode === 'account_unconfirmed') {
        accepted = await fallbackClient.POST('/api/v1/participation/invitations/accept', {
          body,
        });
      }
    }

    if (!accepted.data) {
      return {
        ok: false,
        error: apiErrorMessage(accepted.error),
        errorCode: readApiErrorCode(accepted.error),
        network: false,
      };
    }

    if (accepted.data.device_token) {
      await saveDeviceToken(studyId, accepted.data.device_token);
    }

    const deviceToken = accepted.data.device_token ?? storedToken;
    if (!deviceToken) {
      return {
        ok: false,
        error: tj('error.generic'),
        errorCode: null,
        network: false,
      };
    }

    const authed = deviceClient(deviceToken);
    let participant: ParticipantMe = accepted.data.participant;
    try {
      const me = await authed.GET('/api/v1/participation/me');
      if (me.data) {
        participant = me.data;
      }
    } catch {
      // Keep the ParticipantMeOut already returned by /invitations/accept.
    }

    const isFreshJoin =
      Boolean(options?.recordConsent) ||
      accepted.data.outcome === 'joined' ||
      accepted.data.outcome === 'pending_approval';

    let consentSnapshot: ConsentSnapshot | undefined;
    if (isFreshJoin) {
      // Snapshot the consent text at join time so later study edits don't rewrite what was accepted.
      consentSnapshot = {
        consentText: lookup.study.consent_text,
        consentVersion: lookup.consent_version,
        consentedAt: new Date().toISOString(),
      };
    } else {
      // After a reinstall or clear-data, recover the accepted consent snapshot when available.
      try {
        const consent = await authed.GET('/api/v1/participation/me/consent');
        if (consent.data) {
          consentSnapshot = {
            consentText: consent.data.text,
            consentVersion: consent.data.version,
            consentedAt: consent.data.accepted_at,
          };
        }
      } catch {
        // Older participations or transient errors fall back to the study summary text.
      }
    }

    await saveParticipation(participationFromMe(participant, consentSnapshot));
    emitParticipationChanged();
    focusStudyOutsideReact(participant.study.id);

    return {
      ok: true,
      outcome: accepted.data.outcome,
      deviceToken,
      participant,
    };
  } catch {
    return {
      ok: false,
      error: networkErrorMessage(),
      errorCode: null,
      network: true,
    };
  }
}

type JoinSource = 'code' | 'pool';

type JoinSession = {
  source: JoinSource;
  invitationId: string | null;
  code: string | null;
  lookup: InvitationLookup | null;
  answers: StudyAnswer[];
  availability: AvailabilityInput | null;
  /**
   * Contract for the account detour (AP-020): /join/account sets this to true right before
   * pushing /account or /account/restore. The account screens (app/account/{code,email,restore,
   * restored}.tsx) read useJoinSession().returnToInvitation and, when true, finish
   * with router.dismissTo('/join/invitation') instead of /settings or /(tabs).
   * /join/invitation then repeats the lookup with the account token and clears the flag.
   */
  returnToInvitation: boolean;
  startJoin: (code: string) => void;
  startPoolJoin: (invitationId: string, lookup: InvitationLookup) => void;
  setLookup: (lookup: InvitationLookup | null) => void;
  setAnswers: (answers: StudyAnswer[]) => void;
  setAvailability: (availability: AvailabilityInput | null) => void;
  setReturnToInvitation: (value: boolean) => void;
  reset: () => void;
};

const JoinSessionContext = createContext<JoinSession | null>(null);

/** Holds the in-progress join wizard state across screens until reset or accepted. */
export function JoinProvider({ children }: { children: ReactNode }) {
  const [source, setSource] = useState<JoinSource>('code');
  const [invitationId, setInvitationId] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [lookup, setLookupState] = useState<InvitationLookup | null>(null);
  const [answers, setAnswersState] = useState<StudyAnswer[]>([]);
  const [availability, setAvailabilityState] = useState<AvailabilityInput | null>(null);
  const [returnToInvitation, setReturnToInvitationState] = useState(false);

  const value = useMemo<JoinSession>(
    () => ({
      source,
      invitationId,
      code,
      lookup,
      answers,
      availability,
      returnToInvitation,
      startJoin: (nextCode) => {
        // Clear any leftover pool state when starting a code-based join.
        activePoolInvitation = null;
        setSource('code');
        setInvitationId(null);
        setCode(nextCode);
        setLookupState(null);
        setAnswersState([]);
        setAvailabilityState(null);
        setReturnToInvitationState(false);
      },
      startPoolJoin: (nextInvitationId, nextLookup) => {
        // Mirror in module scope too so acceptInvitation can reach it without changing screen signatures.
        activePoolInvitation = {
          invitationId: nextInvitationId,
          studyId: nextLookup.study.id,
        };
        setSource('pool');
        setInvitationId(nextInvitationId);
        setCode(null);
        setLookupState(nextLookup);
        setAnswersState([]);
        setAvailabilityState(null);
        setReturnToInvitationState(false);
      },
      setLookup: setLookupState,
      setAnswers: setAnswersState,
      setAvailability: setAvailabilityState,
      setReturnToInvitation: setReturnToInvitationState,
      reset: () => {
        // Wipe both React state and the module-level pool tracker when leaving the wizard.
        activePoolInvitation = null;
        setSource('code');
        setInvitationId(null);
        setCode(null);
        setLookupState(null);
        setAnswersState([]);
        setAvailabilityState(null);
        setReturnToInvitationState(false);
      },
    }),
    [answers, availability, code, invitationId, lookup, returnToInvitation, source],
  );

  return <JoinSessionContext.Provider value={value}>{children}</JoinSessionContext.Provider>;
}

// Guarded hook so forgetting <JoinProvider> fails loudly instead of returning null.
export function useJoinSession(): JoinSession {
  const session = useContext(JoinSessionContext);

  if (!session) {
    throw new Error('useJoinSession must be used inside JoinProvider');
  }

  return session;
}
