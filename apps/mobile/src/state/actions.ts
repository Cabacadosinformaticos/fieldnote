// Account, volunteer pool and local erasure actions used by settings, recovery and study screens.
// Centralises the typed API wrappers, SecureStore credentials and SQLite cleanup for participations.

import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';

import { accountClient, api, poolClient, type components } from '@/api/client';
import { cancelStudyLocalNotifications } from '@/notifications/localPlan';
import { queueDatabase } from '@/queue/database';
import { deleteStudyMedia, notifyOutbox } from '@/queue/outbox';
import { clearCachedStudy } from '@/queue/promptCache';
import { clearStudyPromptEvents } from '@/queue/promptEvents';
import {
  beginClearingStudy,
  endClearingStudy,
  waitForActiveFlush,
} from '@/queue/sender';
import {
  deviceTokenKey,
  getDeviceToken,
  listParticipations,
  saveDeviceToken,
  saveParticipation,
  type Participation,
} from '@/state/participations';

// SecureStore keys and SQLite filename kept together so local wipes do not miss one.
const ACCOUNT_TOKEN_KEY = 'fieldnote.account.token';
const PENDING_ACCOUNT_TOKEN_KEY = 'fieldnote.account.pendingToken';
const PENDING_RECOVERY_CODE_KEY = 'fieldnote.account.pendingCode';
const POOL_CREDENTIAL_KEY = 'fieldnote.pool.credential';
const ERASURE_DUES_KEY = 'fieldnote.erasure.dues';
const DATABASE_NAME = 'fieldnote-participations.db';

/** The consent text version the app shows; the API records it with each acceptance (FR-29). */
export const CONSENT_VERSION = '1.0';

export type ParticipantStatus = components['schemas']['ParticipantStatus'];
export type Locale = components['schemas']['Locale'];
export type AgeBand = components['schemas']['AgeBand'];
export type Gender = components['schemas']['Gender'];
export type Occupation = components['schemas']['Occupation'];
export type TransportMode = components['schemas']['TransportMode'];

export type StudySummary = components['schemas']['StudySummaryOut'];
export type AccountParticipation =
  components['schemas']['AccountParticipationOut'];
export type AccountOut = components['schemas']['app__schemas__account__AccountOut'];
export type PoolMember = components['schemas']['PoolMemberOut'];
export type PoolJoinOut = components['schemas']['PoolJoinOut'];
export type PoolInvitation = components['schemas']['PoolInvitationOut'];
export type PoolAccepted = components['schemas']['PoolInvitationAcceptOut'];
export type SignInOut = components['schemas']['SignInOut'];
export type RecoveryAccountOut = components['schemas']['RecoveryAccountOut'];
export type PoolJoinRequest = components['schemas']['PoolJoinRequest'];
export type PoolProfileUpdate = components['schemas']['PoolProfileUpdate'];

export type LinkCredentials = {
  device_tokens: string[];
  pool_credential: string | null;
};

// Shared discriminated result so screens handle HTTP errors and offline throws the same way.
export type ApiResult<T> = { data: T; error: null } | { data: null; error: unknown };

type TypedCall<T> = Promise<{
  data?: T;
  error?: unknown;
  response: Response;
}>;

/** Normalises an openapi-fetch result to the shape the screens already use. */
async function settle<T>(call: TypedCall<T>): Promise<ApiResult<T>> {
  try {
    const { data, error, response } = await call;
    if (response.ok) {
      return { data: data as T, error: null };
    }
    return { data: null, error: error ?? { network: true } };
  } catch {
    // fetch rejected before receiving a status (offline, DNS failure or abort)
    return { data: null, error: { network: true } };
  }
}

// In-memory mirror of the unconfirmed recovery pair for synchronous reads between screens.
let pendingRecoveryCode: string | null = null;
let pendingAccountToken: string | null = null;

/**
 * Keeps an unconfirmed recovery account (token + recovery code) in SecureStore until the
 * participant confirms they saved the code, then clears both (AP-019). The confirmed
 * `ACCOUNT_TOKEN_KEY` is only written once confirmation succeeds.
 */
