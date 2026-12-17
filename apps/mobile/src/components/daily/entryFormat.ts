// Date, answer, scale, and outbox error formatting helpers for Entries and Entry Detail screens.

import { td, type DailyTranslationKey } from '@/i18n/td';
import { faceLevel, scaleMaximum } from '@/queue/scale';
import type { OutboxEntry } from '@/queue/types';

// Hardcoded PT arrays instead of Intl.DateTimeFormat because Hermes on older Androids was flaky with pt-PT.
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

const MONTHS_LONG = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const WEEKDAYS = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
];

const FACE_LABEL_KEYS: DailyTranslationKey[] = [
  'scale.face.veryBad',
  'scale.face.bad',
  'scale.face.neutral',
  'scale.face.good',
  'scale.face.veryGood',
];

// Local calendar helpers for grouping entries into Hoje / Ontem / older days.
function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function localDate(iso: string): Date {
  return new Date(iso);
}

function sameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

/** Local HH:MM clock string for an ISO timestamp. */
export function clockOf(iso: string): string {
  const date = localDate(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Short Portuguese day-month string (e.g. "9 out."). */
export function shortDateOf(iso: string): string {
  const date = localDate(iso);
  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}`;
}

/** Full Portuguese weekday and date header for the Today screen. */
export function longDateToday(): string {
  const now = new Date();
  return `${WEEKDAYS[now.getDay()]}, ${now.getDate()} de ${MONTHS_LONG[now.getMonth()]}`;
}

/** Human-readable recorded timestamp ("Hoje às HH:MM", "Ontem às HH:MM", or short date). */
export function formatRecorded(iso: string): string {
  const date = localDate(iso);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);

  if (sameDay(date, now)) {
    return td('entries.recordedAt', { time: clockOf(iso) });
  }
  if (sameDay(date, yesterday)) {
    return td('entries.recordedOnYesterday', { time: clockOf(iso) });
  }
  return td('entries.recordedOn', {
    date: shortDateOf(iso),
    time: clockOf(iso),
  });
}

/** Full date with year and clock time for the Entry Detail screen. */
export function formatFullRecorded(iso: string): string {
  const date = localDate(iso);
  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}, ${clockOf(iso)}`;
}

/** Formats the server-received timestamp shown once an entry has synced. */
export function formatReceived(iso: string): string {
  const date = localDate(iso);
  const now = new Date();
  if (sameDay(date, now)) {
    return td('entry.receivedToday', { time: clockOf(iso) });
  }
  return td('entry.receivedOn', {
    date: shortDateOf(iso),
    time: clockOf(iso),
  });
}

/** Extracts the short inline preview answer for choice, text, photo, and drawing entries. */
export function entryAnswer(entry: Pick<OutboxEntry, 'entryType' | 'payload'>): string | null {
  if (entry.entryType === 'choice') {
    return entry.payload.choice;
  }
  if (
    entry.entryType === 'text' ||
    entry.entryType === 'photo' ||
    entry.entryType === 'drawing'
  ) {
    const body = entry.payload.body;
    if (!body) {
      return null;
    }
    const firstLine = body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return firstLine ?? null;
  }
  return null;
}

/** Label shared by every entry row: prompted entries show the request time, free entries say so. */
export function entryOrigin(
  entry: Pick<OutboxEntry, 'promptId' | 'recordedAt'>,
): string {
  return entry.promptId
    ? td('entry.requestedAt', { time: clockOf(entry.recordedAt) })
    : td('entry.freeRecord');
}

/** Filters outbox entries to the active study unless includeAll is requested. */
export function entriesForStudy<T extends Pick<OutboxEntry, 'studyId'>>(
  entries: readonly T[],
  studyId: string | null,
  includeAll = false,
): T[] {
  // Examples: entriesForStudy(rows, 'study-a') keeps that study; includeAll returns every row.
  return includeAll || studyId === null
    ? [...entries]
    : entries.filter((entry) => entry.studyId === studyId);
}

/** Resolves numeric value, custom or fallback face label, face level, and prompt origin for a scale entry. */
export function scaleAnswerOf(entry: OutboxEntry): {
  value: string;
  label: string | null;
  faceLevel: ReturnType<typeof faceLevel> | null;
  origin: string;
} {
  const scale = entry.payload.scaleShown;
  const value = entry.payload.value;
  const max = scaleMaximum(scale);
  // 11-point numeric scales run 0..10 (zero-indexed); all other scales run 1..N.
  const position =
    value === null
      ? -1
      : value - (scale?.scale_type === 'numbers' && scale.points === 11 ? 0 : 1);
  const labels = scale?.labels ?? [];
  let label = position >= 0 ? labels[position] || null : null;

  if (!label && scale?.scale_type === 'faces' && position >= 0) {
    if (position === 0) {
      label = scale.start_label || td('scale.face.veryBad');
    } else if (position === (scale.points ?? 0) - 1) {
      label = scale.end_label || td('scale.face.veryGood');
    } else if (
      (scale.points ?? 0) % 2 === 1 &&
      position === ((scale.points ?? 0) - 1) / 2
    ) {
      label = scale.middle_label || td('scale.face.neutral');
    } else {
      const level = faceLevel(position, scale.points ?? 5);
      label = td(FACE_LABEL_KEYS[level]);
    }
  }

  return {
    value:
      value === null
        ? '–'
        : td('entry.scaleValue', { value, max }),
    label,
    faceLevel:
      scale?.scale_type === 'faces' && position >= 0
        ? faceLevel(position, scale.points ?? 5)
        : null,
    origin: entryOrigin(entry),
  };
}

/** Local YYYY-MM-DD bucket key for grouping entries by day. */
export function groupIdOf(iso: string): string {
  const date = localDate(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Localized section title ("Hoje", "Ontem", or short date) for an entry day bucket. */
export function groupLabelOf(iso: string): string {
  const date = localDate(iso);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);

  if (sameDay(date, now)) {
    return td('entries.group.today');
  }
  if (sameDay(date, yesterday)) {
    return td('entries.group.yesterday');
  }
  return shortDateOf(iso);
}

// Auth/participation errors that point to session expiry or study removal rather than a transient glitch.
const SESSION_ERROR_CODES = new Set([
  'http_401',
  'http_403',
  'unauthorized',
  'forbidden',
  'invalid_token',
  'device_token_invalid',
  'participation_removed',
  'participation_inactive',
  'erasure_scheduled',
  'entry_declined',
]);

// Permanent 4xx payload/state rejections where retrying the same entry won't succeed.
const REJECTED_ERROR_CODES = new Set([
  'entry_conflict',
  'validation_error',
  'unprocessable_content',
  'http_400',
  'http_404',
  'http_410',
  'http_413',
  'http_415',
  'http_422',
  'http_409',
  'entry_type_not_allowed',
  'activity_not_found',
  'prompt_not_found',
  'study_not_found',
  'prompt_closed',
  'study_closed',
  'upload_http_400',
  'upload_http_403',
  'upload_http_404',
  'upload_http_410',
  'upload_http_413',
  'upload_http_415',
  'upload_http_422',
]);

// Maps a stored outbox last_error code to the pt-PT i18n key for that failure class.
// Examples:
//   failureReason('media_missing') => 'entry.failed.mediaMissing'
//   failureReason('http_401') => 'entry.failed.session'
//   failureReason('free_entry_limit_reached') => 'entry.failed.limitReached'
//   failureReason('entry_conflict') => 'entry.failed.rejected'
export function failureReason(code: string | null): DailyTranslationKey {
  if (!code) {
    return 'entry.failed.generic';
  }
  if (code === 'device_token_missing') {
    return 'entry.failed.tokenMissing';
  }
  if (
    code === 'media_missing' ||
    code === 'media_not_found' ||
    code === 'media_not_uploaded'
  ) {
    return 'entry.failed.mediaMissing';
  }
  if (SESSION_ERROR_CODES.has(code)) {
    return 'entry.failed.session';
  }
  if (code === 'prompt_already_answered') {
    return 'entry.failed.alreadyAnswered';
  }
  if (code === 'free_entry_limit_reached') {
    return 'entry.failed.limitReached';
  }
  if (REJECTED_ERROR_CODES.has(code)) {
    return 'entry.failed.rejected';
  }
  return 'entry.failed.generic';
}
