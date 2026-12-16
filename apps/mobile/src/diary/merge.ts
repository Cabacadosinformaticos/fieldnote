// Pure merge, conflict-copy, and cursor resolution logic for team diary sync.
// Kept free of React Native and SQLite imports so node:test can import and test it directly.

import type {
  DiaryChangesRemote,
  DiaryNoteRemote,
  DiaryTabRemote,
  LocalDiaryNote,
  LocalDiaryTab,
} from './types.ts';

const MAX_TITLE_LENGTH = 200;
const CONFLICT_SUFFIX = ' (cópia em conflito)';

export type MergeDecision<T> =
  | { action: 'upsert'; row: T }
  | { action: 'delete'; id: string }
  | { action: 'keep_local' }
  | { action: 'noop' };

export type MergeDeltaPlan = {
  upsertTabs: LocalDiaryTab[];
  deleteTabIds: string[];
  upsertNotes: LocalDiaryNote[];
  deleteNoteIds: string[];
  nextCursor: string | null;
};

/** Converts a server DiaryTabOut into a clean local tab row. */
export function remoteTabToLocal(remote: DiaryTabRemote): LocalDiaryTab {
  return {
    id: remote.id,
    studyId: remote.study_id,
    ownerUserId: remote.owner_user_id,
    ownerName: remote.owner_name,
    name: remote.name,
    position: remote.position,
    version: remote.version,
    deletedAt: remote.deleted_at,
    updatedAt: remote.updated_at,
    dirty: false,
    pendingDelete: false,
    baseVersion: remote.version,
  };
}

/** Converts a server DiaryNoteOut into a clean local note row. */
export function remoteNoteToLocal(remote: DiaryNoteRemote): LocalDiaryNote {
  return {
    id: remote.id,
    studyId: remote.study_id,
    tabId: remote.tab_id,
    authorUserId: remote.author_user_id,
    authorName: remote.author_name,
    kind: remote.kind,
    title: remote.title,
    body: remote.body,
    takenAt: remote.taken_at,
    latitude: remote.latitude,
    longitude: remote.longitude,
    accuracyM: remote.accuracy_m,
    weather: remote.weather,
    marks: remote.marks ?? [],
    media: remote.media ?? [],
    version: remote.version,
    updatedAt: remote.updated_at,
    updatedByName: remote.updated_by_name,
    deletedAt: remote.deleted_at,
    dirty: false,
    pendingDelete: false,
    baseVersion: remote.version,
  };
}

/**
 * Computes the base_version to persist when editing or creating a local row:
 * - New row (not yet synced): null
 * - Already dirty row: preserves the baseVersion it started from
 * - Clean synced row: captures its current server version
 */
export function nextBaseVersionForEdit(
  existing: { dirty: boolean; version: number; baseVersion: number | null } | null,
): number | null {
  if (!existing) {
    return null;
  }
  return existing.dirty ? existing.baseVersion : existing.version;
}

// Shared merge policy: never overwrite unsent local work (dirty === true);
// soft-deleted rows remove clean local rows; clean rows accept server versions >= local version
// (or > baseVersion), ignoring stale out-of-order snapshots from the 120s overlap window.
function decideVersionedMerge<
  TLocal extends { dirty: boolean; version: number; baseVersion: number | null },
  TRemote extends { id: string; version: number; deleted_at: string | null },
>(
  local: TLocal | null,
  remote: TRemote,
  toLocal: (item: TRemote) => TLocal,
): MergeDecision<TLocal> {
  if (local?.dirty) {
    return { action: 'keep_local' };
  }

  if (remote.deleted_at !== null) {
    return local ? { action: 'delete', id: remote.id } : { action: 'noop' };
  }

  if (!local) {
    return { action: 'upsert', row: toLocal(remote) };
  }

  // Because the sync cursor overlaps by 120 seconds, ignore snapshots older than what we already hold.
  if (local.baseVersion !== null && remote.version < local.baseVersion) {
    return { action: 'keep_local' };
  }
  if (remote.version < local.version) {
    return { action: 'keep_local' };
  }

  return { action: 'upsert', row: toLocal(remote) };
}

/** Resolves how a single server tab from /diary/changes merges with the local tab row. */
export function mergeTabFromServer(
  local: LocalDiaryTab | null,
  remote: DiaryTabRemote,
): MergeDecision<LocalDiaryTab> {
  return decideVersionedMerge(local, remote, remoteTabToLocal);
}

