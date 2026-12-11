import { td, type DailyTranslationKey } from '@/i18n/td';
import { faceLevel, scaleMaximum } from '@/queue/scale';
import type { OutboxEntry } from '@/queue/types';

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

export function clockOf(iso: string): string {
  const date = localDate(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function shortDateOf(iso: string): string {
  const date = localDate(iso);
  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}`;
}

export function longDateToday(): string {
  const now = new Date();
  return `${WEEKDAYS[now.getDay()]}, ${now.getDate()} de ${MONTHS_LONG[now.getMonth()]}`;
}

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

export function formatFullRecorded(iso: string): string {
  const date = localDate(iso);
  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}, ${clockOf(iso)}`;
}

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

export function entryAnswer(entry: Pick<OutboxEntry, 'entryType' | 'payload'>): string | null {
  if (entry.entryType === 'choice') {
    return entry.payload.choice;
  }
  return entry.entryType === 'drawing' ? entry.payload.body : null;
}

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

export function scaleAnswerOf(entry: OutboxEntry): {
  value: string;
  label: string | null;
  faceLevel: ReturnType<typeof faceLevel> | null;
  origin: string;
} {
  const scale = entry.payload.scaleShown;
  const value = entry.payload.value;
  const max = scaleMaximum(scale);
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
    origin: entry.promptId
      ? td('entry.requestedAt', { time: clockOf(entry.recordedAt) })
      : td('entry.freeRecord'),
  };
}

export function groupIdOf(iso: string): string {
  const date = localDate(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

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

const REJECTED_ERROR_CODES = new Set([
  'entry_conflict',
  'validation_error',
  'unprocessable_content',
  'http_422',
  'http_409',
  'entry_type_not_allowed',
  'activity_not_found',
  'prompt_not_found',
  'prompt_closed',
  'study_closed',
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
  if (code === 'media_missing') {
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
