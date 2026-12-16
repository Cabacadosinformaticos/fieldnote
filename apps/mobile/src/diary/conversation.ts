// Pure conversation-mode mark formatting, editing, ordering, and media_id backfill helpers.
// Kept free of React Native and Expo imports so node:test can import and test it directly.

import type { DiaryMark } from './types.ts';

export const MAX_DIARY_MARKS = 1000;
export const MAX_MARK_TEXT_LENGTH = 2000;

const MONTHS_SHORT = [
  'jan.',
  'fev.',
  'mar.',
  'abr.',
  'mai.',
  'jun.',
  'jul.',
  'ago.',
  'set.',
  'out.',
  'nov.',
  'dez.',
];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Formats an audio offset in milliseconds as `mm:ss` below one hour,
 * or `h:mm:ss` when the recording reaches 60 minutes or longer.
 */
export function formatMarkOffset(offsetMs: number): string {
  const safeMs = Number.isFinite(offsetMs) && offsetMs > 0 ? Math.floor(offsetMs) : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

/** Formats the default Portuguese title for a newly finished conversation note. */
export function defaultConversationTitle(date: Date = new Date()): string {
  return `Conversa de ${date.getDate()} ${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}`;
}

/** Returns a new marks array sorted chronologically by `offset_ms` (stable for ties). */
export function sortMarks(marks: readonly DiaryMark[]): DiaryMark[] {
  return marks
    .map((mark, index) => ({ mark: { ...mark }, index }))
    .sort((a, b) => a.mark.offset_ms - b.mark.offset_ms || a.index - b.index)
    .map((entry) => entry.mark);
}

/** Builds a validated mark or returns null when the text is blank. */
export function createMark(
  offsetMs: number,
  text: string,
  mediaId: string | null = null,
): DiaryMark | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  const safeOffset = Number.isFinite(offsetMs) && offsetMs > 0 ? Math.round(offsetMs) : 0;
  return {
    media_id: mediaId,
    offset_ms: safeOffset,
    text: trimmed.slice(0, MAX_MARK_TEXT_LENGTH),
  };
}

/** Adds a mark at `offsetMs` and keeps the list ordered by timestamp. */
export function addMark(
  marks: readonly DiaryMark[],
  offsetMs: number,
  text: string,
  mediaId: string | null = null,
): DiaryMark[] {
  if (marks.length >= MAX_DIARY_MARKS) {
    return sortMarks(marks);
  }
  const created = createMark(offsetMs, text, mediaId);
  if (!created) {
    return sortMarks(marks);
  }
  return sortMarks([...marks, created]);
}

/** Updates the text of the mark at `index`; ignores empty text or out-of-range indexes. */
export function updateMarkText(
  marks: readonly DiaryMark[],
  index: number,
  nextText: string,
): DiaryMark[] {
  if (index < 0 || index >= marks.length) {
    return [...marks];
  }
  const trimmed = nextText.trim();
  if (!trimmed) {
    return [...marks];
  }
  const clipped = trimmed.slice(0, MAX_MARK_TEXT_LENGTH);
  return marks.map((mark, itemIndex) =>
    itemIndex === index ? { ...mark, text: clipped } : { ...mark },
  );
}

/** Removes the mark at `index`, returning a new array. */
export function removeMark(marks: readonly DiaryMark[], index: number): DiaryMark[] {
  if (index < 0 || index >= marks.length) {
    return [...marks];
  }
  return marks.filter((_, itemIndex) => itemIndex !== index).map((mark) => ({ ...mark }));
}

/** Fills `media_id` on every mark that does not yet reference an uploaded audio object. */
export function assignMarksMediaId(
  marks: readonly DiaryMark[],
  mediaId: string,
): DiaryMark[] {
  return marks.map((mark) =>
    mark.media_id ? { ...mark } : { ...mark, media_id: mediaId },
  );
}

/** Returns the index of the last mark whose `offset_ms` is at or before `positionMs`, or -1. */
export function activeMarkIndex(
  marks: readonly DiaryMark[],
  positionMs: number,
): number {
  if (!Number.isFinite(positionMs) || positionMs < 0 || marks.length === 0) {
    return -1;
  }
  let bestIndex = -1;
  let bestOffset = -1;
  for (let index = 0; index < marks.length; index += 1) {
    const offset = marks[index].offset_ms;
    if (offset <= positionMs && offset >= bestOffset) {
      bestOffset = offset;
      bestIndex = index;
    }
  }
  return bestIndex;
}

const AUDIO_EXTENSIONS = new Set(['.m4a', '.mp4', '.mp3', '.aac', '.amr', '.ogg', '.wav', '.webm', '.3gp']);

/** True when an audio URI points to an HTTP(S) remote resource rather than a local file. */
export function isRemoteAudioUri(uri: string | null | undefined): boolean {
  return typeof uri === 'string' && /^https?:\/\//i.test(uri.trim());
}

/**
 * Derives a deterministic cache filename from the URL pathname (ignoring presigned query tokens)
 * so reopening a synced conversation hits the same local cached audio file.
 */
export function audioCacheFileName(uri: string): string {
  const path = uri.split('?')[0] ?? uri;
  const lastDot = path.lastIndexOf('.');
  const rawExt = lastDot >= 0 ? path.slice(lastDot).toLowerCase() : '';
  const ext = AUDIO_EXTENSIONS.has(rawExt) ? rawExt : '.m4a';

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let index = 0; index < path.length; index += 1) {
    const code = path.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `audio-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}${ext}`;
}

