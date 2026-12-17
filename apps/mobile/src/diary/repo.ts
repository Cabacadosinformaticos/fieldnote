// SQLite repository and reactive pub/sub for offline team field diary tabs, notes, and sync state.

import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';

import { queueDatabase } from '@/queue/database';

import {
  nextBaseVersionForEdit,
  planConflictCopy,
  planRecoveredNote,
  reconcilePushedNote,
  remoteNoteToLocal,
  remoteTabToLocal,
  type MergeDeltaPlan,
  type PlannedMediaCopy,
} from './merge';
import type {
  DiaryAttachmentKind,
  DiaryMark,
  DiaryMediaItem,
  DiaryNoteRemote,
  DiarySyncState,
  DiaryTabRemote,
  LocalDiaryMedia,
  LocalDiaryNote,
  LocalDiaryTab,
} from './types';

type TabRow = {
  id: string;
  study_id: string;
  owner_user_id: string | null;
  owner_name: string | null;
  name: string;
  position: number;
  version: number;
  deleted_at: string | null;
  updated_at: string;
  dirty: number;
  pending_delete: number;
  base_version: number | null;
  last_error: string | null;
};

type NoteRow = {
  id: string;
  study_id: string;
  tab_id: string;
  author_user_id: string | null;
  author_name: string | null;
  kind: 'note' | 'conversation';
  title: string;
  body: string;
  taken_at: string;
  latitude: number | null;
  longitude: number | null;
  accuracy_m: number | null;
  weather: string | null;
  marks: string;
  media: string;
  version: number;
  updated_at: string;
  updated_by_name: string | null;
  deleted_at: string | null;
  dirty: number;
  pending_delete: number;
  base_version: number | null;
  last_error: string | null;
};

type LocalMediaRow = {
  id: string;
  note_id: string;
  local_uri: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  state: 'local' | 'uploaded';
  media_object_id: string | null;
  kind: string | null;
  duration_ms: number | null;
};

type SyncStateRow = {
  study_id: string;
  cursor: string | null;
  last_synced_at: string | null;
};

const listeners = new Set<(studyId?: string) => void>();

/** Notifies mounted diary screens and hooks that local diary tables changed. */
export function notifyDiary(studyId?: string): void {
  for (const listener of listeners) {
    listener(studyId);
  }
}

