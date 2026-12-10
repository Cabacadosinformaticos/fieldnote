import { td, type DailyTranslationKey } from '@/i18n/td';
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
  return entry.entryType === 'choice' ? entry.payload.choice : null;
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
