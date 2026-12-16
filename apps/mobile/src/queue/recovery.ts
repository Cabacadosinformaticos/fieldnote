// Pure failure classification and recovery helpers for the participant outbox.
// Kept free of React Native and Expo imports so node:test runs them directly.

export type FailureClass = 'transient' | 'rejected' | 'local_session';

/** Maximum retries for non-network failures (missing token, unexpected runtime error, presigned 403). */
export const MAX_NON_NETWORK_ATTEMPTS = 5;

const REJECTED_NOT_FOUND_CODES = new Set([
  'activity_not_found',
  'prompt_not_found',
]);

const RETRYABLE_STALE_MEDIA_CODES = new Set([
  'media_not_found',
  'media_not_uploaded',
]);

const NON_NETWORK_CAPPED_CODES = new Set([
  'device_token_missing',
  'unexpected',
  'upload_http_403',
]);

/**
 * Maps an API status/code to how the outbox should react:
 * - 'transient': retry with backoff (genuine network/5xx/rate-limit/prompt window).
 * - 'local_session': pause until participant refreshes credentials or repairs local state.
 * - 'rejected': fail immediately so permanently broken entries leave "À espera de rede".
 */
export function classifyFailure(
  status: number | undefined,
  code: string | null,
): FailureClass {
  if (code === 'prompt_not_open' || code === 'device_token_missing') {
    return 'transient';
  }
  if (code === 'media_missing' || status === 401 || status === 403) {
    return 'local_session';
  }
  if (status === 422 || status === 409) {
    return 'rejected';
  }
  if (status === 404 && code !== null && REJECTED_NOT_FOUND_CODES.has(code)) {
    return 'rejected';
  }
  if (
    status === undefined ||
    status >= 500 ||
    status === 408 ||
    status === 429
  ) {
    return 'transient';
  }
  // Any remaining 4xx (400, 404 media/study not found, 410, 413, 415, etc.)
  // will never recover by waiting for network, so fail instead of looping forever.
  if (status >= 400 && status < 500) {
    return 'rejected';
  }
  return 'transient';
}

/** Classifies a non-2xx HTTP response from the presigned upload PUT endpoint. */
export function classifyUploadStatus(status: number): FailureClass {
  if (status === 408 || status === 429 || status >= 500) {
    return 'transient';
  }
  if (status === 401) {
    return 'local_session';
  }
  if (status === 403) {
    // A presigned URL can fail with 403 if the clock drifted or the URL expired
    // while waiting to upload; allow a few fresh-URL attempts before failing.
    return 'transient';
  }
  if (status >= 400 && status < 500) {
    return 'rejected';
  }
  return 'transient';
}

/** Validates that a local media attachment points to a non-empty file before requesting upload URLs. */
export function isUsableLocalMedia(
  localPath: string | null | undefined,
  sizeBytes: number | null | undefined,
  exists: boolean,
): boolean {
  return (
    typeof localPath === 'string' &&
    localPath.trim().length > 0 &&
    typeof sizeBytes === 'number' &&
    Number.isFinite(sizeBytes) &&
    sizeBytes > 0 &&
    exists
  );
}

/** True when a non-network transient error has hit the cap and should transition to failed. */
export function isExhaustedNonNetworkAttempt(
  code: string,
  attemptCount: number,
): boolean {
  return (
    NON_NETWORK_CAPPED_CODES.has(code) && attemptCount >= MAX_NON_NETWORK_ATTEMPTS
  );
}

/**
 * True when an entry submission rejected cached mediaObjectId(s) that can be
 * cleared once and re-uploaded from local files before giving up.
 */
export function shouldResetStaleMediaIds(
  status: number | undefined,
  code: string | null,
  hasUploadedMedia: boolean,
  alreadyResetInPass: boolean,
): boolean {
  if (alreadyResetInPass || !hasUploadedMedia) {
    return false;
  }
  if (status === undefined || status < 400 || status >= 500) {
    return false;
  }
  return code !== null && RETRYABLE_STALE_MEDIA_CODES.has(code);
}
