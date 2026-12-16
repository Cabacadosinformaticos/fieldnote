/**
 * Sends queued entries and classifies failures into three lifecycle classes:
 * - transient: network errors, 5xx, 408, 429, prompt_not_open, and device_token_missing.
 *   Retried with exponential backoff; device_token_missing turns into failed after 5 attempts.
 * - local_session: 401, 403, and media_missing. Marked failed immediately with that code so
 *   the UI explains a phone or session problem rather than blaming the study team.
 * - rejected: 422, non-duplicate 409 conflicts (entry_conflict, prompt_already_answered,
 *   free_entry_limit_reached), and missing server resources (activity_not_found, prompt_not_found).
 *   Marked failed immediately with the server error code.
 */
import NetInfo from '@react-native-community/netinfo';
import { File, UploadType } from 'expo-file-system';

import { deviceClientForStudy } from '@/api/client';

import {
  listPendingEntries,
  markEntryFailed,
  markEntryRetry,
  markEntrySending,
  markEntrySent,
  resetInterruptedEntries,
  updateEntryMedia,
} from './outbox';
import {
  classifyFailure,
  classifyUploadStatus,
  isExhaustedNonNetworkAttempt,
  isUsableLocalMedia,
  shouldResetStaleMediaIds,
  type FailureClass,
} from './recovery';
import { sendPendingPromptEvents } from './promptEvents';
import { backoffMs, needsSecondFlushPass, uploadTimeoutMs } from './stable';
import type { MediaAttachment, OutboxEntry } from './types';

type DeviceClient = NonNullable<
  Awaited<ReturnType<typeof deviceClientForStudy>>
>;

type FlushReport = {
  sent: number;
  failed: number;
  offline: boolean;
};

export type { FailureClass };

// Internal error carrying both a diagnostic code for the UI and its retry class.
class SendError extends Error {
  readonly failureClass: FailureClass;

  constructor(code: string, failureClass: FailureClass) {
    super(code);
    this.name = 'SendError';
    this.failureClass = failureClass;
  }
}

// Extracts the machine-readable error.code from an openapi-fetch error payload, if present.
function apiErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('error' in error)) {
    return null;
  }
  const body = (error as { error?: unknown }).error;
  if (typeof body !== 'object' || body === null || !('code' in body)) {
    return null;
  }
  const code = (body as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

export { classifyFailure };

// Wraps an HTTP/API failure into a SendError with its HTTP status, API code, and failure class.
function responseError(status: number | undefined, error: unknown): SendError {
  const code = apiErrorCode(error) ?? (status ? `http_${status}` : 'network');
  const sendError = new SendError(code, classifyFailure(status, code));
  return Object.assign(sendError, { status, code });
}

// Restricts presigned upload methods to valid write verbs, defaulting to PUT.
function uploadMethod(value: string): 'PUT' | 'POST' | 'PATCH' {
  return value === 'POST' || value === 'PATCH' ? value : 'PUT';
}

/**
 * Uploads one attachment via a presigned ticket from `/api/v1/media/upload-url`.
 * Skips the upload if `mediaObjectId` was already persisted on an earlier partial attempt.
 */
async function uploadMedia(
  client: DeviceClient,
  entry: OutboxEntry,
  media: MediaAttachment,
): Promise<MediaAttachment> {
  if (media.mediaObjectId) {
    return media;
  }

  // Check local media before requesting an upload ticket so missing or zero-byte files fail
  // immediately as media_missing instead of triggering HTTP 4xx retries as "À espera de rede".
  let file: File;
  let exists = false;
  try {
    file = new File(media.localPath);
    exists = file.exists;
  } catch {
    throw new SendError('media_missing', classifyFailure(undefined, 'media_missing'));
  }
  if (!isUsableLocalMedia(media.localPath, media.sizeBytes, exists)) {
    throw new SendError('media_missing', classifyFailure(undefined, 'media_missing'));
  }

  let ticket;
  try {
    const result = await client.POST('/api/v1/media/upload-url', {
      body: {
        entry_id: entry.id,
        mime_type: media.mimeType,
        size_bytes: media.sizeBytes,
        sha256: media.sha256,
      },
    });
    ticket = result.data;
    if (!ticket) {
      throw responseError(result.response?.status, result.error);
    }
  } catch (error) {
    if (error instanceof SendError) {
      throw error;
    }
    throw new SendError('network', 'transient');
  }

  const controller = new AbortController();
  const timeoutMs = uploadTimeoutMs(media.sizeBytes);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SendError('upload_timeout', 'transient'));
    }, timeoutMs);
  });

  try {
    const uploaded = await Promise.race([
      file.upload(ticket.upload_url, {
        httpMethod: uploadMethod(ticket.method),
        uploadType: UploadType.BINARY_CONTENT,
        headers: ticket.headers,
        mimeType: media.mimeType,
        signal: controller.signal,
      }),
      timeoutPromise,
    ]);
    if (uploaded.status < 200 || uploaded.status >= 300) {
      throw new SendError(
        `upload_http_${uploaded.status}`,
        classifyUploadStatus(uploaded.status),
      );
    }
  } catch (error) {
    if (error instanceof SendError) {
      throw error;
    }
    // Re-check disk presence when native upload throws so an interrupted/missing file becomes
    // media_missing rather than spinning forever in 'queued'.
    try {
      if (!new File(media.localPath).exists) {
        throw new SendError('media_missing', classifyFailure(undefined, 'media_missing'));
      }
    } catch (inner) {
      if (inner instanceof SendError) {
        throw inner;
      }
      throw new SendError('media_missing', classifyFailure(undefined, 'media_missing'));
    }
    throw new SendError('upload_failed', 'transient');
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }

  return { ...media, mediaObjectId: ticket.media_object_id };
}

