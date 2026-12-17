// Public entrypoint for the offline team field diary repository, sync engine, and React hooks.

export {
  activeMarkIndex,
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
export {
  formatDiaryBytes,
  formatDiaryCoordinates,
  formatDiaryNoteDate,
  formatDiarySyncStatusLabel,
  formatDiarySyncTime,
  formatNotePreview,
  truncateDiaryExcerpt,
} from './format';
export { useDiary, type UseDiaryResult } from './hooks';
export {
  DiaryMediaError,
  discardDiaryMediaFile,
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
  listLocalMediaByStudy,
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
export {
  consumeNoteSavedToast,
  markConversationSavedToast,
  markNoteSavedToast,
  type DiarySavedToast,
  type DiarySavedToastKind,
} from './toast';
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
  DiaryAttachmentKind,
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
