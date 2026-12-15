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
