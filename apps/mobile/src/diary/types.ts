// Pure TypeScript models for the local team diary store, sync deltas, and merge decisions.
// Kept free of React Native and Expo imports so merge logic can be unit tested directly in Node.

export type DiaryMark = {
  media_id?: string | null;
  offset_ms: number;
  text: string;
};

export type DiaryMediaStatus = 'pending' | 'uploaded' | 'processed' | 'failed';

export type DiaryMediaItem = {
  id: string;
  mime_type: string;
  size_bytes: number;
  status: DiaryMediaStatus;
  url?: string | null;
  url_expires_at?: string | null;
  thumbnail_url?: string | null;
  position: number;
};

export type DiaryTabRemote = {
  id: string;
  study_id: string;
  owner_user_id: string | null;
  owner_name: string | null;
  name: string;
  position: number;
  version: number;
  created_at?: string;
  updated_at: string;
  deleted_at: string | null;
};

export type DiaryNoteRemote = {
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
  weather: Record<string, unknown> | null;
  marks: DiaryMark[];
  media: DiaryMediaItem[];
  version: number;
  created_at?: string;
  updated_at: string;
  updated_by_user_id?: string | null;
  updated_by_name: string | null;
  deleted_at: string | null;
};

export type DiaryChangesRemote = {
  tabs: DiaryTabRemote[];
  notes: DiaryNoteRemote[];
  cursor: string;
};

export type LocalDiaryTab = {
  id: string;
  studyId: string;
  ownerUserId: string | null;
  ownerName: string | null;
  name: string;
  position: number;
  version: number;
  deletedAt: string | null;
  updatedAt: string;
  dirty: boolean;
  pendingDelete: boolean;
  baseVersion: number | null;
};

export type LocalDiaryNote = {
  id: string;
  studyId: string;
  tabId: string;
  authorUserId: string | null;
  authorName: string | null;
  kind: 'note' | 'conversation';
  title: string;
  body: string;
  takenAt: string;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  weather: Record<string, unknown> | null;
  marks: DiaryMark[];
  media: DiaryMediaItem[];
  version: number;
  updatedAt: string;
  updatedByName: string | null;
  deletedAt: string | null;
  dirty: boolean;
  pendingDelete: boolean;
  baseVersion: number | null;
};

export type LocalDiaryMedia = {
  id: string;
  noteId: string;
  localUri: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  state: 'local' | 'uploaded';
  mediaObjectId: string | null;
};

export type DiarySyncState = {
  studyId: string;
  cursor: string | null;
  lastSyncedAt: string | null;
};

export type DiarySyncStatus = 'synced' | 'syncing' | 'pending' | 'offline';

export type DiaryScope = 'mine' | 'team';
