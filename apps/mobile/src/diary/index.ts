// Public entrypoint for the offline team field diary repository, sync engine, and React hooks.

export { TEAM_FEATURES } from './features';
export { useDiary, type UseDiaryResult } from './hooks';
export {
  countDirtyChangesByStudy,
  ensureDefaultLocalTab,
  getLocalNote,
  listLocalMediaForNote,
  listStudyNotes,
  listStudyTabs,
  listSyncStates,
  markLocalNoteDeleted,
  markLocalTabDeleted,
  saveLocalNote,
  saveLocalTab,
  subscribeDiary,
  type SaveLocalNoteInput,
  type SaveLocalTabInput,
} from './repo';
export {
  isNetworkOnline,
  isStudySyncing,
  startTeamSync,
  syncAllTeamStudies,
  syncStudy,
  type SyncStudyResult,
} from './sync';
export type {
  DiaryChangesRemote,
  DiaryMark,
  DiaryMediaItem,
  DiaryMediaStatus,
  DiaryNoteRemote,
  DiaryScope,
  DiarySyncState,
  DiarySyncStatus,
  DiaryTabRemote,
  LocalDiaryMedia,
  LocalDiaryNote,
  LocalDiaryTab,
} from './types';
