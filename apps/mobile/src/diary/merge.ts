// Pure merge, conflict-copy, and cursor resolution logic for team diary sync.
// Kept free of React Native and SQLite imports so node:test can import and test it directly.

import type {
  DiaryChangesRemote,
  DiaryNoteRemote,
  DiaryTabRemote,
  LocalDiaryMedia,
  LocalDiaryNote,
  LocalDiaryTab,
} from './types.ts';

const MAX_TITLE_LENGTH = 200;
const CONFLICT_SUFFIX = ' (cópia em conflito)';
const RECOVERED_SUFFIX = ' (cópia recuperada)';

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

function formatCopyTitle(originalTitle: string, suffix: string): string {
  const trimmed = originalTitle.trim();
  if (!trimmed) {
    return suffix.trim();
  }
  const maxBaseLength = MAX_TITLE_LENGTH - suffix.length;
  return `${trimmed.slice(0, maxBaseLength)}${suffix}`;
}

/** Formats the conflict copy title while respecting the server's 200-character limit. */
export function formatConflictTitle(originalTitle: string): string {
  return formatCopyTitle(originalTitle, CONFLICT_SUFFIX);
}

/** Formats the recovered copy title while respecting the server's 200-character limit. */
export function formatRecoveredTitle(originalTitle: string): string {
  return formatCopyTitle(originalTitle, RECOVERED_SUFFIX);
}