/** Subscribes to local diary changes; returns an unsubscribe callback. */
export function subscribeDiary(listener: (studyId?: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toLocalTab(row: TabRow): LocalDiaryTab {
  return {
    id: row.id,
    studyId: row.study_id,
    ownerUserId: row.owner_user_id,
    ownerName: row.owner_name,
    name: row.name,
    position: row.position,
    version: row.version,
    deletedAt: row.deleted_at,
    updatedAt: row.updated_at,
    dirty: row.dirty === 1,
    pendingDelete: row.pending_delete === 1,
    baseVersion: row.base_version,
  };
}

function toLocalNote(row: NoteRow): LocalDiaryNote {
  const weather = safeParseJson<Record<string, unknown> | null>(row.weather, null);
  const marks = safeParseJson<DiaryMark[]>(row.marks, []);
  const media = safeParseJson<DiaryMediaItem[]>(row.media, []);
  return {
    id: row.id,
    studyId: row.study_id,
    tabId: row.tab_id,
    authorUserId: row.author_user_id,
    authorName: row.author_name,
    kind: row.kind === 'conversation' ? 'conversation' : 'note',
    title: row.title,
    body: row.body,
    takenAt: row.taken_at,
    latitude: row.latitude,
    longitude: row.longitude,
    accuracyM: row.accuracy_m,
    weather: weather && typeof weather === 'object' ? weather : null,
    marks: Array.isArray(marks) ? marks : [],
    media: Array.isArray(media) ? media : [],
    version: row.version,
    updatedAt: row.updated_at,
    updatedByName: row.updated_by_name,
    deletedAt: row.deleted_at,
    dirty: row.dirty === 1,
    pendingDelete: row.pending_delete === 1,
    baseVersion: row.base_version,
  };
}

function toAttachmentKind(value: string | null): DiaryAttachmentKind | null {
  if (value === 'photo' || value === 'video' || value === 'audio' || value === 'drawing') {
    return value;
  }
  return null;
}

function toLocalMedia(row: LocalMediaRow): LocalDiaryMedia {
  return {
    id: row.id,
    noteId: row.note_id,
    localUri: row.local_uri,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    state: row.state === 'uploaded' ? 'uploaded' : 'local',
    mediaObjectId: row.media_object_id,
    kind: toAttachmentKind(row.kind),
    durationMs: row.duration_ms,
  };
}

const UPSERT_TAB_SQL = `
  INSERT INTO diary_tabs
    (id, study_id, owner_user_id, owner_name, name, position, version,
     deleted_at, updated_at, dirty, pending_delete, base_version)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    study_id = excluded.study_id,
    owner_user_id = excluded.owner_user_id,
    owner_name = excluded.owner_name,
    name = excluded.name,
    position = excluded.position,
    version = excluded.version,
    deleted_at = excluded.deleted_at,
    updated_at = excluded.updated_at,
    dirty = excluded.dirty,
    pending_delete = excluded.pending_delete,
    base_version = excluded.base_version,
    last_error = NULL
`;

function tabParams(tab: LocalDiaryTab): (string | number | null)[] {
  return [
    tab.id,
    tab.studyId,
    tab.ownerUserId,
    tab.ownerName,
    tab.name,
    tab.position,
    tab.version,
    tab.deletedAt,
    tab.updatedAt,
    tab.dirty ? 1 : 0,
    tab.pendingDelete ? 1 : 0,
    tab.baseVersion,
  ];
}

const UPSERT_NOTE_SQL = `
  INSERT INTO diary_notes
    (id, study_id, tab_id, author_user_id, author_name, kind, title, body,
     taken_at, latitude, longitude, accuracy_m, weather, marks, media,
     version, updated_at, updated_by_name, deleted_at, dirty, pending_delete, base_version)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    study_id = excluded.study_id,
    tab_id = excluded.tab_id,
    author_user_id = excluded.author_user_id,
    author_name = excluded.author_name,
    kind = excluded.kind,
    title = excluded.title,
    body = excluded.body,
    taken_at = excluded.taken_at,
    latitude = excluded.latitude,
    longitude = excluded.longitude,
    accuracy_m = excluded.accuracy_m,
    weather = excluded.weather,
    marks = excluded.marks,
    media = excluded.media,
    version = excluded.version,
    updated_at = excluded.updated_at,
    updated_by_name = excluded.updated_by_name,
    deleted_at = excluded.deleted_at,
    dirty = excluded.dirty,
    pending_delete = excluded.pending_delete,
    base_version = excluded.base_version,
    last_error = NULL
`;

function noteParams(note: LocalDiaryNote): (string | number | null)[] {
  return [
    note.id,
    note.studyId,
    note.tabId,
    note.authorUserId,
    note.authorName,
    note.kind,
    note.title,
    note.body,
    note.takenAt,
    note.latitude,
    note.longitude,
    note.accuracyM,
    note.weather ? JSON.stringify(note.weather) : null,
    JSON.stringify(note.marks),
    JSON.stringify(note.media),
    note.version,
    note.updatedAt,
    note.updatedByName,
    note.deletedAt,
    note.dirty ? 1 : 0,
    note.pendingDelete ? 1 : 0,
    note.baseVersion,
  ];
}

/** Lists all live (non-deleted) tabs for a study ordered by position then updated time. */
export async function listStudyTabs(studyId: string): Promise<LocalDiaryTab[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<TabRow>(
    `SELECT * FROM diary_tabs
     WHERE study_id = ? AND deleted_at IS NULL AND pending_delete = 0
     ORDER BY position ASC, updated_at ASC, id ASC`,
    [studyId],
  );
  return rows.map(toLocalTab);
}

/** Lists all dirty tabs (including pending deletes) for a study in update order. */
export async function listDirtyTabs(studyId: string): Promise<LocalDiaryTab[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<TabRow>(
    `SELECT * FROM diary_tabs
     WHERE study_id = ? AND dirty = 1 AND last_error IS NULL
     ORDER BY updated_at ASC`,
    [studyId],
  );
  return rows.map(toLocalTab);
}

/** Reads every stored tab row for a study keyed by id for delta merge. */
export async function listAllStudyTabsMap(
  studyId: string,
): Promise<Map<string, LocalDiaryTab>> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<TabRow>(
    'SELECT * FROM diary_tabs WHERE study_id = ?',
    [studyId],
  );
  return new Map(rows.map((row) => [row.id, toLocalTab(row)]));
}

/** Lists all live (non-deleted) notes for a study ordered newest-first by taken_at. */
export async function listStudyNotes(studyId: string): Promise<LocalDiaryNote[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<NoteRow>(
    `SELECT * FROM diary_notes
     WHERE study_id = ? AND deleted_at IS NULL AND pending_delete = 0
     ORDER BY taken_at DESC, updated_at DESC, id DESC`,
    [studyId],
  );
  return rows.map(toLocalNote);
}

/** Lists all dirty notes (including pending deletes) for a study in update order. */
export async function listDirtyNotes(studyId: string): Promise<LocalDiaryNote[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<NoteRow>(
    `SELECT * FROM diary_notes
     WHERE study_id = ? AND dirty = 1 AND last_error IS NULL
     ORDER BY updated_at ASC`,
    [studyId],
  );
  return rows.map(toLocalNote);
}

/** Reads every stored note row for a study keyed by id for delta merge. */
export async function listAllStudyNotesMap(
  studyId: string,
): Promise<Map<string, LocalDiaryNote>> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<NoteRow>(
    'SELECT * FROM diary_notes WHERE study_id = ?',
    [studyId],
  );
  return new Map(rows.map((row) => [row.id, toLocalNote(row)]));
}

