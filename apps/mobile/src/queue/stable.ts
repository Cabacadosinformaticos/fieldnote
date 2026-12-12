// Canonical JSON serialization for entry SHA-256 hashing, plus retry backoff and upload timeout helpers.
import type { EntryPayload, OutboxEntry } from './types';

const MIN_RETRY_DELAY_MS = 5_000;
const MAX_RETRY_DELAY_MS = 60_000;
const MIN_UPLOAD_TIMEOUT_MS = 30_000;
const MAX_UPLOAD_TIMEOUT_MS = 600_000;
const UPLOAD_BYTES_PER_MS = 100; // 100 kB/s budget before capping at 10 minutes.

type JsonObject = Record<string, unknown>;

// Recursively normalizes JSON values: sorts object keys, omits undefined fields, turns undefined array items into null.
function normalize(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  if (typeof value === 'object') {
    const source = value as JsonObject;
    const result: JsonObject = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) {
        result[key] = normalize(source[key]);
      }
    }
    return result;
  }
  return value;
}

/** JSON with object keys sorted, so the same entry always hashes the same way. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(normalize(value));
}

/**
 * The fields that identify what was recorded. Server-generated media ids are deliberately
 * excluded: a resend may request a new signed URL, but the participant's content is unchanged.
 */
export function contentDocument(payload: EntryPayload, mediaSha256: string[]): JsonObject {
  return {
    activity_id: payload.activityId,
    body: payload.body,
    choice: payload.choice,
    entry_type: payload.entryType,
    latitude: payload.latitude ?? null,
    longitude: payload.longitude ?? null,
    media_sha256: [...mediaSha256].sort(),
    prompt_id: payload.promptId,
    recorded_at: payload.recordedAt,
    route: payload.route ?? undefined,
    weather: payload.weather ?? undefined,
    from_gallery: payload.fromGallery ?? undefined,
    captured_at: payload.capturedAt ?? undefined,
    scale_shown: payload.scaleShown,
    value: payload.value,
  };
}

/** Serializes an entry's content document into the canonical JSON string hashed for dedup. */
export function canonicalContent(payload: EntryPayload, mediaSha256: string[]): string {
  return stableStringify(contentDocument(payload, mediaSha256));
}

/** Exponential-ish retry backoff schedule capped at 1 hour (5s, 15s, 1m, 5m, 15m, 1h). */
export function backoffMs(attempts: number): number {
  const steps = [5_000, 15_000, 60_000, 300_000, 900_000, 3_600_000];
  const index = Math.min(Math.max(attempts - 1, 0), steps.length - 1);
  return steps[index];
}

// Delay until the earliest queued retry, clamped to [5 s, 60 s], or null when idle.
// Examples:
//   nextRetryDelay([], 1_000_000) => null
//   nextRetryDelay([{ state: 'queued', nextAttemptAt: '2026-12-09T10:00:15.000Z' }], Date.parse('2026-12-09T10:00:00.000Z')) => 15000
//   nextRetryDelay([{ state: 'queued', nextAttemptAt: '2026-12-09T10:05:00.000Z' }], Date.parse('2026-12-09T10:00:00.000Z')) => 60000
export function nextRetryDelay(
  entries: readonly Pick<OutboxEntry, 'state' | 'nextAttemptAt'>[],
  now: number,
): number | null {
  let earliest = Number.POSITIVE_INFINITY;

  for (const entry of entries) {
    if (entry.state !== 'queued') {
      continue;
    }
    const target = Date.parse(entry.nextAttemptAt);
    const dueAt = Number.isNaN(target) ? now : target;
    if (dueAt < earliest) {
      earliest = dueAt;
    }
  }

  if (!Number.isFinite(earliest)) {
    return null;
  }

  const remaining = earliest - now;
  return Math.min(MAX_RETRY_DELAY_MS, Math.max(MIN_RETRY_DELAY_MS, remaining));
}

// Timeout for a media upload: max(30 s, size / 100 kB/s), capped at 10 minutes.
// Examples:
//   uploadTimeoutMs(0) => 30000
//   uploadTimeoutMs(5_000_000) => 50000
//   uploadTimeoutMs(100_000_000) => 600000
export function uploadTimeoutMs(sizeBytes: number): number {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return MIN_UPLOAD_TIMEOUT_MS;
  }
  const scaled = Math.ceil(sizeBytes / UPLOAD_BYTES_PER_MS);
  return Math.min(MAX_UPLOAD_TIMEOUT_MS, Math.max(MIN_UPLOAD_TIMEOUT_MS, scaled));
}

// Whether a forced retry needs a second pass because the running flush skipped backoff entries.
// Examples:
//   needsSecondFlushPass(false, true) => true
//   needsSecondFlushPass(true, true) => false
//   needsSecondFlushPass(false, false) => false
export function needsSecondFlushPass(
  runningIncludeBackoff: boolean,
  requestedIncludeBackoff: boolean,
): boolean {
  return !runningIncludeBackoff && requestedIncludeBackoff;
}