async function postEntryPayload(
  client: DeviceClient,
  entry: OutboxEntry,
  media: MediaAttachment[],
): Promise<string> {
  let result;
  try {
    result = await client.POST('/api/v1/entries', {
      body: {
        activity_id: entry.payload.activityId,
        body: entry.payload.body,
        choice: entry.payload.choice,
        content_sha256: entry.contentSha256,
        entry_type: entry.payload.entryType,
        from_gallery: entry.payload.fromGallery ?? false,
        id: entry.id,
        latitude: entry.payload.latitude ?? null,
        longitude: entry.payload.longitude ?? null,
        media_object_ids: media
          .map((item) => item.mediaObjectId)
          .filter((id): id is string => Boolean(id)),
        prompt_id: entry.payload.promptId,
        recorded_at: entry.payload.recordedAt,
        route: entry.payload.route ?? null,
        weather: entry.payload.weather ?? null,
        captured_at: entry.payload.capturedAt ?? null,
        scale_shown: entry.payload.scaleShown as Record<string, unknown> | null,
        value: entry.payload.value,
      },
    });
  } catch {
    throw new SendError('network', 'transient');
  }

  const status = result.response?.status;
  if (status === 200 || status === 201) {
    const data = result.data as
      | { received_at?: string }
      | null
      | undefined;
    return data?.received_at ?? new Date().toISOString();
  }

  throw responseError(status, result.error);
}

/**
 * Uploads any pending media attachments (persisting each `mediaObjectId` immediately) and then
 * POSTs the entry payload to `/api/v1/entries`. Aborts cleanly if erasure begins mid-flight.
 */
async function sendEntry(
  client: DeviceClient,
  entry: OutboxEntry,
): Promise<string> {
  const media = [...entry.media];
  const uploadPendingMedia = async () => {
    for (let index = 0; index < media.length; index += 1) {
      if (isStudyClearing(entry.studyId)) {
        throw new SendError('study_clearing', 'transient');
      }
      const uploaded = await uploadMedia(client, entry, media[index]);
      if (uploaded.mediaObjectId !== media[index].mediaObjectId) {
        media[index] = uploaded;
        await updateEntryMedia(entry.id, media);
      }
    }
  };

  await uploadPendingMedia();

  if (isStudyClearing(entry.studyId)) {
    throw new SendError('study_clearing', 'transient');
  }

  try {
    return await postEntryPayload(client, entry, media);
  } catch (error) {
    const meta = error as SendError & { status?: number; code?: string };
    const hasUploadedMedia = media.some((item) => Boolean(item.mediaObjectId));
    // If an interrupted run cached a mediaObjectId that expired or never finalized on the server,
    // clear cached IDs once and re-upload from local files before giving up.
    if (
      shouldResetStaleMediaIds(
        meta.status,
        meta.code ?? null,
        hasUploadedMedia,
        false,
      )
    ) {
      for (let index = 0; index < media.length; index += 1) {
        media[index] = { ...media[index], mediaObjectId: undefined };
      }
      await updateEntryMedia(entry.id, media);
      await uploadPendingMedia();
      if (isStudyClearing(entry.studyId)) {
        throw new SendError('study_clearing', 'transient');
      }
      return await postEntryPayload(client, entry, media);
    }
    throw error;
  }
}

// Deletes large local audio/video recordings once acknowledged; images (photos and drawings)
// stay on device until study erasure so My Entries thumbnails and drawing overlays stay visible.
async function deleteLocalMedia(entry: OutboxEntry): Promise<void> {
  for (const media of entry.media) {
    if (media.mimeType.startsWith('image/')) {
      continue;
    }
    try {
      const file = new File(media.localPath);
      if (file.exists) {
        file.delete();
      }
    } catch {
      // A file that was already removed does not block the entry from being marked as sent.
    }
  }
}

/**
 * Runs one pass over queued outbox entries: recovers crashed 'sending' rows, checks network
 * reachability, sends entries FIFO, and applies transient backoff or permanent failure marks.
 */