/** Reads a single local note by id, or null if absent. */
export async function getLocalNote(noteId: string): Promise<LocalDiaryNote | null> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<NoteRow>(
    'SELECT * FROM diary_notes WHERE id = ?',
    [noteId],
  );
  return row ? toLocalNote(row) : null;
}

/** Lists staged local attachments waiting for upload for a single note. */
export async function listLocalMediaForNote(noteId: string): Promise<LocalDiaryMedia[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<LocalMediaRow>(
    'SELECT * FROM diary_media_local WHERE note_id = ? ORDER BY rowid ASC',
    [noteId],
  );
  return rows.map(toLocalMedia);
}

/** Counts pending local attachments per note_id for a study so cards show attachment indicators. */
export async function listLocalMediaCountsByStudy(
  studyId: string,
): Promise<Record<string, number>> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<{ note_id: string; total: number }>(
    `SELECT m.note_id AS note_id, COUNT(*) AS total
     FROM diary_media_local m
     INNER JOIN diary_notes n ON n.id = m.note_id
     WHERE n.study_id = ? AND m.state = 'local'
     GROUP BY m.note_id`,
    [studyId],
  );
  const counts: Record<string, number> = {};
  for (const row of rows) {
    counts[row.note_id] = row.total;
  }
  return counts;
}

/** Lists every local media row for a study grouped by note_id (used to exclude a conversation's own recording). */
export async function listLocalMediaByStudy(
  studyId: string,
): Promise<Record<string, LocalDiaryMedia[]>> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<LocalMediaRow & { note_id: string }>(
    `SELECT m.*
     FROM diary_media_local m
     INNER JOIN diary_notes n ON n.id = m.note_id
     WHERE n.study_id = ?
     ORDER BY m.rowid ASC`,
    [studyId],
  );
  const byNote: Record<string, LocalDiaryMedia[]> = {};
  for (const row of rows) {
    const item = toLocalMedia(row);
    const bucket = byNote[item.noteId];
    if (bucket) {
      bucket.push(item);
    } else {
      byNote[item.noteId] = [item];
    }
  }
  return byNote;
}

/** Counts dirty tabs + dirty notes waiting to be pushed for a study. */
export async function countDirtyChanges(studyId: string): Promise<number> {
  const db = await queueDatabase();
  const tabRow = await db.getFirstAsync<{ total: number }>(
    'SELECT COUNT(*) AS total FROM diary_tabs WHERE study_id = ? AND dirty = 1',
    [studyId],
  );
  const noteRow = await db.getFirstAsync<{ total: number }>(
    'SELECT COUNT(*) AS total FROM diary_notes WHERE study_id = ? AND dirty = 1',
    [studyId],
  );
  return (tabRow?.total ?? 0) + (noteRow?.total ?? 0);
}

/** Counts dirty changes across all paired studies keyed by study_id. */
export async function countDirtyChangesByStudy(): Promise<Record<string, number>> {
  const db = await queueDatabase();
  const counts: Record<string, number> = {};
  const tabRows = await db.getAllAsync<{ study_id: string; total: number }>(
    'SELECT study_id, COUNT(*) AS total FROM diary_tabs WHERE dirty = 1 GROUP BY study_id',
  );
  for (const row of tabRows) {
    counts[row.study_id] = (counts[row.study_id] ?? 0) + row.total;
  }
  const noteRows = await db.getAllAsync<{ study_id: string; total: number }>(
    'SELECT study_id, COUNT(*) AS total FROM diary_notes WHERE dirty = 1 GROUP BY study_id',
  );
  for (const row of noteRows) {
    counts[row.study_id] = (counts[row.study_id] ?? 0) + row.total;
  }
  return counts;
}

export type DiarySyncErrorItem = {
  id: string;
  studyId: string;
  kind: 'note' | 'tab';
  label: string;
  errorCode: string;
};

/** Lists dirty notes and tabs that stopped retrying after a permanent error. */
export async function listSyncErrors(studyId: string): Promise<DiarySyncErrorItem[]> {
  const db = await queueDatabase();
  const noteRows = await db.getAllAsync<{
    id: string;
    study_id: string;
    label: string;
    error_code: string;
  }>(
    `SELECT id, study_id, title AS label, last_error AS error_code
     FROM diary_notes
     WHERE study_id = ? AND dirty = 1 AND last_error IS NOT NULL
     ORDER BY updated_at ASC`,
    [studyId],
  );
  const tabRows = await db.getAllAsync<{
    id: string;
    study_id: string;
    label: string;
    error_code: string;
  }>(
    `SELECT id, study_id, name AS label, last_error AS error_code
     FROM diary_tabs
     WHERE study_id = ? AND dirty = 1 AND last_error IS NOT NULL
     ORDER BY updated_at ASC`,
    [studyId],
  );
  return [
    ...noteRows.map((row) => ({
      id: row.id,
      studyId: row.study_id,
      kind: 'note' as const,
      label: row.label,
      errorCode: row.error_code,
    })),
    ...tabRows.map((row) => ({
      id: row.id,
      studyId: row.study_id,
      kind: 'tab' as const,
      label: row.label,
      errorCode: row.error_code,
    })),
  ];
}

