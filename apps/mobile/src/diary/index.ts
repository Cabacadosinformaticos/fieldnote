// Public entrypoint for the offline team field diary repository, sync engine, and React hooks.

export {
  addMark,
  assignMarksMediaId,
  createMark,
  defaultConversationTitle,
  formatMarkOffset,
  removeMark,
  sortMarks,
  updateMarkText,
} from './conversation';
export { TEAM_FEATURES } from './features';
export { useDiary, type UseDiaryResult } from './hooks';
export {
  DiaryMediaError,
  discardDiaryMediaFile,
  formatDiaryBytes,
  mimeTypeForDiaryUri,
  removeLocalDiaryMedia,
  removeServerDiaryMedia,
  stageDiaryMedia,
  type DiaryMediaErrorCode,
  type StageDiaryMediaInput,
} from './media';
export {
  clearStudyDiaryData,
  countDirtyChangesByStudy,
  ensureDefaultLocalTab,
  getLocalNote,
  listLocalMediaForNote,
  listStudyNotes,
  listStudyTabs,
  listSyncStates,
  markLocalNoteDeleted,
  markLocalTabDeleted,
  reorderLocalTabs,
  saveLocalNote,
  saveLocalTab,
  subscribeDiary,
  type SaveLocalNoteInput,
  type SaveLocalTabInput,
} from './repo';
export { formatDiaryWeather } from './weather';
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
