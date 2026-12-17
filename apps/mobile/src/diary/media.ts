// File staging, SHA-256 hashing, limit validation, and removal helpers for diary attachments.

import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';

import { tt } from '@/i18n/tt';

import {
  MAX_MEDIA_PER_DIARY_NOTE,
  normalizeMimeType,
  validateDiaryMedia,
  type MediaValidationErrorCode,
} from './mediaLimits';
import { formatDiaryBytes } from './format';
import {
  deleteLocalDiaryMediaRow,
  getLocalNote,
  insertLocalDiaryMedia,
  listLocalMediaForNote,
  removeServerMediaFromLocalNote,
  touchLocalNoteDirty,
} from './repo';
import type { DiaryAttachmentKind, LocalDiaryMedia } from './types';

const DIARY_MEDIA_DIRECTORY = 'fieldnote-diary';

export type DiaryMediaErrorCode = MediaValidationErrorCode | 'too_many_media';

const errorMessages: Record<DiaryMediaErrorCode, string> = {
  too_large: tt('note.media.tooLarge'),
  unsupported_type: tt('note.media.unsupported'),
  file_invalid: tt('note.media.invalid'),
  too_many_media: tt('note.media.tooMany'),
};

/** Localized error thrown when staging a diary attachment fails validation or limits. */
export class DiaryMediaError extends Error {
  readonly code: DiaryMediaErrorCode;

  constructor(code: DiaryMediaErrorCode) {
    super(errorMessages[code]);
    this.name = 'DiaryMediaError';
    this.code = code;
  }
}

/** Infers a MIME type from a file URI extension, falling back to a safe default for `kind`. */
export function mimeTypeForDiaryUri(
  uri: string,
  kind: 'photo' | 'video' | 'audio' | 'drawing',
): string {
  const lower = uri.split('?')[0]?.toLowerCase() ?? '';
  if (lower.endsWith('.png')) {
    return 'image/png';
  }
  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }
  if (lower.endsWith('.gif')) {
    return 'image/gif';
  }
  if (lower.endsWith('.heic')) {
    return 'image/heic';
  }
  if (lower.endsWith('.heif')) {
    return 'image/heif';
  }
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  if (lower.endsWith('.mov')) {
    return 'video/quicktime';
  }
  if (lower.endsWith('.3gp')) {
    return kind === 'audio' ? 'audio/3gpp' : 'video/3gpp';
  }
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) {
    return kind === 'audio' ? 'audio/mp4' : 'video/mp4';
  }
  if (lower.endsWith('.aac')) {
    return 'audio/aac';
  }
  if (lower.endsWith('.amr')) {
    return 'audio/amr';
  }
  if (lower.endsWith('.mp3')) {
    return 'audio/mpeg';
  }
  if (lower.endsWith('.ogg')) {
    return 'audio/ogg';
  }
  if (lower.endsWith('.wav')) {
    return 'audio/wav';
  }
  if (lower.endsWith('.webm')) {
    return kind === 'audio' ? 'audio/webm' : 'video/webm';
  }

  switch (kind) {
    case 'drawing':
      return 'image/png';
    case 'photo':
      return 'image/jpeg';
    case 'video':
      return 'video/mp4';
    case 'audio':
      return 'audio/mp4';
  }
}

function extensionForDiaryMime(mimeType: string): string {
  switch (mimeType) {
    case 'image/jpeg':
      return '.jpg';
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    case 'image/heic':
      return '.heic';
    case 'image/heif':
      return '.heif';
    case 'video/quicktime':
      return '.mov';
    case 'video/3gpp':
      return '.3gp';
    case 'video/webm':
      return '.webm';
    case 'video/mp4':
      return '.mp4';
    case 'audio/3gpp':
      return '.3gp';
    case 'audio/aac':
      return '.aac';
    case 'audio/amr':
      return '.amr';
    case 'audio/mpeg':
      return '.mp3';
    case 'audio/ogg':
      return '.ogg';
    case 'audio/wav':
    case 'audio/x-wav':
      return '.wav';
    case 'audio/webm':
      return '.webm';
    case 'audio/mp4':
      return '.m4a';
    default:
      return '';
  }
}

/** Best-effort deletion of a temporary or copied diary media file. */
export function discardDiaryMediaFile(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch {
    // Missing or already-deleted files must not block cleanup.
  }
}

export { formatDiaryBytes };