export async function savePendingRecovery(
  token: string,
  code: string,
): Promise<void> {
  pendingAccountToken = token;
  pendingRecoveryCode = code;
  await Promise.all([
    SecureStore.setItemAsync(PENDING_ACCOUNT_TOKEN_KEY, token),
    SecureStore.setItemAsync(PENDING_RECOVERY_CODE_KEY, code),
  ]);
}

// Reads the pending recovery code synchronously during transitions before SecureStore resolves.
export function getPendingRecoveryCodeSync(): string | null {
  return pendingRecoveryCode;
}

// Loads the pending recovery code, falling back to SecureStore after an app restart.
export async function loadPendingRecoveryCode(): Promise<string | null> {
  if (pendingRecoveryCode) {
    return pendingRecoveryCode;
  }
  const stored = await SecureStore.getItemAsync(PENDING_RECOVERY_CODE_KEY).catch(
    () => null,
  );
  pendingRecoveryCode = stored;
  return stored;
}

// Loads the temporary account token waiting for recovery confirmation.
export async function getPendingAccountToken(): Promise<string | null> {
  if (pendingAccountToken) {
    return pendingAccountToken;
  }
  const stored = await SecureStore.getItemAsync(PENDING_ACCOUNT_TOKEN_KEY).catch(
    () => null,
  );
  pendingAccountToken = stored;
  return stored;
}

// Clears the unconfirmed recovery pair from both memory and SecureStore.
export async function clearPendingRecovery(): Promise<void> {
  pendingRecoveryCode = null;
  pendingAccountToken = null;
  await Promise.all([
    SecureStore.deleteItemAsync(PENDING_ACCOUNT_TOKEN_KEY).catch(() => undefined),
    SecureStore.deleteItemAsync(PENDING_RECOVERY_CODE_KEY).catch(() => undefined),
  ]);
}

// Stores the recovery code in memory while the user walks through confirmation.
export function setPendingRecoveryCode(code: string): void {
  pendingRecoveryCode = code;
}

// Reads the in-memory recovery code without touching SecureStore.
export function getPendingRecoveryCode(): string | null {
  return pendingRecoveryCode;
}

// Drops only the in-memory recovery code; leaves SecureStore intact.
export function clearPendingRecoveryCode(): void {
  pendingRecoveryCode = null;
}

// yes, every SecureStore key gets its own wrapper here so screens never hardcode key strings

// Reads the confirmed account bearer token from SecureStore.
export async function getAccountToken(): Promise<string | null> {
  return SecureStore.getItemAsync(ACCOUNT_TOKEN_KEY);
}

// Persists the confirmed account bearer token in SecureStore.
export async function saveAccountToken(token: string): Promise<void> {
  await SecureStore.setItemAsync(ACCOUNT_TOKEN_KEY, token);
}

// Removes the account token on sign-out or account deletion.
export async function clearAccountToken(): Promise<void> {
  await SecureStore.deleteItemAsync(ACCOUNT_TOKEN_KEY).catch(() => undefined);
}

// Reads the volunteer pool credential from SecureStore.
export async function getPoolCredential(): Promise<string | null> {
  return SecureStore.getItemAsync(POOL_CREDENTIAL_KEY);
}

// Saves the volunteer pool credential issued on pool signup.
export async function savePoolCredential(credential: string): Promise<void> {
  await SecureStore.setItemAsync(POOL_CREDENTIAL_KEY, credential);
}

// Deletes the pool credential when leaving the pool or wiping local data.
export async function clearPoolCredential(): Promise<void> {
  await SecureStore.deleteItemAsync(POOL_CREDENTIAL_KEY).catch(() => undefined);
}

/** Every device token on this phone, for account linking and restoring. */
export async function listDeviceTokens(): Promise<string[]> {
  const rows = await listParticipations();
  const tokens = await Promise.all(rows.map((row) => getDeviceToken(row.studyId)));

  // Drop studies whose token is missing (e.g. partial wipe or reinstall).
  return tokens.filter((token): token is string => Boolean(token));
}