/** Stores a permanent push error code on a note so later passes skip it until edited or retried. */
export async function markNoteSyncError(
  noteId: string,
  errorCode: string,
  studyId?: string,
): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync('UPDATE diary_notes SET last_error = ? WHERE id = ?', [
    errorCode,
    noteId,
  ]);
  if (studyId) {
    notifyDiary(studyId);
  }
}

/** Stores a permanent push error code on a tab so later passes skip it until edited or retried. */
export async function markTabSyncError(
  tabId: string,
  errorCode: string,
  studyId?: string,
): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync('UPDATE diary_tabs SET last_error = ? WHERE id = ?', [
    errorCode,
    tabId,
  ]);
  if (studyId) {
    notifyDiary(studyId);
  }
}

/** Clears stored push errors for a study so the next sync pass retries every failed item. */
export async function clearSyncErrors(studyId: string): Promise<void> {
  const db = await queueDatabase();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'UPDATE diary_notes SET last_error = NULL WHERE study_id = ? AND last_error IS NOT NULL',
      [studyId],
    );
    await db.runAsync(
      'UPDATE diary_tabs SET last_error = NULL WHERE study_id = ? AND last_error IS NOT NULL',
      [studyId],
    );
  });
  notifyDiary(studyId);
}

/** Reads the sync cursor and last successful sync timestamp for a study. */
export async function getSyncState(studyId: string): Promise<DiarySyncState> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<SyncStateRow>(
    'SELECT * FROM diary_sync_state WHERE study_id = ?',
    [studyId],
  );
  return {
    studyId,
    cursor: row?.cursor ?? null,
    lastSyncedAt: row?.last_synced_at ?? null,
  };
}

/** Reads all stored sync states keyed by study_id. */
export async function listSyncStates(): Promise<Record<string, DiarySyncState>> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<SyncStateRow>('SELECT * FROM diary_sync_state');
  const map: Record<string, DiarySyncState> = {};
  for (const row of rows) {
    map[row.study_id] = {
      studyId: row.study_id,
      cursor: row.cursor,
      lastSyncedAt: row.last_synced_at,
    };
  }
  return map;
}

export type SaveLocalTabInput = {
  id: string;
  studyId: string;
  ownerUserId: string | null;
  ownerName: string | null;
  name: string;
  position: number;
};

/** Creates or updates a local tab, marking it dirty while preserving its server base_version. */
export async function saveLocalTab(input: SaveLocalTabInput): Promise<LocalDiaryTab> {
  const db = await queueDatabase();
  const existingRow = await db.getFirstAsync<TabRow>(
    'SELECT * FROM diary_tabs WHERE id = ?',
    [input.id],
  );
  const existing = existingRow ? toLocalTab(existingRow) : null;
  const now = new Date().toISOString();

  const tab: LocalDiaryTab = {
    id: input.id,
    studyId: input.studyId,
    ownerUserId: existing?.ownerUserId ?? input.ownerUserId,
    ownerName: existing?.ownerName ?? input.ownerName,
    name: input.name.trim(),
    position: input.position,
    version: existing?.version ?? 1,
    deletedAt: null,
    updatedAt: now,
    dirty: true,
    pendingDelete: false,
    baseVersion: nextBaseVersionForEdit(existing),
  };

  await db.runAsync(UPSERT_TAB_SQL, tabParams(tab));
  notifyDiary(input.studyId);
  return tab;
}

/** Creates a local default "Notas" tab if the user has no live tabs offline yet. */
export async function ensureDefaultLocalTab(
  studyId: string,
  userId: string,
  userName: string,
  newTabId: string,
  defaultName: string,
): Promise<LocalDiaryTab> {
  const existingTabs = await listStudyTabs(studyId);
  const mine = existingTabs.filter((tab) => tab.ownerUserId === userId);
  if (mine.length > 0) {
    return mine[0];
  }
  return saveLocalTab({
    id: newTabId,
    studyId,
    ownerUserId: userId,
    ownerName: userName,
    name: defaultName,
    position: 0,
  });
}

export type SaveLocalNoteInput = {
  id: string;
  studyId: string;
  tabId: string;
  authorUserId: string | null;
  authorName: string | null;
  updatedByName: string | null;
  kind?: 'note' | 'conversation';
  title: string;
  body: string;
  takenAt: string;
  latitude?: number | null;
  longitude?: number | null;
  accuracyM?: number | null;
  weather?: Record<string, unknown> | null;
  marks?: DiaryMark[];
  media?: DiaryMediaItem[];
};

