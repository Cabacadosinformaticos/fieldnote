// React hook subscribing to local diary tabs/notes, dirty counts, and sync status for a study.

import { useCallback, useEffect, useRef, useState } from 'react';

import { tt } from '@/i18n/tt';

import {
  countDirtyChanges,
  getSyncState,
  listLocalMediaCountsByStudy,
  listStudyNotes,
  listStudyTabs,
  subscribeDiary,
} from './repo';
import {
  isNetworkOnline,
  isStudySyncing,
  subscribeConnectivity,
  subscribeStudySync,
  syncStudy,
} from './sync';
import type { DiarySyncStatus, LocalDiaryNote, LocalDiaryTab } from './types';

export type UseDiaryResult = {
  tabs: LocalDiaryTab[];
  notes: LocalDiaryNote[];
  localMediaCounts: Record<string, number>;
  dirtyCount: number;
  syncStatus: DiarySyncStatus;
  syncStatusLabel: string;
  lastSyncedAt: string | null;
  loading: boolean;
  refreshing: boolean;
  refresh: () => Promise<void>;
};

function statusLabelFor(status: DiarySyncStatus, dirtyCount: number): string {
  switch (status) {
    case 'syncing':
      return tt('diary.sync.syncing');
    case 'offline':
      return tt('diary.sync.offline');
    case 'pending':
      return dirtyCount === 1
        ? tt('diary.sync.pendingOne')
        : tt('diary.sync.pending', { count: dirtyCount });
    case 'synced':
      return tt('diary.sync.synced');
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
  const [localMediaCounts, setLocalMediaCounts] = useState<Record<string, number>>({});
  const [dirtyCount, setDirtyCount] = useState(0);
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
          setLocalMediaCounts({});
          setDirtyCount(0);
          setLastSyncedAt(null);
          setLoading(false);
        }
        return;
      }

      try {
        const [nextTabs, nextNotes, nextMediaCounts, nextDirty, syncState] =
          await Promise.all([
            listStudyTabs(studyId),
            listStudyNotes(studyId),
            listLocalMediaCountsByStudy(studyId),
            countDirtyChanges(studyId),
            getSyncState(studyId),
          ]);
        if (isMounted() && current === requestId.current) {
          setTabs(nextTabs);
          setNotes(nextNotes);
          setLocalMediaCounts(nextMediaCounts);
          setDirtyCount(nextDirty);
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

  const syncStatus: DiarySyncStatus = syncing
    ? 'syncing'
    : !online
      ? 'offline'
      : dirtyCount > 0
        ? 'pending'
        : 'synced';

  return {
    tabs,
    notes,
    localMediaCounts,
    dirtyCount,
    syncStatus,
    syncStatusLabel: statusLabelFor(syncStatus, dirtyCount),
    lastSyncedAt,
    loading,
    refreshing,
    refresh,
  };
}
