import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

import { accountClient, api, deviceClient } from '@/api/client';
import { getAndroidId } from '@/api/device';
import { apiErrorMessage, networkErrorMessage } from '@/api/errors';
import type { components } from '@/api/schema';
import { tj } from '@/i18n/tj';
import { getAccountToken } from '@/state/actions';
import { emitParticipationChanged } from '@/state/participationEvents';
import {
  getDeviceToken,
  participationFromMe,
  saveDeviceToken,
  saveParticipation,
  type ConsentSnapshot,
  type ParticipantMe,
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

type ApiErrorBody = {
  error?: {
    code?: string;
  };
};

function readApiErrorCode(error: unknown): string | null {
  const code = (error as ApiErrorBody | undefined)?.error?.code;
  return typeof code === 'string' && code.length > 0 ? code : null;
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
  const studyId = lookup.study.id;
  const body = {
    code,
    android_id: getAndroidId(),
    locale: 'pt' as const,
    consent_version: lookup.consent_version,
    answers,
  };

  try {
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

type JoinSession = {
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
  setLookup: (lookup: InvitationLookup | null) => void;
  setAnswers: (answers: StudyAnswer[]) => void;
  setAvailability: (availability: AvailabilityInput | null) => void;
  setReturnToInvitation: (value: boolean) => void;
  reset: () => void;
};

const JoinSessionContext = createContext<JoinSession | null>(null);

export function JoinProvider({ children }: { children: ReactNode }) {
  const [code, setCode] = useState<string | null>(null);
  const [lookup, setLookupState] = useState<InvitationLookup | null>(null);
  const [answers, setAnswersState] = useState<StudyAnswer[]>([]);
  const [availability, setAvailabilityState] = useState<AvailabilityInput | null>(null);
  const [returnToInvitation, setReturnToInvitationState] = useState(false);

  const value = useMemo<JoinSession>(
    () => ({
      code,
      lookup,
      answers,
      availability,
      returnToInvitation,
      startJoin: (nextCode) => {
        setCode(nextCode);
        setLookupState(null);
        setAnswersState([]);
        setAvailabilityState(null);
        setReturnToInvitationState(false);
      },
      setLookup: setLookupState,
      setAnswers: setAnswersState,
      setAvailability: setAvailabilityState,
      setReturnToInvitation: setReturnToInvitationState,
      reset: () => {
        setCode(null);
        setLookupState(null);
        setAnswersState([]);
        setAvailabilityState(null);
        setReturnToInvitationState(false);
      },
    }),
    [answers, availability, code, lookup, returnToInvitation],
  );

  return <JoinSessionContext.Provider value={value}>{children}</JoinSessionContext.Provider>;
}

export function useJoinSession(): JoinSession {
  const session = useContext(JoinSessionContext);

  if (!session) {
    throw new Error('useJoinSession must be used inside JoinProvider');
  }

  return session;
}