/** Creates or updates a local diary note, setting dirty=1 and preserving base_version. */
export async function saveLocalNote(input: SaveLocalNoteInput): Promise<LocalDiaryNote> {
  const db = await queueDatabase();
  const existingRow = await db.getFirstAsync<NoteRow>(
    'SELECT * FROM diary_notes WHERE id = ?',
    [input.id],
  );
  const existing = existingRow ? toLocalNote(existingRow) : null;
  const now = new Date().toISOString();

  const note: LocalDiaryNote = {
    id: input.id,
    studyId: input.studyId,
    tabId: input.tabId,
    authorUserId: existing?.authorUserId ?? input.authorUserId,
    authorName: existing?.authorName ?? input.authorName,
    kind: input.kind ?? existing?.kind ?? 'note',
    title: input.title.trim(),
    body: input.body,
    takenAt: input.takenAt,
    latitude: input.latitude !== undefined ? input.latitude : (existing?.latitude ?? null),
    longitude: input.longitude !== undefined ? input.longitude : (existing?.longitude ?? null),
    accuracyM: input.accuracyM !== undefined ? input.accuracyM : (existing?.accuracyM ?? null),
    weather: input.weather !== undefined ? input.weather : (existing?.weather ?? null),
    marks: input.marks ?? existing?.marks ?? [],
    media: input.media !== undefined ? input.media : (existing?.media ?? []),
    version: existing?.version ?? 1,
    updatedAt: now,
    updatedByName: input.updatedByName ?? existing?.updatedByName ?? null,
    deletedAt: null,
    dirty: true,
    pendingDelete: false,
    baseVersion: nextBaseVersionForEdit(existing),
  };

  await db.runAsync(UPSERT_NOTE_SQL, noteParams(note));
  notifyDiary(input.studyId);
  return note;
}

/** Marks a note for deletion on next sync, or drops it outright if never pushed to the server. */
export async function markLocalNoteDeleted(noteId: string): Promise<string | null> {
  const db = await queueDatabase();
  const existingRow = await db.getFirstAsync<NoteRow>(
    'SELECT * FROM diary_notes WHERE id = ?',
    [noteId],
  );
  if (!existingRow) {
    return null;
  }
  const existing = toLocalNote(existingRow);

  if (existing.baseVersion === null && existing.dirty) {
    await db.withTransactionAsync(async () => {
      await db.runAsync('DELETE FROM diary_media_local WHERE note_id = ?', [noteId]);
      await db.runAsync('DELETE FROM diary_notes WHERE id = ?', [noteId]);
    });
  } else {
    const now = new Date().toISOString();
    await db.runAsync(
      `UPDATE diary_notes
       SET dirty = 1, pending_delete = 1, deleted_at = ?, updated_at = ?, last_error = NULL
       WHERE id = ?`,
      [now, now, noteId],
    );
  }
  notifyDiary(existing.studyId);
  return existing.studyId;
}

/** Marks a tab for deletion on next sync, or drops it outright if never pushed to the server. */
export async function markLocalTabDeleted(tabId: string): Promise<string | null> {
  const db = await queueDatabase();
  const existingRow = await db.getFirstAsync<TabRow>(
    'SELECT * FROM diary_tabs WHERE id = ?',
    [tabId],
  );
  if (!existingRow) {
    return null;
  }
  const existing = toLocalTab(existingRow);

  if (existing.baseVersion === null && existing.dirty) {
    await db.runAsync('DELETE FROM diary_tabs WHERE id = ?', [tabId]);
  } else {
    const now = new Date().toISOString();
    await db.runAsync(
      `UPDATE diary_tabs
       SET dirty = 1, pending_delete = 1, deleted_at = ?, updated_at = ?, last_error = NULL
       WHERE id = ?`,
      [now, now, tabId],
    );
  }
  notifyDiary(existing.studyId);
  return existing.studyId;
}

/** Marks a local attachment as uploaded with its server-issued media_object_id. */
export async function markLocalMediaUploaded(
  id: string,
  mediaObjectId: string,
): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync(
    `UPDATE diary_media_local
     SET state = 'uploaded', media_object_id = ?
     WHERE id = ?`,
    [mediaObjectId, id],
  );
}