async function runFlush(includeBackoff: boolean): Promise<FlushReport> {
  await resetInterruptedEntries();

  const network = await NetInfo.fetch().catch(() => null);
  if (
    network &&
    (!network.isConnected || network.isInternetReachable === false)
  ) {
    return { sent: 0, failed: 0, offline: true };
  }

  const pending = await listPendingEntries(includeBackoff);
  let sent = 0;
  let failed = 0;

  for (const entry of pending) {
    // se o estudo estiver a ser apagado a meio do envio, abortar logo
    if (isStudyClearing(entry.studyId)) {
      continue;
    }
    // Count every attempt up front so repeated SecureStore misses also hit their attempt cap.
    const attemptCount = entry.attempts + 1;
    await markEntrySending(entry.id);

    try {
      const client = await deviceClientForStudy(entry.studyId).catch(() => null);
      if (!client) {
        throw new SendError(
          'device_token_missing',
          classifyFailure(undefined, 'device_token_missing'),
        );
      }

      const receivedAt = await sendEntry(client, entry);
      if (isStudyClearing(entry.studyId)) {
        continue;
      }
      await markEntrySent(entry.id, receivedAt);
      await deleteLocalMedia(entry);
      sent += 1;
    } catch (error) {
      if (isStudyClearing(entry.studyId)) {
        continue;
      }
      const failure =
        error instanceof SendError
          ? error
          : new SendError('unexpected', 'transient');
      const attemptsExhausted = isExhaustedNonNetworkAttempt(
        failure.message,
        attemptCount,
      );

      if (failure.failureClass !== 'transient' || attemptsExhausted) {
        await markEntryFailed(entry.id, failure.message);
        failed += 1;
      } else {
        const wait = backoffMs(attemptCount);
        await markEntryRetry(
          entry.id,
          failure.message,
          new Date(Date.now() + wait).toISOString(),
        );
      }
    }
  }

  // Prompt reports share the flush triggers of the outbox but never delay its entries: a
  // failure here is simply retried on the next flush.
  await sendPendingPromptEvents().catch(() => undefined);

  return { sent, failed, offline: false };
}

let activeFlush: Promise<FlushReport> | null = null;
let activeIncludeBackoff = false;
let pendingBackoffPass = false;
let pendingNormalPass = false;
let onScheduleRetry: (() => void) | null = null;
const clearingStudies = new Map<string, number>();

/** True while an erasure/leave operation is actively wiping this study's local queue. */
export function isStudyClearing(studyId: string): boolean {
  return (clearingStudies.get(studyId) ?? 0) > 0;
}

/** Marks a study as clearing so in-flight flushes skip it while erasure wipes its queue. */
export function beginClearingStudy(studyId: string): void {
  clearingStudies.set(studyId, (clearingStudies.get(studyId) ?? 0) + 1);
}

/** Decrements the clearing guard ref-count once wiping finishes. */
export function endClearingStudy(studyId: string): void {
  const next = (clearingStudies.get(studyId) ?? 0) - 1;
  if (next > 0) {
    clearingStudies.set(studyId, next);
  } else {
    clearingStudies.delete(studyId);
  }
}

/** Waits for any in-flight flush loop to settle before deleting study rows/files. */
export async function waitForActiveFlush(): Promise<void> {
  while (activeFlush) {
    await activeFlush.catch(() => undefined);
  }
}

/** Registers the queue timer callback so index.ts can re-arm after every flush without a cycle. */
export function registerRetryScheduler(callback: () => void): void {
  onScheduleRetry = callback;
}

/** Asks the queue timer to recalculate its next wake-up (used right after saving an entry). */
export function scheduleOutboxRetry(): void {
  onScheduleRetry?.();
}

// Runs the flush and repeats if a follow-up request arrived while already flushing.
async function runFlushLoop(initialIncludeBackoff: boolean): Promise<FlushReport> {
  let report = await runFlush(initialIncludeBackoff);
  while (pendingBackoffPass || pendingNormalPass) {
    const includeBackoff = pendingBackoffPass;
    pendingBackoffPass = false;
    pendingNormalPass = false;
    const second = await runFlush(includeBackoff);
    report = {
      sent: report.sent + second.sent,
      failed: report.failed + second.failed,
      offline: second.offline,
    };
  }
  return report;
}

/**
 * Coalesces concurrent flush calls onto a single active promise, queueing a follow-up pass
 * if a new save or manual retry arrives while a flush is already running.
 */
export function flushOutbox(includeBackoff = false): Promise<FlushReport> {
  if (!activeFlush) {
    activeIncludeBackoff = includeBackoff;
    pendingBackoffPass = false;
    pendingNormalPass = false;
    activeFlush = runFlushLoop(includeBackoff).finally(() => {
      activeFlush = null;
      activeIncludeBackoff = false;
      pendingBackoffPass = false;
      pendingNormalPass = false;
      onScheduleRetry?.();
    });
  } else if (needsSecondFlushPass(activeIncludeBackoff, includeBackoff)) {
    // Flip activeIncludeBackoff too so repeated retry taps do not queue extra passes.
    pendingBackoffPass = true;
    activeIncludeBackoff = true;
  } else if (!includeBackoff) {
    // Ensure a newly saved entry does not wait for the next poll if saved mid-flush.
    pendingNormalPass = true;
  }
  return activeFlush;
}

/** Runs now, ignoring the retry backoff. Used when the network comes back. */
export function retryOutbox(): Promise<FlushReport> {
  return flushOutbox(true);
}
