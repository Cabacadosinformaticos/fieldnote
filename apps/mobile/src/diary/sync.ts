// Offline-first sync engine for team diary tabs, notes, and attachments (single flight per study).

import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import { File, UploadType } from 'expo-file-system';
import { AppState } from 'react-native';

import { teamClient } from '@/api/client';
import { readApiErrorCode } from '@/api/errors';
import { showTopBanner } from '@/components/TopBanner';
import { tt } from '@/i18n/tt';
import { uploadTimeoutMs } from '@/queue/stable';
import { getTeamSession, listTeamSessions, saveTeamSession } from '@/team/session';

import { assignMarksMediaId } from './conversation';
import {
  classifyDiaryResponse,
  classifyDiaryUploadStatus,
  classifyDiaryUploadUrlFailure,
  planServerMerge,
} from './merge';
import {
  applyServerDelta,
  applySyncedNote,
  applySyncedTab,
  dropLocalNote,
  dropLocalTab,
  getSyncState,
  listAllStudyNotesMap,
  listAllStudyTabsMap,
  listDirtyNotes,
  listDirtyTabs,
  listLocalMediaForNote,
  markLocalMediaUploaded,
  markNoteSyncError,
  markTabSyncError,
  recoverDeletedNote,
  resolveNoteConflict,
  restoreTabFromFailedDelete,
  updateLocalNoteMarks,
} from './repo';
import type { DiaryNoteRemote, DiaryTabRemote, LocalDiaryNote } from './types';

export type SyncStudyResult = {
  ok: boolean;
  offline: boolean;
  disconnected: boolean;
  studyClosed: boolean;
};

type ConflictErrorPayload = {
  error?: {
    code?: string;
    details?: {
      current?: unknown;
    };
  };
};

class SyncAbortError extends Error {
  readonly kind: 'network' | 'disconnected' | 'study_closed';

  constructor(kind: 'network' | 'disconnected' | 'study_closed', message?: string) {
    super(message ?? kind);
    this.kind = kind;
  }
}

const activeSyncs = new Map<string, Promise<SyncStudyResult>>();
const rerunRequested = new Set<string>();
const rerunOnOffline = new Set<string>();
const syncingStudies = new Set<string>();
const syncListeners = new Set<(studyId: string) => void>();
const connectivityListeners = new Set<(online: boolean) => void>();

let started = false;
let isOnline = true;

function updateOnlineState(nextOnline: boolean): void {
  if (nextOnline !== isOnline) {
    isOnline = nextOnline;
    for (const listener of connectivityListeners) {
      listener(nextOnline);
    }
  }
}