function buildNoteCopy(
  localNote: LocalDiaryNote,
  newNoteId: string,
  nowIso: string,
  title: string,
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
    title,
    body: localNote.body,
    takenAt: localNote.takenAt,
    latitude: localNote.latitude,
    longitude: localNote.longitude,
    accuracyM: localNote.accuracyM,
    weather: localNote.weather,
    // Old media ids belong to the original note's server prefix or are about to be re-uploaded
    // under this copy; clear them so the push backfills marks with the copy's own audio id.
    marks: localNote.marks.map((mark) => ({ ...mark, media_id: null })),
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

/**
 * Builds a brand-new dirty note holding the user's unsent local text when PUT receives 409
 * diary_conflict. Server media references are cleared because media_object keys are bound to
 * the original note_id prefix; staged local attachments are re-staged by planConflictCopy.
 */
export function buildConflictCopy(
  localNote: LocalDiaryNote,
  newNoteId: string,
  nowIso: string,
  currentUser?: { id: string; name: string } | null,
  targetTabId?: string,
): LocalDiaryNote {
  return buildNoteCopy(
    localNote,
    newNoteId,
    nowIso,
    formatConflictTitle(localNote.title),
    currentUser,
    targetTabId,
  );
}

/** Builds the "(cópia recuperada)" note preserved when the server reports 410 diary_deleted. */
export function buildRecoveredCopy(
  localNote: LocalDiaryNote,
  newNoteId: string,
  nowIso: string,
  currentUser?: { id: string; name: string } | null,
  targetTabId?: string,
): LocalDiaryNote {
  return buildNoteCopy(
    localNote,
    newNoteId,
    nowIso,
    formatRecoveredTitle(localNote.title),
    currentUser,
    targetTabId,
  );
}

export type PlannedMediaCopy = {
  source: LocalDiaryMedia;
  row: LocalDiaryMedia;
};

function planMediaCopiesForNote(
  newNoteId: string,
  stagedMedia: readonly LocalDiaryMedia[],
  newMediaId: (media: LocalDiaryMedia, index: number) => string,
): PlannedMediaCopy[] {
  return stagedMedia.map((source, index) => ({
    source,
    row: {
      id: newMediaId(source, index),
      noteId: newNoteId,
      localUri: source.localUri,
      mimeType: source.mimeType,
      sizeBytes: source.sizeBytes,
      sha256: source.sha256,
      state: 'local',
      mediaObjectId: null,
      kind: source.kind ?? null,
      ...(source.durationMs != null ? { durationMs: source.durationMs } : {}),
    },
  }));
}

export type ConflictCopyPlan = {
  serverNote: LocalDiaryNote;
  copy: LocalDiaryNote;
  mediaCopies: PlannedMediaCopy[];
};

/** Plans the clean server note plus a conflict copy that keeps re-staged local attachments. */
export function planConflictCopy(
  localNote: LocalDiaryNote,
  serverNote: DiaryNoteRemote,
  stagedMedia: readonly LocalDiaryMedia[],
  newNoteId: string,
  nowIso: string,
  newMediaId: (media: LocalDiaryMedia, index: number) => string,
  currentUser?: { id: string; name: string } | null,
  targetTabId?: string,
): ConflictCopyPlan {
  return {
    serverNote: remoteNoteToLocal(serverNote),
    copy: buildConflictCopy(localNote, newNoteId, nowIso, currentUser, targetTabId),
    mediaCopies: planMediaCopiesForNote(newNoteId, stagedMedia, newMediaId),
  };
}

export type RecoveredNotePlan = {
  copy: LocalDiaryNote;
  mediaCopies: PlannedMediaCopy[];
};

/** Plans the "(cópia recuperada)" note that replaces an unsent edit deleted on the server. */
export function planRecoveredNote(
  localNote: LocalDiaryNote,
  stagedMedia: readonly LocalDiaryMedia[],
  newNoteId: string,
  nowIso: string,
  newMediaId: (media: LocalDiaryMedia, index: number) => string,
  currentUser?: { id: string; name: string } | null,
  targetTabId?: string,
): RecoveredNotePlan {
  return {
    copy: buildRecoveredCopy(localNote, newNoteId, nowIso, currentUser, targetTabId),
    mediaCopies: planMediaCopiesForNote(newNoteId, stagedMedia, newMediaId),
  };
}

export type DiaryFailureClassification =
  | { action: 'ok' }
  | { action: 'transient' }
  | { action: 'disconnected' }
  | { action: 'study_closed' }
  | { action: 'conflict' }
  | { action: 'deleted' }
  | { action: 'failed'; code: string };

/**
 * Classifies an API response for diary push requests:
 * - transient: network/5xx/408/429; abort the pass and retry later.
 * - disconnected/study_closed/conflict/deleted: special sync outcomes.
 * - failed: permanent 4xx item error; store the code and do not retry until edited or retried.
 */
export function classifyDiaryResponse(
  status: number | undefined,
  code: string | null,
): DiaryFailureClassification {
  if (status === undefined) {
    return { action: 'transient' };
  }
  if (status >= 200 && status < 300) {
    return { action: 'ok' };
  }
  if (status === 401) {
    return { action: 'disconnected' };
  }
  if (code === 'study_closed') {
    return { action: 'study_closed' };
  }
  if (code === 'diary_deleted' || status === 410) {
    return { action: 'deleted' };
  }
  if (status === 409 && code === 'diary_conflict') {
    return { action: 'conflict' };
  }
  if (status === 408 || status === 429 || status >= 500) {
    return { action: 'transient' };
  }
  if (status >= 400 && status < 500) {
    return { action: 'failed', code: code ?? `http_${status}` };
  }
  return { action: 'transient' };
}

/** Classifies an upload-url 4xx/5xx response; a 2xx without a ticket is treated as transient. */
export function classifyDiaryUploadUrlFailure(
  status: number | undefined,
  code: string | null,
): DiaryFailureClassification {
  if (status !== undefined && status >= 200 && status < 300) {
    return { action: 'transient' };
  }
  const classification = classifyDiaryResponse(status, code);
  if (classification.action === 'conflict' || classification.action === 'deleted') {
    return { action: 'failed', code: code ?? 'upload_rejected' };
  }
  return classification;
}

export type DiaryUploadStatusClassification =
  | { action: 'ok' }
  | { action: 'transient' }
  | { action: 'failed'; code: string };

/** Classifies the HTTP status returned by the presigned media upload PUT/POST. */
export function classifyDiaryUploadStatus(
  status: number | undefined,
): DiaryUploadStatusClassification {
  if (status === undefined) {
    return { action: 'transient' };
  }
  if (status >= 200 && status < 300) {
    return { action: 'ok' };
  }
  if (status === 408 || status === 429 || status >= 500) {
    return { action: 'transient' };
  }
  // A presigned URL can return 401/403 after it expires or with clock drift; request a fresh one.
  if (status === 401 || status === 403) {
    return { action: 'transient' };
  }
  if (status >= 400 && status < 500) {
    return { action: 'failed', code: `upload_http_${status}` };
  }
  return { action: 'transient' };
}
