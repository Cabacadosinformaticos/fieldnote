// Translates API error payloads and network failures into safe Portuguese UI strings.

import { tj } from '@/i18n/tj';

type ApiErrorBody = {
  error?: {
    code?: string;
  };
};

/** Reads the machine-readable error code returned by the API, if present. */
export function readApiErrorCode(error: unknown): string | null {
  const code = (error as ApiErrorBody | undefined)?.error?.code;
  return typeof code === 'string' && code.length > 0 ? code : null;
}

/** Turns the API error body into a Portuguese message, without leaking server wording. */
export function apiErrorMessage(error: unknown): string {
  const code = readApiErrorCode(error);

  // Keep a closed allowlist of codes so raw backend messages never reach participants.
  switch (code) {
    case 'invalid_code':
      return tj('error.invalidCode');
    case 'invalid_study_answer':
      return tj('error.invalidStudyAnswer');
    case 'invalid_availability':
      return tj('error.invalidAvailability');
    case 'account_required':
      return tj('error.accountRequired');
    case 'account_unconfirmed':
      return tj('error.accountUnconfirmed');
    case 'too_many_attempts':
      return tj('error.tooManyAttempts');
    case 'too_many_codes':
      return tj('error.tooManyCodes');
    case 'code_requested_too_soon':
      return tj('error.codeRequestedTooSoon');
    case 'invalid_sign_in_code':
      return tj('error.invalidSignInCode');
    case 'email_in_use':
      return tj('error.emailInUse');
    case 'mail_unavailable':
      return tj('error.mailUnavailable');
    case 'erasure_already_scheduled':
      return tj('error.erasureAlreadyScheduled');
    case 'erasure_not_applicable':
      return tj('error.erasureNotApplicable');
    case 'study_closed':
      return tj('error.studyClosed');
    case 'already_participating':
      return tj('error.alreadyParticipating');
    case 'invitation_expired':
      return tj('error.invitationExpired');
    case 'invitation_already_answered':
      return tj('error.invitationAlreadyAnswered');
    case 'participation_removed':
      return tj('error.participationRemoved');
    case 'erasure_scheduled':
      return tj('error.erasureScheduled');
    case 'entry_declined':
      return tj('error.entryDeclined');
    default:
      return tj('error.generic');
  }
}

/** Generic offline/transport failure copy when no HTTP error body came back. */
export function networkErrorMessage(): string {
  return tj('error.network');
}
