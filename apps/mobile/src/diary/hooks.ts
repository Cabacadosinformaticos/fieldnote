// React hook subscribing to local diary tabs/notes, dirty counts, and sync status for a study.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { team } from '@/i18n/team';

import {
  formatDiarySyncErrorSummary,
  formatDiarySyncStatusLabel,
  type DiarySyncErrorCounts,
  type DiarySyncStatusCopy,
} from './format';
import {
  clearSyncErrors,
  countDirtyChanges,
  getSyncState,
  listLocalMediaByStudy,
  listStudyNotes,
  listStudyTabs,
  listSyncErrors,
  subscribeDiary,
  type DiarySyncErrorItem,
} from './repo';
import {
  isNetworkOnline,
  isStudySyncing,
  subscribeConnectivity,
  subscribeStudySync,
  syncStudy,
} from './sync';
import type {
  DiarySyncStatus,
  LocalDiaryMedia,
  LocalDiaryNote,
  LocalDiaryTab,
} from './types';

export type DiarySyncIssue = DiarySyncErrorItem & { reason: string };

export type UseDiaryResult = {
  tabs: LocalDiaryTab[];
  notes: LocalDiaryNote[];
  localMediaCounts: Record<string, number>;
  localMediaByNote: Record<string, LocalDiaryMedia[]>;
  dirtyCount: number;
  syncStatus: DiarySyncStatus;
  syncStatusLabel: string;
  errorSummary: string | null;
  syncErrors: DiarySyncIssue[];
  retry: () => Promise<void>;
  lastSyncedAt: string | null;
  loading: boolean;
  refreshing: boolean;
  refresh: () => Promise<void>;
};

function syncStatusCopy(): DiarySyncStatusCopy {
  return {
    synced: team['diary.sync.synced'],
    syncing: team['diary.sync.syncing'],
    offline: team['diary.sync.offline'],
    offlinePendingOne: team['diary.sync.offlinePendingOne'],
    offlinePending: team['diary.sync.offlinePending'],
    pendingOne: team['diary.sync.pendingOne'],
    pending: team['diary.sync.pending'],
    errorNoteOne: team['diary.sync.errorNoteOne'],
    errorNotes: team['diary.sync.errorNotes'],
    errorTabOne: team['diary.sync.errorTabOne'],
    errorTabs: team['diary.sync.errorTabs'],
  };
}

function syncErrorReason(code: string): string {
  switch (code) {
    case 'media_missing':
      return team['diary.sync.errorReason.mediaMissing'];
    case 'unsupported_media_type':
      return team['diary.sync.errorReason.unsupportedMedia'];
    case 'media_too_large':
      return team['diary.sync.errorReason.tooLarge'];
    case 'upload_rejected':
      return team['diary.sync.errorReason.uploadRejected'];
    case 'invalid_diary_tab':
    case 'diary_tab_not_found':
      return team['diary.sync.errorReason.tabInvalid'];
    case 'diary_tab_not_owner':
      return team['diary.sync.errorReason.tabNotOwner'];
    case 'http_404':
    case 'diary_note_not_found':
      return team['diary.sync.errorReason.notFound'];
    default:
      return team['diary.sync.errorReason.generic'];
  }
}

/**
 * Loads cached tabs/notes from SQLite, subscribes to local edits, network state, and sync
 * progress, and exposes the localized sync status label ("Sincronizado", "A sincronizar",
 * "N alterações por enviar", "Sem rede").
 */