/** Picks the best positive duration in milliseconds from player status, player instance, or cached state. */
export function resolveAudioDurationMs(
  statusDurationSec: number | null | undefined,
  playerDurationSec: number | null | undefined,
  cachedDurationMs: number,
): number {
  const fromStatus =
    typeof statusDurationSec === 'number' && Number.isFinite(statusDurationSec) && statusDurationSec > 0
      ? Math.round(statusDurationSec * 1000)
      : 0;
  if (fromStatus > 0) {
    return fromStatus;
  }
  const fromPlayer =
    typeof playerDurationSec === 'number' && Number.isFinite(playerDurationSec) && playerDurationSec > 0
      ? Math.round(playerDurationSec * 1000)
      : 0;
  if (fromPlayer > 0) {
    return fromPlayer;
  }
  return cachedDurationMs > 0 ? cachedDurationMs : 0;
}

/** Computes clamped progress percentage in [0, 100] once a positive duration is known. */
export function computePlaybackProgress(currentMs: number, durationMs: number): number {
  if (!Number.isFinite(currentMs) || !Number.isFinite(durationMs) || durationMs <= 0 || currentMs <= 0) {
    return 0;
  }
  return Math.min(100, Math.round((currentMs / durationMs) * 1000) / 10);
}

// --- Conversation recording clock and mark timing ---------------------------
// The recording clock is a monotonic base (performance.now in the screen) minus
// accumulated paused time, so it excludes pauses exactly like the recorder does
// and never lags behind the 200 ms status poll. Marks use the moment the
// researcher typed the first character, not the moment they pressed send.

export type RecordingClock = {
  /** Monotonic timestamp (ms) when recording started. */
  startedAtMs: number;
  /** Sum of every paused interval that has already ended, in ms. */
  pausedTotalMs: number;
  /** Monotonic timestamp when the current pause began, or null while running. */
  pausedAtMs: number | null;
};

/** Starts a recording clock at `nowMs`. */
export function startRecordingClock(nowMs: number): RecordingClock {
  return {
    startedAtMs: Number.isFinite(nowMs) ? nowMs : 0,
    pausedTotalMs: 0,
    pausedAtMs: null,
  };
}

/** Freezes the clock at `nowMs` when the recorder pauses. */
export function pauseRecordingClock(
  clock: RecordingClock,
  nowMs: number,
): RecordingClock {
  if (clock.pausedAtMs !== null) {
    return { ...clock };
  }
  const pausedAt = Number.isFinite(nowMs)
    ? Math.max(nowMs, clock.startedAtMs)
    : clock.startedAtMs;
  return { ...clock, pausedAtMs: pausedAt };
}

/** Resumes the clock at `nowMs`, folding the completed pause into `pausedTotalMs`. */
export function resumeRecordingClock(
  clock: RecordingClock,
  nowMs: number,
): RecordingClock {
  if (clock.pausedAtMs === null) {
    return { ...clock };
  }
  const resumedAt = Number.isFinite(nowMs)
    ? Math.max(nowMs, clock.pausedAtMs)
    : clock.pausedAtMs;
  return {
    ...clock,
    pausedTotalMs: clock.pausedTotalMs + (resumedAt - clock.pausedAtMs),
    pausedAtMs: null,
  };
}

/** Elapsed recording milliseconds since start, excluding every paused interval. */
export function recordingClockElapsedMs(
  clock: RecordingClock,
  nowMs: number,
): number {
  // When paused, time stands still at `pausedAtMs` regardless of `nowMs`.
  const reference =
    clock.pausedAtMs ??
    (Number.isFinite(nowMs) ? Math.max(nowMs, clock.startedAtMs) : clock.startedAtMs);
  const elapsed = reference - clock.startedAtMs - clock.pausedTotalMs;
  return elapsed > 0 ? Math.round(elapsed) : 0;
}

/**
 * Timing rule for marks (Tiago's request): stamp the recording offset when the
 * researcher types the first non-blank character and keep it while they write,
 * even if they press send seconds later. Clearing the draft resets the stamp so
 * the next mark starts from the new first keystroke.
 */
export function nextDraftStartMs(
  previousDraft: string,
  nextDraft: string,
  previousStartMs: number | null,
  nowMs: number,
): number | null {
  const hadText = previousDraft.trim().length > 0;
  const hasText = nextDraft.trim().length > 0;
  if (!hasText) {
    return null;
  }
  if (!hadText) {
    return Number.isFinite(nowMs) && nowMs > 0 ? Math.round(nowMs) : 0;
  }
  if (previousStartMs !== null && Number.isFinite(previousStartMs)) {
    return previousStartMs;
  }
  return Number.isFinite(nowMs) && nowMs > 0 ? Math.round(nowMs) : 0;
}

/** Offset to stamp a mark with: the recorded typing start, falling back to the current offset. */
export function resolveMarkOffsetMs(
  draftStartMs: number | null,
  currentOffsetMs: number,
): number {
  const chosen =
    draftStartMs !== null && Number.isFinite(draftStartMs)
      ? draftStartMs
      : currentOffsetMs;
  return Number.isFinite(chosen) && chosen > 0 ? Math.round(chosen) : 0;
}

/** Moves the mark at `index` to `offsetMs` (clamped at 0) and keeps the list ordered. */
export function updateMarkOffset(
  marks: readonly DiaryMark[],
  index: number,
  offsetMs: number,
): DiaryMark[] {
  if (index < 0 || index >= marks.length) {
    return [...marks];
  }
  const safeOffset = Number.isFinite(offsetMs) && offsetMs > 0 ? Math.round(offsetMs) : 0;
  return sortMarks(
    marks.map((mark, itemIndex) =>
      itemIndex === index ? { ...mark, offset_ms: safeOffset } : { ...mark },
    ),
  );
}
