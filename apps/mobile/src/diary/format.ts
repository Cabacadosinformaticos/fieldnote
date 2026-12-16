// Pure European Portuguese formatting helpers for diary dates, file sizes, coordinates, and previews.
// Kept free of React Native and Expo imports so node:test can import and test it directly.

import type { DiarySyncStatus } from './types.ts';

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

function sameLocalDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

function formatDayAndTime(iso: string, now: Date, capitalizeRelative: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);

  if (sameLocalDay(date, now)) {
    return `${capitalizeRelative ? 'Hoje' : 'hoje'}, ${time}`;
  }
  if (sameLocalDay(date, yesterday)) {
    return `${capitalizeRelative ? 'Ontem' : 'ontem'}, ${time}`;
  }

  const dayMonth = `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}`;
  if (date.getFullYear() !== now.getFullYear()) {
    return `${dayMonth} ${date.getFullYear()}, ${time}`;
  }
  return `${dayMonth}, ${time}`;
}

/** Formats a diary note timestamp as "Hoje, 10:25", "Ontem, 18:05", or "12 dez., 10:20". */
export function formatDiaryNoteDate(iso: string, now: Date = new Date()): string {
  return formatDayAndTime(iso, now, true);
}

/** Formats a last-sync timestamp as "hoje, 10:39", "ontem, 18:05", or "12 dez., 10:20". */
export function formatDiarySyncTime(iso: string, now: Date = new Date()): string {
  return formatDayAndTime(iso, now, false);
}

/**
 * Formats the editor's "Data e hora" value: "Hoje, 10:25", "Ontem, 18:05",
 * "Anteontem, 20:10", or "12 dez. 2026, 18:05" (always with the year for older dates).
 */
export function formatDiaryDateTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (sameLocalDay(date, now)) {
    return `Hoje, ${time}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameLocalDay(date, yesterday)) {
    return `Ontem, ${time}`;
  }
  const dayBefore = new Date(now);
  dayBefore.setDate(dayBefore.getDate() - 2);
  if (sameLocalDay(date, dayBefore)) {
    return `Anteontem, ${time}`;
  }
  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}, ${time}`;
}

/** Formats an ISO timestamp as a 24-hour local clock ("10:26"), or "" when missing/invalid. */
export function formatDiaryClock(iso: string | null | undefined): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export type DiaryAccuracyLevel = 'good' | 'fair' | 'poor';

/** Classifies GPS accuracy: ≤ 20 m green, 21–100 m amber, > 100 m red. */
export function diaryAccuracyLevel(
  accuracyM: number | null | undefined,
): DiaryAccuracyLevel | null {
  if (typeof accuracyM !== 'number' || !Number.isFinite(accuracyM) || accuracyM < 0) {
    return null;
  }
  if (accuracyM <= 20) {
    return 'good';
  }
  if (accuracyM <= 100) {
    return 'fair';
  }
  return 'poor';
}

/** Formats a GPS accuracy radius as a compact badge label, e.g. "± 12 m". */
export function formatDiaryAccuracyBadge(
  accuracyM: number | null | undefined,
): string | null {
  if (typeof accuracyM !== 'number' || !Number.isFinite(accuracyM) || accuracyM < 0) {
    return null;
  }
  return `± ${Math.round(accuracyM)} m`;
}