function inferAttachmentKind(mimeType: string): DiaryAttachmentKind {
  if (mimeType.startsWith('audio/')) {
    return 'audio';
  }
  if (mimeType.startsWith('video/')) {
    return 'video';
  }
  if (mimeType === 'image/png') {
    return 'drawing';
  }
  return 'photo';
}

export type StageDiaryMediaInput = {
  studyId: string;
  noteId: string;
  sourceUri: string;
  mimeType: string;
  kind?: DiaryAttachmentKind;
  updatedByName?: string | null;
  /** Optional local duration (ms) stored with the media row, e.g. a conversation recording. */
  durationMs?: number | null;
};

/**
 * Validates size/MIME against API limits, copies the file into durable app document storage,
 * computes its SHA-256 digest, inserts a `diary_media_local` row, and marks the note dirty.
 */
export async function stageDiaryMedia(
  input: StageDiaryMediaInput,
): Promise<LocalDiaryMedia> {
  const normalizedMime = normalizeMimeType(input.mimeType);
  const [existingNote, existingLocal] = await Promise.all([
    getLocalNote(input.noteId),
    listLocalMediaForNote(input.noteId),
  ]);
  const totalCount = (existingNote?.media.length ?? 0) + existingLocal.length;
  if (totalCount >= MAX_MEDIA_PER_DIARY_NOTE) {
    throw new DiaryMediaError('too_many_media');
  }

  const original = new File(input.sourceUri);
  if (!original.exists) {
    throw new DiaryMediaError('file_invalid');
  }

  const preflightSize = original.info().size ?? original.size;
  if (typeof preflightSize === 'number' && Number.isFinite(preflightSize) && preflightSize > 0) {
    const preflight = validateDiaryMedia(normalizedMime, preflightSize);
    if (!preflight.ok) {
      throw new DiaryMediaError(preflight.code);
    }
  }

  const folder = new Directory(Paths.document, DIARY_MEDIA_DIRECTORY);
  if (!folder.exists) {
    folder.create({ intermediates: true, idempotent: true });
  }

  const extension =
    original.extension.length > 0
      ? original.extension
      : extensionForDiaryMime(normalizedMime);
  const target = new File(
    folder,
    `${input.noteId}-${Crypto.randomUUID()}${extension}`,
  );

  try {
    await original.copy(target);
  } catch {
    if (target.exists) {
      target.delete();
    }
    throw new DiaryMediaError('file_invalid');
  }

  if (!target.exists) {
    throw new DiaryMediaError('file_invalid');
  }

  try {
    const sizeBytes = target.info().size ?? target.size;
    const validation = validateDiaryMedia(normalizedMime, sizeBytes);
    if (!validation.ok) {
      throw new DiaryMediaError(validation.code);
    }

    const sha256 = await target.digest('SHA-256');
    const durationMs =
      typeof input.durationMs === 'number' &&
      Number.isFinite(input.durationMs) &&
      input.durationMs > 0
        ? Math.round(input.durationMs)
        : null;
    const record: LocalDiaryMedia = {
      id: Crypto.randomUUID(),
      noteId: input.noteId,
      localUri: target.uri,
      mimeType: validation.mimeType,
      sizeBytes,
      sha256,
      state: 'local',
      mediaObjectId: null,
      kind: input.kind ?? inferAttachmentKind(validation.mimeType),
      ...(durationMs !== null ? { durationMs } : {}),
    };

    await insertLocalDiaryMedia(record, input.studyId);
    await touchLocalNoteDirty(input.noteId, input.updatedByName);
    return record;
  } catch (error) {
    discardDiaryMediaFile(target.uri);
    if (error instanceof DiaryMediaError) {
      throw error;
    }
    throw new DiaryMediaError('file_invalid');
  }
}

/** Removes a staged local attachment row, deletes its copied file, and marks the note dirty. */
export async function removeLocalDiaryMedia(
  studyId: string,
  noteId: string,
  localMediaId: string,
  updatedByName?: string | null,
): Promise<void> {
  const removed = await deleteLocalDiaryMediaRow(localMediaId, studyId);
  if (removed) {
    discardDiaryMediaFile(removed.localUri);
  }
  await touchLocalNoteDirty(noteId, updatedByName);
}

/** Removes a synced server media attachment from the note and marks the note dirty for push. */
export async function removeServerDiaryMedia(
  noteId: string,
  mediaId: string,
  updatedByName?: string | null,
): Promise<void> {
  const removedUris = await removeServerMediaFromLocalNote(noteId, mediaId, updatedByName);
  for (const uri of removedUris) {
    discardDiaryMediaFile(uri);
  }
}
