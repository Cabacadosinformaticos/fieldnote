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
};

const DEFAULT_SYNC_COPY: DiarySyncStatusCopy = {
  synced: 'Sincronizado',
  syncing: 'A sincronizar',
  offline: 'Sem rede',
  offlinePendingOne: 'Sem rede · 1 alteração por enviar',
  offlinePending: 'Sem rede · {count} alterações por enviar',
  pendingOne: '1 alteração por enviar',
  pending: '{count} alterações por enviar',
};

/** Formats the header sync status pill text, combining offline state with pending change counts. */
export function formatDiarySyncStatusLabel(
  status: DiarySyncStatus,
  dirtyCount: number,
  copy: DiarySyncStatusCopy = DEFAULT_SYNC_COPY,
): string {
  switch (status) {
    case 'syncing':
      return copy.syncing;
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