const INSERT_LOCAL_MEDIA_SQL = `
  INSERT INTO diary_media_local
    (id, note_id, local_uri, mime_type, size_bytes, sha256, state, media_object_id, kind, duration_ms)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

function localMediaParams(item: LocalDiaryMedia): (string | number | null)[] {
  return [
    item.id,
    item.noteId,
    item.localUri,
    item.mimeType,
    item.sizeBytes,
    item.sha256,
    item.state,
    item.mediaObjectId,
    item.kind ?? null,
    item.durationMs ?? null,
  ];
}

/** Inserts a newly staged local attachment row into diary_media_local. */
export async function insertLocalDiaryMedia(
  item: LocalDiaryMedia,
  studyId?: string,
): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync(INSERT_LOCAL_MEDIA_SQL, localMediaParams(item));
  if (studyId) {
    notifyDiary(studyId);
  }
}

/** Deletes a single row from diary_media_local and returns it for optional file cleanup. */
export async function deleteLocalDiaryMediaRow(
  id: string,
  studyId?: string,
): Promise<LocalDiaryMedia | null> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<LocalMediaRow>(
    'SELECT * FROM diary_media_local WHERE id = ?',
    [id],
  );
  if (!row) {
    return null;
  }
  await db.runAsync('DELETE FROM diary_media_local WHERE id = ?', [id]);
  if (studyId) {
    notifyDiary(studyId);
  }
  return toLocalMedia(row);
}

/** Marks an existing local note dirty (used after attaching or removing local media). */
export async function touchLocalNoteDirty(
  noteId: string,
  updatedByName?: string | null,
): Promise<void> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<NoteRow>(
    'SELECT * FROM diary_notes WHERE id = ?',
    [noteId],
  );
  if (!row) {
    return;
  }
  const existing = toLocalNote(row);
  const nextBase = nextBaseVersionForEdit(existing);
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE diary_notes
     SET dirty = 1, updated_at = ?, updated_by_name = ?, base_version = ?, last_error = NULL
     WHERE id = ?`,
    [now, updatedByName ?? existing.updatedByName, nextBase, noteId],
  );
  notifyDiary(existing.studyId);
}

/** Removes a synced server attachment reference from a local note, drops any local cache row, and marks the note dirty. */
export async function removeServerMediaFromLocalNote(
  noteId: string,
  mediaId: string,
  updatedByName?: string | null,
): Promise<string[]> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<NoteRow>(
    'SELECT * FROM diary_notes WHERE id = ?',
    [noteId],
  );
  if (!row) {
    return [];
  }
  const existing = toLocalNote(row);
  const nextMedia = existing.media.filter((item) => item.id !== mediaId);
  const nextBase = nextBaseVersionForEdit(existing);
  const now = new Date().toISOString();
  const cachedRows = await db.getAllAsync<{ local_uri: string }>(
    'SELECT local_uri FROM diary_media_local WHERE note_id = ? AND media_object_id = ?',
    [noteId, mediaId],
  );
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `UPDATE diary_notes
       SET media = ?, dirty = 1, updated_at = ?, updated_by_name = ?, base_version = ?,
           last_error = NULL
       WHERE id = ?`,
      [JSON.stringify(nextMedia), now, updatedByName ?? existing.updatedByName, nextBase, noteId],
    );
    await db.runAsync(
      'DELETE FROM diary_media_local WHERE note_id = ? AND media_object_id = ?',
      [noteId, mediaId],
    );
  });
  notifyDiary(existing.studyId);
  return cachedRows.map((item) => item.local_uri);
}

/** Updates a note's marks JSON (used to backfill uploaded audio media_id before pushing). */
export async function updateLocalNoteMarks(
  noteId: string,
  marks: DiaryMark[],
  studyId?: string,
): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync('UPDATE diary_notes SET marks = ? WHERE id = ?', [
    JSON.stringify(marks),
    noteId,
  ]);
  if (studyId) {
    notifyDiary(studyId);
  }
}

/** Persists reordered positions for existing tabs inside one transaction. */
export async function reorderLocalTabs(
  studyId: string,
  orderedTabIds: readonly string[],
): Promise<void> {
  const db = await queueDatabase();
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    for (let position = 0; position < orderedTabIds.length; position += 1) {
      const tabId = orderedTabIds[position];
      const row = await db.getFirstAsync<TabRow>(
        'SELECT * FROM diary_tabs WHERE id = ? AND study_id = ?',
        [tabId, studyId],
      );
      if (!row) {
        continue;
      }
      const existing = toLocalTab(row);
      if (existing.position === position) {
        continue;
      }
      const updated: LocalDiaryTab = {
        ...existing,
        position,
        updatedAt: now,
        dirty: true,
        baseVersion: nextBaseVersionForEdit(existing),
      };
      await db.runAsync(UPSERT_TAB_SQL, tabParams(updated));
    }
  });
  notifyDiary(studyId);
}

/** Deletes all cached SQLite diary data for a study (used on unpair) and returns local file URIs. */
export async function clearStudyDiaryData(studyId: string): Promise<string[]> {
  const db = await queueDatabase();
  const mediaRows = await db.getAllAsync<{ local_uri: string }>(
    `SELECT m.local_uri
     FROM diary_media_local m
     INNER JOIN diary_notes n ON n.id = m.note_id
     WHERE n.study_id = ?`,
    [studyId],
  );
  const uris = mediaRows.map((row) => row.local_uri);

  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `DELETE FROM diary_media_local
       WHERE note_id IN (SELECT id FROM diary_notes WHERE study_id = ?)`,
      [studyId],
    );
    await db.runAsync('DELETE FROM diary_notes WHERE study_id = ?', [studyId]);
    await db.runAsync('DELETE FROM diary_tabs WHERE study_id = ?', [studyId]);
    await db.runAsync('DELETE FROM diary_sync_state WHERE study_id = ?', [studyId]);
  });
  notifyDiary(studyId);
  return uris;
}