/** Formats byte counts into compact KB / MB labels using Portuguese decimal comma. */
export function formatDiaryBytes(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return '0 KB';
  }
  if (sizeBytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/** Formats GPS coordinates in Portuguese style, e.g. "38,7100 N, 9,1600 O · ± 12 m". */
export function formatDiaryCoordinates(
  latitude: number,
  longitude: number,
  accuracyM?: number | null,
): string {
  const latDir = latitude >= 0 ? 'N' : 'S';
  const lonDir = longitude >= 0 ? 'E' : 'O';
  const latText = Math.abs(latitude).toFixed(4).replace('.', ',');
  const lonText = Math.abs(longitude).toFixed(4).replace('.', ',');
  const base = `${latText} ${latDir}, ${lonText} ${lonDir}`;

  if (typeof accuracyM === 'number' && Number.isFinite(accuracyM) && accuracyM >= 0) {
    return `${base} · ± ${Math.round(accuracyM)} m`;
  }
  return base;
}

/** Truncates preview text cleanly at a word boundary without leaving ".…" or double ellipses. */
export function truncateDiaryExcerpt(text: string, maxLength = 76): string {
  const collapsed = text.replace(/\.{2,}/g, '…').replace(/\s+/g, ' ').trim();
  if (!collapsed || collapsed.length <= maxLength) {
    return collapsed;
  }

  let cut = collapsed.slice(0, maxLength);
  if (collapsed.length > maxLength && !/\s/.test(collapsed[maxLength] ?? '')) {
    const lastSpace = cut.lastIndexOf(' ');
    if (lastSpace >= Math.floor(maxLength * 0.5)) {
      cut = cut.slice(0, lastSpace);
    }
  }
  const cleaned = cut.replace(/[.,;:!?…\s]+$/u, '');
  return `${cleaned || cut.trim()}…`;
}

/** Extracts card title and cleanly truncated excerpt from a diary note's title and body. */
export function formatNotePreview(
  title: string,
  body: string,
  untitledLabel: string,
  maxExcerptLength = 76,
): { title: string; excerpt: string } {
  const trimmedTitle = title.trim();
  if (trimmedTitle.length > 0) {
    return {
      title: trimmedTitle,
      excerpt: truncateDiaryExcerpt(body, maxExcerptLength),
    };
  }

  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length > 0) {
    return {
      title: lines[0],
      excerpt: truncateDiaryExcerpt(lines.slice(1).join(' '), maxExcerptLength),
    };
  }

  return {
    title: untitledLabel,
    excerpt: '',
  };
}

export type DiarySyncStatusCopy = {
  synced: string;
  syncing: string;
  offline: string;
  offlinePendingOne: string;
  offlinePending: string;
  pendingOne: string;
  pending: string;
  errorNoteOne: string;
  errorNotes: string;
  errorTabOne: string;
  errorTabs: string;
};

const DEFAULT_SYNC_COPY: DiarySyncStatusCopy = {
  synced: 'Sincronizado',
  syncing: 'A sincronizar',
  offline: 'Sem rede',
  offlinePendingOne: 'Sem rede · 1 alteração por enviar',
  offlinePending: 'Sem rede · {count} alterações por enviar',
  pendingOne: '1 alteração por enviar',
  pending: '{count} alterações por enviar',
  errorNoteOne: '1 nota não enviada',
  errorNotes: '{count} notas não enviadas',
  errorTabOne: '1 separador não enviado',
  errorTabs: '{count} separadores não enviados',
};

export type DiarySyncErrorCounts = {
  notes: number;
  tabs: number;
};

/** Formats the count of items stuck with a stored push error, e.g. "2 notas não enviadas". */
export function formatDiarySyncErrorSummary(
  errors: DiarySyncErrorCounts,
  copy: DiarySyncStatusCopy = DEFAULT_SYNC_COPY,
): string | null {
  const parts: string[] = [];
  if (errors.notes === 1) {
    parts.push(copy.errorNoteOne);
  } else if (errors.notes > 1) {
    parts.push(copy.errorNotes.replace('{count}', String(errors.notes)));
  }
  if (errors.tabs === 1) {
    parts.push(copy.errorTabOne);
  } else if (errors.tabs > 1) {
    parts.push(copy.errorTabs.replace('{count}', String(errors.tabs)));
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Formats the header sync status pill text, combining offline state, pending counts and errors. */
export function formatDiarySyncStatusLabel(
  status: DiarySyncStatus,
  dirtyCount: number,
  copy: DiarySyncStatusCopy = DEFAULT_SYNC_COPY,
  errors: DiarySyncErrorCounts = { notes: 0, tabs: 0 },
): string {
  if (status === 'syncing') {
    return copy.syncing;
  }
  const errorSummary = formatDiarySyncErrorSummary(errors, copy);
  if (errorSummary) {
    return status === 'offline' ? `${copy.offline} · ${errorSummary}` : errorSummary;
  }
  switch (status) {
    case 'offline':
      if (dirtyCount === 1) {
        return copy.offlinePendingOne;
      }
      if (dirtyCount > 1) {
        return copy.offlinePending.replace('{count}', String(dirtyCount));
      }
      return copy.offline;
    case 'pending':
      return dirtyCount === 1
        ? copy.pendingOne
        : copy.pending.replace('{count}', String(dirtyCount));
    case 'synced':
      return copy.synced;
  }
}