/** Subscribes to per-study syncing start/stop transitions. */
export function subscribeStudySync(listener: (studyId: string) => void): () => void {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

function notifyStudySync(studyId: string): void {
  for (const listener of syncListeners) {
    listener(studyId);
  }
}

/** Subscribes to connectivity transitions detected by NetInfo. */
export function subscribeConnectivity(listener: (online: boolean) => void): () => void {
  connectivityListeners.add(listener);
  return () => {
    connectivityListeners.delete(listener);
  };
}

/** Returns the latest observed network reachability state. */
export function isNetworkOnline(): boolean {
  return isOnline;
}

/** True while a sync pass is currently running for `studyId`. */
export function isStudySyncing(studyId: string): boolean {
  return syncingStudies.has(studyId);
}

function readConflictCurrent<T>(error: unknown): T | null {
  const details = (error as ConflictErrorPayload | undefined)?.error?.details;
  if (!details || typeof details !== 'object' || !('current' in details)) {
    return null;
  }
  const current = details.current;
  return typeof current === 'object' && current !== null ? (current as T) : null;
}

function uploadMethod(value: string): 'PUT' | 'POST' | 'PATCH' {
  return value === 'POST' || value === 'PATCH' ? value : 'PUT';
}

type TeamClient = ReturnType<typeof teamClient>;

type MediaUploadResult =
  | { ok: true; mediaIds: string[] }
  | { ok: false; errorCode: string };

// Uploads any staged local attachments for a note before its PUT request sends `media_ids`.
// Per-item failures (missing file, rejected upload-url/upload) return `{ ok: false }` so the
// push loop can mark just this note and continue; network failures still abort the pass.
async function uploadPendingMediaForNote(
  client: TeamClient,
  note: LocalDiaryNote,
): Promise<MediaUploadResult> {
  const localMedia = await listLocalMediaForNote(note.id);
  const uploadedIds: string[] = [];

  for (const item of localMedia) {
    if (item.state === 'uploaded' && item.mediaObjectId) {
      uploadedIds.push(item.mediaObjectId);
      continue;
    }

    const file = new File(item.localUri);
    if (!file.exists) {
      return { ok: false, errorCode: 'media_missing' };
    }

    let ticket;
    try {
      const result = await client.POST('/api/v1/team/diary/media/upload-url', {
        body: {
          note_id: note.id,
          mime_type: item.mimeType,
          size_bytes: item.sizeBytes,
          sha256: item.sha256,
        },
      });
      if (result.data) {
        ticket = result.data;
      } else {
        const classification = classifyDiaryUploadUrlFailure(
          result.response?.status,
          readApiErrorCode(result.error),
        );
        if (classification.action === 'failed') {
          return { ok: false, errorCode: classification.code };
        }
        if (classification.action === 'disconnected') {
          throw new SyncAbortError('disconnected');
        }
        if (classification.action === 'study_closed') {
          throw new SyncAbortError('study_closed');
        }
        throw new SyncAbortError('network');
      }
    } catch (error) {
      if (error instanceof SyncAbortError) {
        throw error;
      }
      throw new SyncAbortError('network');
    }

    const controller = new AbortController();
    const timeoutMs = uploadTimeoutMs(item.sizeBytes);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new SyncAbortError('network', 'upload_timeout'));
      }, timeoutMs);
    });

    try {
      const uploaded = await Promise.race([
        file.upload(ticket.upload_url, {
          httpMethod: uploadMethod(ticket.method),
          uploadType: UploadType.BINARY_CONTENT,
          headers: ticket.headers,
          mimeType: item.mimeType,
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);
      const uploadClass = classifyDiaryUploadStatus(uploaded.status);
      if (uploadClass.action === 'failed') {
        return { ok: false, errorCode: uploadClass.code };
      }
      if (uploadClass.action === 'transient') {
        throw new SyncAbortError('network', `upload_http_${uploaded.status}`);
      }
    } catch (error) {
      if (error instanceof SyncAbortError) {
        throw error;
      }
      throw new SyncAbortError('network');
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }

    await markLocalMediaUploaded(item.id, ticket.media_object_id);
    uploadedIds.push(ticket.media_object_id);
  }

  const combined = [...note.media.map((media) => media.id), ...uploadedIds];
  return { ok: true, mediaIds: Array.from(new Set(combined)).slice(0, 20) };
}

async function pushStudyChanges(
  client: TeamClient,
  studyId: string,
  currentUser: { id: string; name: string },
): Promise<{ studyClosed: boolean }> {
  let studyClosed = false;

  const dirtyTabs = await listDirtyTabs(studyId);
  const tabUpserts = dirtyTabs.filter((tab) => !tab.pendingDelete);
  const tabDeletes = dirtyTabs.filter((tab) => tab.pendingDelete);

  // 1. Push tab creates/renames before notes so new notes referencing new tabs pass validation.
  for (const tab of tabUpserts) {
    let result;
    try {
      result = await client.PUT('/api/v1/team/diary/tabs/{tab_id}', {
        params: { path: { tab_id: tab.id } },
        body: {
          name: tab.name,
          position: tab.position,
          base_version: tab.baseVersion,
        },
      });
    } catch {
      throw new SyncAbortError('network');
    }

    const classification = classifyDiaryResponse(
      result.response?.status,
      readApiErrorCode(result.error),
    );
    if (classification.action === 'disconnected') {
      throw new SyncAbortError('disconnected');
    }
    if (classification.action === 'ok') {
      if (!result.data) {
        throw new SyncAbortError('network');
      }
      await applySyncedTab(result.data);
      continue;
    }
    if (classification.action === 'study_closed') {
      studyClosed = true;
      break;
    }
    if (classification.action === 'deleted') {
      await dropLocalTab(tab.id, studyId);
      continue;
    }
    if (classification.action === 'conflict') {
      const current = readConflictCurrent<DiaryTabRemote>(result.error);
      if (current) {
        await applySyncedTab(current);
      } else {
        await markTabSyncError(tab.id, 'diary_conflict', studyId);
      }
      continue;
    }
    if (classification.action === 'failed') {
      await markTabSyncError(tab.id, classification.code, studyId);
      continue;
    }
    throw new SyncAbortError('network');
  }

  const dirtyNotes = await listDirtyNotes(studyId);
  const noteUpserts = dirtyNotes.filter((note) => !note.pendingDelete);
  const noteDeletes = dirtyNotes.filter((note) => note.pendingDelete);

  // 2. Push note creates/edits after uploading any pending local attachments.
  if (!studyClosed) {
    const allTabs = await listAllStudyTabsMap(studyId);
    const fallbackOwnTabId = Array.from(allTabs.values()).find(
      (tab) =>
        tab.ownerUserId === currentUser.id &&
        tab.deletedAt === null &&
        !tab.pendingDelete,
    )?.id;

    for (const note of noteUpserts) {
      const mediaUpload = await uploadPendingMediaForNote(client, note);
      if (!mediaUpload.ok) {
        await markNoteSyncError(note.id, mediaUpload.errorCode, studyId);
        continue;
      }
      const mediaIds = mediaUpload.mediaIds;

      // Fill conversation mark media_id as soon as the audio attachment has a server id.
      let marksToSend = note.marks;
      if (marksToSend.some((mark) => !mark.media_id)) {
        const latestLocalMedia = await listLocalMediaForNote(note.id);
        const audioMediaId =
          latestLocalMedia.find(
            (item) => item.mimeType.startsWith('audio/') && item.mediaObjectId,
          )?.mediaObjectId ??
          note.media.find((item) => item.mime_type.startsWith('audio/'))?.id ??
          null;
        if (audioMediaId) {
          marksToSend = assignMarksMediaId(marksToSend, audioMediaId);
          await updateLocalNoteMarks(note.id, marksToSend, studyId);
        }
      }

      let result;
      try {
        result = await client.PUT('/api/v1/team/diary/notes/{note_id}', {
          params: { path: { note_id: note.id } },
          body: {
            tab_id: note.tabId,
            kind: note.kind,
            title: note.title,
            body: note.body,
            taken_at: note.takenAt,
            latitude: note.latitude,
            longitude: note.longitude,
            accuracy_m: note.accuracyM,
            weather: note.weather,
            marks: marksToSend,
            media_ids: mediaIds,
            base_version: note.baseVersion,
          },
        });
      } catch {
        throw new SyncAbortError('network');
      }

      const classification = classifyDiaryResponse(
        result.response?.status,
        readApiErrorCode(result.error),
      );
      if (classification.action === 'disconnected') {
        throw new SyncAbortError('disconnected');
      }
      if (classification.action === 'ok') {
        if (!result.data) {
          throw new SyncAbortError('network');
        }
        const applied = await applySyncedNote(result.data, note.updatedAt);
        if (applied.requeue) {
          rerunRequested.add(studyId);
        }
        continue;
      }
      if (classification.action === 'study_closed') {
        studyClosed = true;
        break;
      }
      if (classification.action === 'deleted') {
        const tabOwner = allTabs.get(note.tabId)?.ownerUserId;
        const recoveredTabId =
          tabOwner === currentUser.id || !fallbackOwnTabId ? note.tabId : fallbackOwnTabId;
        await recoverDeletedNote(
          note,
          Crypto.randomUUID(),
          new Date().toISOString(),
          currentUser,
          recoveredTabId,
        );
        // Push the recovered copy on a follow-up pass right away.
        rerunRequested.add(studyId);
        continue;
      }
      if (classification.action === 'conflict') {
        const current = readConflictCurrent<DiaryNoteRemote>(result.error);
        if (current) {
          const tabOwner = allTabs.get(note.tabId)?.ownerUserId;
          const conflictTabId =
            tabOwner === currentUser.id || !fallbackOwnTabId ? note.tabId : fallbackOwnTabId;
          await resolveNoteConflict(
            note,
            current,
            Crypto.randomUUID(),
            new Date().toISOString(),
            currentUser,
            conflictTabId,
          );
          // Push the newly created conflict copy on a follow-up pass right away.
          rerunRequested.add(studyId);
        } else {
          await markNoteSyncError(note.id, 'diary_conflict', studyId);
        }
        continue;
      }
      if (classification.action === 'failed') {
        await markNoteSyncError(note.id, classification.code, studyId);
        continue;
      }
      throw new SyncAbortError('network');
    }
  }

  // 3. Push note deletes before tab deletes so emptying a tab succeeds on the server.
  if (!studyClosed) {
    for (const note of noteDeletes) {
      let result;
      try {
        result = await client.DELETE('/api/v1/team/diary/notes/{note_id}', {
          params: { path: { note_id: note.id } },
        });
      } catch {
        throw new SyncAbortError('network');
      }

      const status = result.response?.status;
      const code = readApiErrorCode(result.error);
      if (status === 404 || status === 410 || code === 'diary_deleted') {
        await dropLocalNote(note.id, studyId);
        continue;
      }
      const classification = classifyDiaryResponse(status, code);
      if (classification.action === 'disconnected') {
        throw new SyncAbortError('disconnected');
      }
      if (classification.action === 'ok') {
        await dropLocalNote(note.id, studyId);
        continue;
      }
      if (classification.action === 'study_closed') {
        studyClosed = true;
        break;
      }
      if (classification.action === 'failed') {
        await markNoteSyncError(note.id, classification.code, studyId);
        continue;
      }
      throw new SyncAbortError('network');
    }
  }

  // 4. Push tab deletes last.
  if (!studyClosed) {
    for (const tab of tabDeletes) {
      let result;
      try {
        result = await client.DELETE('/api/v1/team/diary/tabs/{tab_id}', {
          params: { path: { tab_id: tab.id } },
        });
      } catch {
        throw new SyncAbortError('network');
      }

      const status = result.response?.status;
      const code = readApiErrorCode(result.error);
      if (status === 404 || status === 410 || code === 'diary_deleted') {
        await dropLocalTab(tab.id, studyId);
        continue;
      }
      if (status === 409 && code === 'tab_not_empty') {
        await restoreTabFromFailedDelete(tab.id, studyId);
        showTopBanner({
          icon: 'folder-outline',
          iconColor: '#9B1C1C',
          iconBackground: '#FDECEC',
          title: tt('tabs.notEmptyTitle'),
          body: tt('tabs.notEmptyError'),
          key: 'diary.tab_not_empty',
        });
        continue;
      }
      const classification = classifyDiaryResponse(status, code);
      if (classification.action === 'disconnected') {
        throw new SyncAbortError('disconnected');
      }
      if (classification.action === 'ok') {
        await dropLocalTab(tab.id, studyId);
        continue;
      }
      if (classification.action === 'study_closed') {
        studyClosed = true;
        break;
      }
      if (classification.action === 'failed' || classification.action === 'conflict') {
        await markTabSyncError(
          tab.id,
          classification.action === 'failed' ? classification.code : 'diary_conflict',
          studyId,
        );
        continue;
      }
      throw new SyncAbortError('network');
    }
  }

  return { studyClosed };
}

// Media URLs in /diary/changes are signed for 10 minutes and an incremental pull only returns
// notes that changed, so older notes kept expired URLs (audio failed with HTTP 400). A full pull
// at least every 8 minutes re-signs every attachment; same-version rows are upserted in the merge.
const FULL_PULL_INTERVAL_MS = 8 * 60 * 1000;
const lastFullPullAt = new Map<string, number>();

async function pullStudyChanges(client: TeamClient, studyId: string): Promise<void> {
  const syncState = await getSyncState(studyId);
  const fullPull =
    !syncState.cursor ||
    Date.now() - (lastFullPullAt.get(studyId) ?? 0) > FULL_PULL_INTERVAL_MS;
  let result;
  try {
    result = await client.GET('/api/v1/team/diary/changes', {
      params: fullPull ? undefined : { query: { since: syncState.cursor as string } },
    });
  } catch {
    throw new SyncAbortError('network');
  }

  const status = result.response?.status;
  const code = readApiErrorCode(result.error);
  if (status === 401 && code === 'invalid_team_token') {
    throw new SyncAbortError('disconnected');
  }
  if (!result.data) {
    throw new SyncAbortError('network');
  }

  const [localTabs, localNotes] = await Promise.all([
    listAllStudyTabsMap(studyId),
    listAllStudyNotesMap(studyId),
  ]);
  const plan = planServerMerge(localTabs, localNotes, result.data, syncState.cursor);
  await applyServerDelta(studyId, plan, new Date().toISOString());
  if (fullPull) {
    lastFullPullAt.set(studyId, Date.now());
  }
}

async function runSingleSyncPass(studyId: string): Promise<SyncStudyResult> {
  const session = await getTeamSession(studyId);
  if (!session) {
    return { ok: false, offline: false, disconnected: true, studyClosed: false };
  }

  const network = await NetInfo.fetch().catch(() => null);
  const connected =
    !network || (Boolean(network.isConnected) && network.isInternetReachable !== false);
  updateOnlineState(connected);
  if (!connected) {
    return { ok: false, offline: true, disconnected: false, studyClosed: false };
  }

  const client = teamClient(session.device_token);

  try {
    const meResult = await client.GET('/api/v1/team/me').catch(() => null);
    if (
      meResult?.response?.status === 401 &&
      readApiErrorCode(meResult.error) === 'invalid_team_token'
    ) {
      throw new SyncAbortError('disconnected');
    }
    if (meResult?.data) {
      const currentMembersJson = JSON.stringify(session.members ?? []);
      const nextMembersJson = JSON.stringify(meResult.data.members);
      if (
        session.study.title !== meResult.data.study.title ||
        session.study.status !== meResult.data.study.status ||
        session.user.name !== meResult.data.user.name ||
        currentMembersJson !== nextMembersJson
      ) {
        await saveTeamSession({
          ...session,
          study: meResult.data.study,
          user: meResult.data.user,
          members: meResult.data.members,
        }).catch(() => undefined);
      }
    }

    let studyClosed = false;
    let pushOffline = false;
    try {
      const pushOutcome = await pushStudyChanges(client, studyId, session.user);
      studyClosed = pushOutcome.studyClosed;
    } catch (error) {
      if (!(error instanceof SyncAbortError)) {
        throw error;
      }
      if (error.kind === 'disconnected') {
        return { ok: false, offline: false, disconnected: true, studyClosed: false };
      }
      if (error.kind === 'study_closed') {
        studyClosed = true;
      } else {
        // A per-note transient failure aborted the push; still run the pull for already
        // accepted server changes and report offline if it also fails.
        pushOffline = true;
      }
    }
    await pullStudyChanges(client, studyId);
    if (pushOffline) {
      return { ok: false, offline: true, disconnected: false, studyClosed };
    }
    return { ok: true, offline: false, disconnected: false, studyClosed };
  } catch (error) {
    if (error instanceof SyncAbortError) {
      if (error.kind === 'disconnected') {
        return { ok: false, offline: false, disconnected: true, studyClosed: false };
      }
      if (error.kind === 'network') {
        return { ok: false, offline: true, disconnected: false, studyClosed: false };
      }
      if (error.kind === 'study_closed') {
        return { ok: false, offline: false, disconnected: false, studyClosed: true };
      }
    }
    return { ok: false, offline: true, disconnected: false, studyClosed: false };
  }
}

async function runSyncLoop(studyId: string): Promise<SyncStudyResult> {
  syncingStudies.add(studyId);
  notifyStudySync(studyId);
  try {
    let outcome = await runSingleSyncPass(studyId);
    while (
      !outcome.disconnected &&
      ((rerunRequested.has(studyId) && !outcome.offline) || rerunOnOffline.has(studyId))
    ) {
      rerunRequested.delete(studyId);
      rerunOnOffline.delete(studyId);
      outcome = await runSingleSyncPass(studyId);
    }
    return outcome;
  } finally {
    rerunRequested.delete(studyId);
    rerunOnOffline.delete(studyId);
    syncingStudies.delete(studyId);
    notifyStudySync(studyId);
  }
}

/**
 * Runs push + pull sync for one paired team study with single-flight coalescing.
 * Concurrent calls share the active promise and trigger at most one follow-up pass.
 */
export function syncStudy(studyId: string): Promise<SyncStudyResult> {
  const existing = activeSyncs.get(studyId);
  if (existing) {
    rerunRequested.add(studyId);
    rerunOnOffline.add(studyId);
    return existing;
  }

  const promise = runSyncLoop(studyId).finally(() => {
    activeSyncs.delete(studyId);
  });
  activeSyncs.set(studyId, promise);
  return promise;
}

/** Syncs every paired team study currently stored on the device. */
export async function syncAllTeamStudies(): Promise<void> {
  const sessions = await listTeamSessions().catch(() => []);
  await Promise.all(sessions.map((session) => syncStudy(session.study.id)));
}

/**
 * Starts the global connectivity and foreground listeners for team diary sync.
 * Safe to call multiple times (mirrors `startQueue()` in src/queue/index.ts).
 */
export function startTeamSync(): void {
  if (started) {
    return;
  }
  started = true;

  void NetInfo.fetch()
    .then((state) => {
      isOnline = Boolean(state.isConnected) && state.isInternetReachable !== false;
      for (const listener of connectivityListeners) {
        listener(isOnline);
      }
    })
    .catch(() => undefined);

  NetInfo.addEventListener((state) => {
    const nextOnline = Boolean(state.isConnected) && state.isInternetReachable !== false;
    updateOnlineState(nextOnline);
    if (nextOnline) {
      void syncAllTeamStudies().catch(() => undefined);
    }
  });

  AppState.addEventListener('change', (nextState) => {
    if (nextState === 'active') {
      void NetInfo.fetch()
        .then((state) => {
          updateOnlineState(
            Boolean(state.isConnected) && state.isInternetReachable !== false,
          );
        })
        .catch(() => undefined)
        .finally(() => {
          void syncAllTeamStudies().catch(() => undefined);
        });
    }
  });
}