/** Removes staged local attachment rows for a note after server acknowledgment. */
export async function clearLocalMediaForNote(noteId: string): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync('DELETE FROM diary_media_local WHERE note_id = ?', [noteId]);
}

/** Persists a server-returned tab as clean (dirty=0, base_version=tab.version). */
export async function applySyncedTab(remote: DiaryTabRemote): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync(UPSERT_TAB_SQL, tabParams(remoteTabToLocal(remote)));
  notifyDiary(remote.study_id);
}

async function pruneOrphanedUploadedMedia(
  db: Awaited<ReturnType<typeof queueDatabase>>,
  noteId: string,
  remoteMedia: readonly DiaryMediaItem[],
): Promise<void> {
  const activeIds = new Set(remoteMedia.map((item) => item.id));
  const uploadedRows = await db.getAllAsync<{ id: string; media_object_id: string | null }>(
    "SELECT id, media_object_id FROM diary_media_local WHERE note_id = ? AND state = 'uploaded'",
    [noteId],
  );
  for (const row of uploadedRows) {
    if (!row.media_object_id || !activeIds.has(row.media_object_id)) {
      await db.runAsync('DELETE FROM diary_media_local WHERE id = ?', [row.id]);
    }
  }
}

/**
 * Persists a server-returned note after PUT while preserving any newer concurrent local edit
 * saved while the request was in flight. Returns `{ requeue: true }` if a follow-up push is needed.
 */
export async function applySyncedNote(
  remote: DiaryNoteRemote,
  pushedUpdatedAt?: string,
): Promise<{ requeue: boolean }> {
  const db = await queueDatabase();
  let requeue = false;
  await db.withTransactionAsync(async () => {
    const existingRow = pushedUpdatedAt
      ? await db.getFirstAsync<NoteRow>('SELECT * FROM diary_notes WHERE id = ?', [remote.id])
      : null;
    const existing = existingRow ? toLocalNote(existingRow) : null;
    const reconciled = pushedUpdatedAt
      ? reconcilePushedNote(existing, pushedUpdatedAt, remote)
      : { row: remoteNoteToLocal(remote), requeue: false };
    requeue = reconciled.requeue;
    await db.runAsync(UPSERT_NOTE_SQL, noteParams(reconciled.row));
    if (!requeue) {
      await pruneOrphanedUploadedMedia(db, remote.id, remote.media ?? []);
    }
  });
  notifyDiary(remote.study_id);
  return { requeue };
}

/** Drops a local tab row (used on 410 diary_deleted or completed server delete). */
export async function dropLocalTab(tabId: string, studyId?: string): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync('DELETE FROM diary_tabs WHERE id = ?', [tabId]);
  notifyDiary(studyId);
}

/** Drops a local note row and its staged media rows (used on 410 diary_deleted or completed delete). */
export async function dropLocalNote(noteId: string, studyId?: string): Promise<void> {
  const db = await queueDatabase();
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM diary_media_local WHERE note_id = ?', [noteId]);
    await db.runAsync('DELETE FROM diary_notes WHERE id = ?', [noteId]);
  });
  notifyDiary(studyId);
}

/** Clears pending_delete on a tab when the server rejects deletion with 409 tab_not_empty. */
export async function restoreTabFromFailedDelete(tabId: string, studyId: string): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync(
    'UPDATE diary_tabs SET dirty = 0, pending_delete = 0, deleted_at = NULL WHERE id = ?',
    [tabId],
  );
  notifyDiary(studyId);
}

const DIARY_MEDIA_DIRECTORY = 'fieldnote-diary';

async function copyPlannedMediaFiles(copies: PlannedMediaCopy[]): Promise<void> {
  if (copies.length === 0) {
    return;
  }
  try {
    const folder = new Directory(Paths.document, DIARY_MEDIA_DIRECTORY);
    if (!folder.exists) {
      folder.create({ intermediates: true, idempotent: true });
    }
    for (const item of copies) {
      const source = new File(item.source.localUri);
      if (!source.exists) {
        continue;
      }
      try {
        const extension = source.extension.length > 0 ? source.extension : '';
        const target = new File(folder, `${item.row.noteId}-${item.row.id}${extension}`);
        await source.copy(target);
        if (target.exists) {
          item.row.localUri = target.uri;
        }
      } catch {
        // Keep pointing at the original file if copying fails.
      }
    }
  } catch {
    // Directory setup failures leave rows pointing at the original local files.
  }
}

/**
 * Resolves a 409 diary_conflict by keeping the server copy at `localNote.id` and saving the
 * researcher's unsent local text as a new dirty note titled "<title> (cópia em conflito)".
 * Staged attachments are copied to the new note id so they can be uploaded under its prefix.
 */