/** The credentials the account routes accept to link what this phone holds. */
export async function linkableCredentials(): Promise<LinkCredentials> {
  return {
    device_tokens: await listDeviceTokens(),
    pool_credential: await getPoolCredential(),
  };
}

// Converts the API's account participation summary into the SQLite row input shape.
function participationInput(
  study: StudySummary,
  item: AccountParticipation,
): Parameters<typeof saveParticipation>[0] {
  return {
    studyId: study.id,
    title: study.title,
    description: study.description,
    consentText: study.consent_text,
    team: study.team,
    maxPromptsPerDay: study.max_prompts_per_day,
    todayFreeEntryDisplay: study.today_free_entry_display,
    status: item.status,
    alias: item.alias,
    startsOn: study.starts_on,
    endsOn: study.ends_on,
    timezone: study.timezone,
  };
}

/**
 * Restoring an account replaces the device token of every linked participation, so both the
 * tokens and the cached cards are taken from the API response.
 */
export async function applySignIn(result: SignInOut): Promise<void> {
  await saveAccountToken(result.account_token);

  for (const item of result.participations) {
    // Skip entries without a token (e.g. declined or already-erased studies).
    if (!item.device_token) {
      continue;
    }

    await saveDeviceToken(item.study.id, item.device_token);
    await saveParticipation(participationInput(item.study, item));
    await setErasureDue(item.study.id, item.erasure_due_at);
  }

  if (result.pool) {
    await savePoolCredential(result.pool.credential);
  }
}

/** Refresh the cached cards of the participations the account knows about. */
export async function applyAccountParticipations(account: AccountOut): Promise<void> {
  for (const item of account.participations) {
    await saveParticipation(participationInput(item.study, item));
    await setErasureDue(item.study.id, item.erasure_due_at);
  }
}

type ErasureDues = Record<string, string>;

// Reads the { studyId: isoTimestamp } map of pending erasures from SecureStore.
async function readErasureDues(): Promise<ErasureDues> {
  const raw = await SecureStore.getItemAsync(ERASURE_DUES_KEY);

  if (!raw) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object'
      ? (parsed as ErasureDues)
      : {};
  } catch {
    // Corrupted JSON shouldn't block the settings screen; treat as empty.
    return {};
  }
}

// Writes the erasure map back, deleting the key once nothing is scheduled so cold starts skip JSON.parse.
async function writeErasureDues(dues: ErasureDues): Promise<void> {
  if (Object.keys(dues).length === 0) {
    await SecureStore.deleteItemAsync(ERASURE_DUES_KEY).catch(() => undefined);
    return;
  }

  await SecureStore.setItemAsync(ERASURE_DUES_KEY, JSON.stringify(dues));
}

// Returns the full map of scheduled erasure timestamps keyed by study ID.
export async function erasureDues(): Promise<ErasureDues> {
  return readErasureDues();
}

// Returns the scheduled erasure ISO timestamp for one study, or null.
export async function getErasureDue(studyId: string): Promise<string | null> {
  const dues = await readErasureDues();
  return dues[studyId] ?? null;
}

// Records or clears the scheduled erasure timestamp for a single study.
export async function setErasureDue(
  studyId: string,
  dueAt: string | null,
): Promise<void> {
  const dues = await readErasureDues();

  if (dueAt) {
    dues[studyId] = dueAt;
  } else {
    delete dues[studyId];
  }

  await writeErasureDues(dues);
}

/**
 * The queued entries, their media files and both activity caches are study data, so an erasure
 * request discards them at once (security.md, "Erasure started by the participant"). SQLite can
 * reject a write while another screen is reading, so the wipe is retried before it is reported.
 */