/** Resolves how a single server note from /diary/changes merges with the local note row. */
export function mergeNoteFromServer(
  local: LocalDiaryNote | null,
  remote: DiaryNoteRemote,
): MergeDecision<LocalDiaryNote> {
  return decideVersionedMerge(local, remote, remoteNoteToLocal);
}

/**
 * Reconciles a PUT /diary/notes response against the latest SQLite row.
 * If the note was edited again locally while the upload/PUT was in flight, keeps the newer
 * local fields (e.g. loaded weather or text) dirty and advances baseVersion so the follow-up pass pushes cleanly.
 */
export function reconcilePushedNote(
  currentLocal: LocalDiaryNote | null,
  pushedUpdatedAt: string,
  remote: DiaryNoteRemote,
): { row: LocalDiaryNote; requeue: boolean } {
  const cleanRemote = remoteNoteToLocal(remote);
  if (
    currentLocal &&
    currentLocal.dirty &&
    currentLocal.updatedAt !== pushedUpdatedAt
  ) {
    return {
      row: {
        ...currentLocal,
        version: remote.version,
        baseVersion: remote.version,
      },
      requeue: true,
    };
  }
  return { row: cleanRemote, requeue: false };
}

/** Picks the next sync cursor, keeping the previous cursor if the server returned an empty value. */
export function resolveNextCursor(
  previousCursor: string | null,
  serverCursor: string | null | undefined,
): string | null {
  if (typeof serverCursor === 'string' && serverCursor.trim().length > 0) {
    return serverCursor;
  }
  return previousCursor;
}

/** Plans all tab and note upserts/deletes and cursor update for a /diary/changes response. */
export function planServerMerge(
  localTabsById: ReadonlyMap<string, LocalDiaryTab>,
  localNotesById: ReadonlyMap<string, LocalDiaryNote>,
  changes: DiaryChangesRemote,
  previousCursor: string | null,
): MergeDeltaPlan {
  const upsertTabs: LocalDiaryTab[] = [];
  const deleteTabIds: string[] = [];

  for (const remoteTab of changes.tabs) {
    const decision = mergeTabFromServer(localTabsById.get(remoteTab.id) ?? null, remoteTab);
    if (decision.action === 'upsert') {
      upsertTabs.push(decision.row);
    } else if (decision.action === 'delete') {
      deleteTabIds.push(decision.id);
    }
  }

  const upsertNotes: LocalDiaryNote[] = [];
  const deleteNoteIds: string[] = [];

  for (const remoteNote of changes.notes) {
    const decision = mergeNoteFromServer(localNotesById.get(remoteNote.id) ?? null, remoteNote);
    if (decision.action === 'upsert') {
      upsertNotes.push(decision.row);
    } else if (decision.action === 'delete') {
      deleteNoteIds.push(decision.id);
    }
  }

  return {
    upsertTabs,
    deleteTabIds,
    upsertNotes,
    deleteNoteIds,
    nextCursor: resolveNextCursor(previousCursor, changes.cursor),
  };
}

/** Formats the conflict copy title while respecting the server's 200-character limit. */
export function formatConflictTitle(originalTitle: string): string {
  const trimmed = originalTitle.trim();
  if (!trimmed) {
    return '(cópia em conflito)';
  }
  const maxBaseLength = MAX_TITLE_LENGTH - CONFLICT_SUFFIX.length;
  return `${trimmed.slice(0, maxBaseLength)}${CONFLICT_SUFFIX}`;
}

/**
 * Builds a brand-new dirty note holding the user's unsent local text when PUT receives 409
 * diary_conflict. Media references are cleared because media_object keys are bound to the
 * original note_id prefix on the server.
 */
export function buildConflictCopy(
  localNote: LocalDiaryNote,
  newNoteId: string,
  nowIso: string,
  currentUser?: { id: string; name: string } | null,
  targetTabId?: string,
): LocalDiaryNote {
  return {
    id: newNoteId,
    studyId: localNote.studyId,
    tabId: targetTabId ?? localNote.tabId,
    authorUserId: currentUser?.id ?? localNote.authorUserId,
    authorName: currentUser?.name ?? localNote.authorName,
    kind: localNote.kind,
    title: formatConflictTitle(localNote.title),
    body: localNote.body,
    takenAt: localNote.takenAt,
    latitude: localNote.latitude,
    longitude: localNote.longitude,
    accuracyM: localNote.accuracyM,
    weather: localNote.weather,
    marks: localNote.marks,
    media: [],
    version: 1,
    updatedAt: nowIso,
    updatedByName: currentUser?.name ?? localNote.updatedByName,
    deletedAt: null,
    dirty: true,
    pendingDelete: false,
    baseVersion: null,
  };
}