export async function resolveNoteConflict(
  localNote: LocalDiaryNote,
  serverNote: DiaryNoteRemote,
  conflictNoteId: string,
  nowIso: string,
  currentUser?: { id: string; name: string } | null,
  fallbackOwnTabId?: string,
): Promise<void> {
  const db = await queueDatabase();
  const stagedMedia = await listLocalMediaForNote(localNote.id);
  const plan = planConflictCopy(
    localNote,
    serverNote,
    stagedMedia,
    conflictNoteId,
    nowIso,
    () => Crypto.randomUUID(),
    currentUser,
    fallbackOwnTabId,
  );
  await copyPlannedMediaFiles(plan.mediaCopies);

  await db.withTransactionAsync(async () => {
    await db.runAsync(UPSERT_NOTE_SQL, noteParams(plan.serverNote));
    await db.runAsync('DELETE FROM diary_media_local WHERE note_id = ?', [localNote.id]);
    for (const item of plan.mediaCopies) {
      await db.runAsync(INSERT_LOCAL_MEDIA_SQL, localMediaParams(item.row));
    }
    await db.runAsync(UPSERT_NOTE_SQL, noteParams(plan.copy));
  });
  notifyDiary(localNote.studyId);
}

/**
 * Replaces an unsent local note that the server reports as deleted (410 diary_deleted) with a
 * new dirty "(cópia recuperada)" note, keeping its text, marks and staged attachments.
 */
export async function recoverDeletedNote(
  localNote: LocalDiaryNote,
  recoveredNoteId: string,
  nowIso: string,
  currentUser?: { id: string; name: string } | null,
  fallbackOwnTabId?: string,
): Promise<void> {
  const db = await queueDatabase();
  const stagedMedia = await listLocalMediaForNote(localNote.id);
  const plan = planRecoveredNote(
    localNote,
    stagedMedia,
    recoveredNoteId,
    nowIso,
    () => Crypto.randomUUID(),
    currentUser,
    fallbackOwnTabId,
  );
  await copyPlannedMediaFiles(plan.mediaCopies);

  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM diary_media_local WHERE note_id = ?', [localNote.id]);
    await db.runAsync('DELETE FROM diary_notes WHERE id = ?', [localNote.id]);
    for (const item of plan.mediaCopies) {
      await db.runAsync(INSERT_LOCAL_MEDIA_SQL, localMediaParams(item.row));
    }
    await db.runAsync(UPSERT_NOTE_SQL, noteParams(plan.copy));
  });
  notifyDiary(localNote.studyId);
}

/** Applies a planned server delta (tabs, notes, deletes, cursor, last_synced_at) atomically. */
export async function applyServerDelta(
  studyId: string,
  plan: MergeDeltaPlan,
  syncedAtIso: string,
): Promise<void> {
  const db = await queueDatabase();
  await db.withTransactionAsync(async () => {
    for (const tabId of plan.deleteTabIds) {
      await db.runAsync('DELETE FROM diary_tabs WHERE id = ? AND dirty = 0', [tabId]);
    }
    for (const noteId of plan.deleteNoteIds) {
      const current = await db.getFirstAsync<{ dirty: number }>(
        'SELECT dirty FROM diary_notes WHERE id = ?',
        [noteId],
      );
      if (current && current.dirty === 1) {
        continue;
      }
      await db.runAsync('DELETE FROM diary_media_local WHERE note_id = ?', [noteId]);
      await db.runAsync('DELETE FROM diary_notes WHERE id = ? AND dirty = 0', [noteId]);
    }
    for (const tab of plan.upsertTabs) {
      const current = await db.getFirstAsync<{ dirty: number; version: number }>(
        'SELECT dirty, version FROM diary_tabs WHERE id = ?',
        [tab.id],
      );
      if (current && (current.dirty === 1 || current.version > tab.version)) {
        continue;
      }
      await db.runAsync(UPSERT_TAB_SQL, tabParams(tab));
    }
    for (const note of plan.upsertNotes) {
      const current = await db.getFirstAsync<{ dirty: number; version: number }>(
        'SELECT dirty, version FROM diary_notes WHERE id = ?',
        [note.id],
      );
      if (current && (current.dirty === 1 || current.version > note.version)) {
        continue;
      }
      await db.runAsync(UPSERT_NOTE_SQL, noteParams(note));
      await pruneOrphanedUploadedMedia(db, note.id, note.media);
    }
    await db.runAsync(
      `INSERT INTO diary_sync_state (study_id, cursor, last_synced_at)
       VALUES (?, ?, ?)
       ON CONFLICT(study_id) DO UPDATE SET
         cursor = excluded.cursor,
         last_synced_at = excluded.last_synced_at`,
      [studyId, plan.nextCursor, syncedAtIso],
    );
  });
  notifyDiary(studyId);
}