export async function clearStudyQueue(studyId: string): Promise<void> {
  // Mark clearing before waiting so an in-flight flush skips entries of this study.
  beginClearingStudy(studyId);
  try {
    await waitForActiveFlush();
    const attempts = 3;
    let lastError: unknown = null;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        // Wipe local media, alarms, outbox rows and caches before notifying subscribers.
        await deleteStudyMedia(studyId);
        await cancelStudyLocalNotifications(studyId);
        const db = await queueDatabase();
        await db.runAsync('DELETE FROM outbox WHERE study_id = ?', [studyId]);
        await clearCachedStudy(studyId);
        await clearStudyPromptEvents(studyId);
        notifyOutbox();
        return;
      } catch (error) {
        lastError = error;
        if (attempt < attempts - 1) {
          // 150 ms is arbitrary, just enough for an in-flight read query to let go of the DB lock
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('queue_wipe_failed');
  } finally {
    endClearingStudy(studyId);
  }
}

// Removes only the cached study card row from the participations SQLite DB.
async function deleteCachedParticipation(studyId: string): Promise<void> {
  const db = await SQLite.openDatabaseAsync(DATABASE_NAME);
  await db.runAsync('DELETE FROM participations WHERE study_id = ?', [studyId]);
}

/**
 * After an erasure is complete, nothing of the study is useful on the phone: the queued entries,
 * their media, the activity caches, the device token and the cached card are removed. The token
 * is kept while the erasure is only scheduled, so the participant can still cancel it
 * (security.md, "Erasure started by the participant").
 */
export async function deleteParticipationLocal(studyId: string): Promise<void> {
  await clearStudyQueue(studyId);
  await SecureStore.deleteItemAsync(deviceTokenKey(studyId)).catch(() => undefined);
  await deleteCachedParticipation(studyId);
  await setErasureDue(studyId, null);
}

/** Removes the local copy of studies whose erasure date has already passed. */
export async function purgeExpiredErasures(now = Date.now()): Promise<void> {
  const dues = await readErasureDues();
  const expired = Object.entries(dues)
    .filter(([, dueAt]) => {
      const time = new Date(dueAt).getTime();
      // Ignore malformed dates so a bad entry doesn't trigger an accidental wipe.
      return !Number.isNaN(time) && time <= now;
    })
    .map(([studyId]) => studyId);

  await Promise.all(expired.map((studyId) => deleteParticipationLocal(studyId)));
}

// Wipes every local study and the erasure schedule map (used on account deletion).
export async function deleteAllParticipationsLocal(): Promise<void> {
  const rows = await listParticipations();
  await Promise.all(rows.map((row) => deleteParticipationLocal(row.studyId)));
  await SecureStore.deleteItemAsync(ERASURE_DUES_KEY).catch(() => undefined);
}

const ERASABLE_STATUSES: readonly ParticipantStatus[] = [
  'active',
  'pending_approval',
  'withdrawn',
  'removed',
];

/**
 * Participation states whose data can be scheduled for erasure on the server (AP-021, AP-047).
 * `declined` keeps no data (409 `erasure_not_applicable`) and `erasure_scheduled` is already set.
 *
 * // Examples:
 * // erasableStatuses() -> ['active', 'pending_approval', 'withdrawn', 'removed']
 * // isErasableStatus('pending_approval') -> true
 * // isErasableStatus('declined') -> false
 */
export function erasableStatuses(): readonly ParticipantStatus[] {
  return ERASABLE_STATUSES;
}

// Convenience predicate used by UI gates before offering data erasure.
export function isErasableStatus(status: ParticipantStatus): boolean {
  return ERASABLE_STATUSES.includes(status);
}

export type ErasureAttemptResult = {
  ok: boolean;
  dueAt: string | null;
};

export type ErasureBatchSummary = {
  scheduled: number;
  total: number;
  failed: number;
  latestDueAt: string | null;
};

/**
 * Summarises a batch of per-study erasure attempts so partial failures keep going and report
 * honest counts plus the latest server-provided due date (AP-021).
 *
 * // Examples:
 * // summariseErasures([{ ok: true, dueAt: '2026-10-16T10:00:00Z' }, { ok: true, dueAt: '2026-10-17T10:00:00Z' }])
 * //   -> { scheduled: 2, total: 2, failed: 0, latestDueAt: '2026-10-17T10:00:00Z' }
 * // summariseErasures([{ ok: true, dueAt: '2026-10-16T10:00:00Z' }, { ok: false, dueAt: null }])
 * //   -> { scheduled: 1, total: 2, failed: 1, latestDueAt: '2026-10-16T10:00:00Z' }
 */
export function summariseErasures(
  results: readonly ErasureAttemptResult[],
): ErasureBatchSummary {
  let scheduled = 0;
  let latestDueAt: string | null = null;
  let latestMs = -Infinity; // ensures any valid timestamp beats the sentinel

  for (const item of results) {
    if (item.ok) {
      scheduled += 1;
    }
    if (item.dueAt) {
      const parsed = Date.parse(item.dueAt);
      if (!Number.isNaN(parsed) && parsed > latestMs) {
        latestMs = parsed;
        latestDueAt = item.dueAt;
      }
    }
  }

  return {
    scheduled,
    total: results.length,
    failed: results.length - scheduled,
    latestDueAt,
  };
}

// Formats `now` as YYYY-MM-DD in the study's IANA timezone so day boundaries match the study's clock.
function calendarDateInTimeZone(
  timeZone: string | null | undefined,
  now: Date,
): string {
  try {
    // en-CA is only here because it formats YYYY-MM-DD natively without pulling in a date library
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Europe/Lisbon',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(now);
    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Unknown IANA timezone on this device: fall back to local calendar date.
  }

  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * True when a study is closed or its `endsOn` date is strictly before today in the study's
 * time zone (AP-042).
 *
 * // Examples:
 * // isStudyEnded({ studyStatus: 'closed', endsOn: '2099-01-01', timezone: 'Europe/Lisbon' }) -> true
 * // isStudyEnded({ studyStatus: 'running', endsOn: '2026-10-10', timezone: 'Europe/Lisbon' }, new Date('2026-10-11T01:00:00Z')) -> true
 * // isStudyEnded({ studyStatus: 'running', endsOn: '2026-10-11', timezone: 'Europe/Lisbon' }, new Date('2026-10-11T12:00:00Z')) -> false
 */
export function isStudyEnded(
  study: {
    studyStatus?: string | null;
    endsOn?: string | null;
    timezone?: string | null;
  },
  now = new Date(),
): boolean {
  if (study.studyStatus === 'closed') {
    return true;
  }
  if (!study.endsOn || !/^\d{4}-\d{2}-\d{2}$/.test(study.endsOn)) {
    return false;
  }

  // Lexicographical compare works because both sides are zero-padded YYYY-MM-DD.
  return study.endsOn < calendarDateInTimeZone(study.timezone, now);
}

// Adapts a local Participation row for isStudyEnded.
export function isEndedParticipation(
  participation: Participation,
  now = new Date(),
): boolean {
  return isStudyEnded(
    { endsOn: participation.endsOn, timezone: participation.timezone },
    now,
  );
}

/* Account --------------------------------------------------------------------------------- */

// Creates a new unconfirmed account and returns its one-time recovery code.
export function createRecoveryAccount(): Promise<ApiResult<RecoveryAccountOut>> {
  return settle(api.POST('/api/v1/account/recovery'));
}

// Confirms a pending recovery account and links any device/pool tokens already on this phone.
export function confirmAccount(
  accountToken: string,
  credentials: LinkCredentials,
): Promise<ApiResult<AccountOut>> {
  return settle(
    accountClient(accountToken).POST('/api/v1/account/confirm', {
      body: credentials,
    }),
  );
}

// Fetches the signed-in account profile and all linked participations.
export function getAccount(accountToken: string): Promise<ApiResult<AccountOut>> {
  return settle(accountClient(accountToken).GET('/api/v1/account/me'));
}

// Attaches this phone's existing study tokens and pool credential to an existing account.
export function linkAccount(
  accountToken: string,
  credentials: LinkCredentials,
): Promise<ApiResult<AccountOut>> {
  return settle(
    accountClient(accountToken).POST('/api/v1/account/participations/link', {
      body: credentials,
    }),
  );
}

// Sends a 6-digit email verification code; attaches accountToken when adding email to an account.
export function requestEmailCode(
  email: string,
  accountToken?: string | null,
): Promise<ApiResult<{ detail: string }>> {
  const client = accountToken ? accountClient(accountToken) : api;

  return settle(
    client.POST('/api/v1/account/email/codes', { body: { email } }),
  );
}

// Verifies the email code: returns AccountOut when linking to a token, or SignInOut on fresh sign-in.
export function verifyEmailCode(
  email: string,
  code: string,
  credentials: LinkCredentials,
  accountToken?: string | null,
): Promise<ApiResult<AccountOut | SignInOut>> {
  const client = accountToken ? accountClient(accountToken) : api;

  return settle(
    client.POST('/api/v1/account/email/verify', {
      body: { email, code, ...credentials },
    }),
  );
}

// Signs in with a recovery code and links whatever credentials this phone currently holds.
export function signInWithRecovery(
  code: string,
  credentials: LinkCredentials,
): Promise<ApiResult<SignInOut>> {
  return settle(
    api.POST('/api/v1/account/sign-in/recovery', {
      body: { code, ...credentials },
    }),
  );
}

// Permanently deletes the account, optionally scheduling server-side erasure of study data.
export function deleteAccount(
  accountToken: string,
  eraseStudyData: boolean,
): Promise<ApiResult<void>> {
  return settle(
    accountClient(accountToken).DELETE('/api/v1/account', {
      params: { query: { erase_study_data: eraseStudyData } },
    }),
  );
}

// Detaches either the recovery code or email sign-in method from the account.
export function removeAccountMethod(
  accountToken: string,
  method: 'recovery_code' | 'email',
): Promise<ApiResult<AccountOut>> {
  return settle(
    accountClient(accountToken).DELETE('/api/v1/account/methods/{method}', {
      params: { path: { method } },
    }),
  );
}

/* Volunteer pool -------------------------------------------------------------------------- */

// Registers this device in the volunteer pool and returns its new pool credential.
export function joinPool(body: PoolJoinRequest): Promise<ApiResult<PoolJoinOut>> {
  return settle(api.POST('/api/v1/pool/members', { body }));
}

// Fetches the volunteer's current pool profile.
export function getPoolMember(credential: string): Promise<ApiResult<PoolMember>> {
  return settle(poolClient(credential).GET('/api/v1/pool/me'));
}

// Updates the volunteer's pool profile (locale, demographic bands, availability prefs).
export function updatePoolMember(
  credential: string,
  body: PoolProfileUpdate,
): Promise<ApiResult<PoolMember>> {
  return settle(poolClient(credential).PATCH('/api/v1/pool/me', { body }));
}

// Leaves the volunteer pool and deletes the profile on the server.
export function leavePool(credential: string): Promise<ApiResult<void>> {
  return settle(poolClient(credential).DELETE('/api/v1/pool/me'));
}

// Lists pending study invitations sent to this volunteer via the pool.
export function listPoolInvitations(
  credential: string,
): Promise<ApiResult<PoolInvitation[]>> {
  return settle(poolClient(credential).GET('/api/v1/pool/invitations'));
}

// Fetches details for a single pool invitation.
export function getPoolInvitation(
  credential: string,
  invitationId: string,
): Promise<ApiResult<PoolInvitation>> {
  return settle(
    poolClient(credential).GET('/api/v1/pool/invitations/{invitation_id}', {
      params: { path: { invitation_id: invitationId } },
    }),
  );
}

// Accepts a pool invitation and issues a per-study device token.
export function acceptPoolInvitation(
  credential: string,
  invitationId: string,
  body: components['schemas']['PoolInvitationAcceptRequest'],
): Promise<ApiResult<PoolAccepted>> {
  return settle(
    poolClient(credential).POST(
      '/api/v1/pool/invitations/{invitation_id}/accept',
      { params: { path: { invitation_id: invitationId } }, body },
    ),
  );
}

// Declines a pool invitation so it drops off the pending list.
export function declinePoolInvitation(
  credential: string,
  invitationId: string,
): Promise<ApiResult<PoolInvitation>> {
  return settle(
    poolClient(credential).POST(
      '/api/v1/pool/invitations/{invitation_id}/decline',
      { params: { path: { invitation_id: invitationId } } },
    ),
  );
}