export function useDiary(studyId: string | undefined): UseDiaryResult {
  const [tabs, setTabs] = useState<LocalDiaryTab[]>([]);
  const [notes, setNotes] = useState<LocalDiaryNote[]>([]);
  const [localMediaByNote, setLocalMediaByNote] = useState<
    Record<string, LocalDiaryMedia[]>
  >({});
  const [dirtyCount, setDirtyCount] = useState(0);
  const [syncErrors, setSyncErrors] = useState<DiarySyncIssue[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(() =>
    studyId ? isStudySyncing(studyId) : false,
  );
  const [online, setOnline] = useState(() => isNetworkOnline());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const requestId = useRef(0);

  const load = useCallback(
    async (isMounted: () => boolean) => {
      const current = ++requestId.current;
      if (!studyId) {
        if (isMounted() && current === requestId.current) {
          setTabs([]);
          setNotes([]);
          setLocalMediaByNote({});
          setDirtyCount(0);
          setSyncErrors([]);
          setLastSyncedAt(null);
          setLoading(false);
        }
        return;
      }

      try {
        const [nextTabs, nextNotes, nextMediaByNote, nextDirty, syncState, nextErrors] =
          await Promise.all([
            listStudyTabs(studyId),
            listStudyNotes(studyId),
            listLocalMediaByStudy(studyId),
            countDirtyChanges(studyId),
            getSyncState(studyId),
            listSyncErrors(studyId),
          ]);
        if (isMounted() && current === requestId.current) {
          setTabs(nextTabs);
          setNotes(nextNotes);
          setLocalMediaByNote(nextMediaByNote);
          setDirtyCount(nextDirty);
          setSyncErrors(
            nextErrors.map((item) => ({
              ...item,
              reason: syncErrorReason(item.errorCode),
            })),
          );
          setLastSyncedAt(syncState.lastSyncedAt);
          setSyncing(isStudySyncing(studyId));
          setOnline(isNetworkOnline());
        }
      } catch {
        // Keep current in-memory view if a transient SQLite read fails.
      } finally {
        if (isMounted() && current === requestId.current) {
          setLoading(false);
        }
      }
    },
    [studyId],
  );

  useEffect(() => {
    let mounted = true;
    const isMounted = () => mounted;

    const unsubscribeDiary = subscribeDiary((changedStudyId) => {
      if (mounted && (!changedStudyId || changedStudyId === studyId)) {
        void load(isMounted);
      }
    });
    const unsubscribeSync = subscribeStudySync((changedStudyId) => {
      if (mounted && changedStudyId === studyId) {
        setSyncing(isStudySyncing(studyId));
      }
    });
    const unsubscribeConn = subscribeConnectivity((nextOnline) => {
      if (mounted) {
        setOnline(nextOnline);
      }
    });

    // Defer initial load one tick so screen transitions settle and React Compiler accepts async setState.
    const initial = setTimeout(() => {
      if (mounted) {
        void load(isMounted);
      }
    }, 0);

    return () => {
      mounted = false;
      clearTimeout(initial);
      unsubscribeDiary();
      unsubscribeSync();
      unsubscribeConn();
    };
  }, [load, studyId]);

  const refresh = useCallback(async () => {
    if (!studyId) {
      return;
    }
    setRefreshing(true);
    try {
      await syncStudy(studyId);
    } finally {
      setRefreshing(false);
    }
  }, [studyId]);

  const retry = useCallback(async () => {
    if (!studyId) {
      return;
    }
    setRefreshing(true);
    try {
      await clearSyncErrors(studyId);
      await syncStudy(studyId);
    } finally {
      setRefreshing(false);
    }
  }, [studyId]);

  const syncStatus: DiarySyncStatus = syncing
    ? 'syncing'
    : !online
      ? 'offline'
      : dirtyCount > 0
        ? 'pending'
        : 'synced';

  const copy = syncStatusCopy();
  const errorCounts: DiarySyncErrorCounts = {
    notes: syncErrors.filter((item) => item.kind === 'note').length,
    tabs: syncErrors.filter((item) => item.kind === 'tab').length,
  };

  const localMediaCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const [noteId, items] of Object.entries(localMediaByNote)) {
      const pending = items.filter((item) => item.state === 'local').length;
      if (pending > 0) {
        counts[noteId] = pending;
      }
    }
    return counts;
  }, [localMediaByNote]);

  return {
    tabs,
    notes,
    localMediaCounts,
    localMediaByNote,
    dirtyCount,
    syncStatus,
    syncStatusLabel: formatDiarySyncStatusLabel(syncStatus, dirtyCount, copy, errorCounts),
    errorSummary: formatDiarySyncErrorSummary(errorCounts, copy),
    syncErrors,
    retry,
    lastSyncedAt,
    loading,
    refreshing,
    refresh,
  };
}
