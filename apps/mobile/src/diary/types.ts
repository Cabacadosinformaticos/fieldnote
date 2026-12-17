// Pure TypeScript models for the local team diary store, sync deltas, and merge decisions.
// Kept free of React Native and Expo imports so merge logic can be unit tested directly in Node.

import type { components } from '../api/schema.ts';

export type DiaryMark = components['schemas']['DiaryMark'];

export type DiaryMediaStatus = components['schemas']['MediaStatus'];

export type DiaryMediaItem = components['schemas']['DiaryMediaOut'];

export type DiaryTabRemote = Omit<components['schemas']['DiaryTabOut'], 'created_at'> & {
  created_at?: string;
};

export type DiaryNoteRemote = Omit<
  components['schemas']['DiaryNoteOut'],
  'created_at' | 'updated_by_user_id' | 'media'
> & {
  created_at?: string;
  updated_by_user_id?: string | null;
  media?: DiaryMediaItem[];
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

export type DiaryAttachmentKind = 'photo' | 'video' | 'audio' | 'drawing';

export type LocalDiaryMedia = {
  id: string;
  noteId: string;
  localUri: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  state: 'local' | 'uploaded';
  mediaObjectId: string | null;
  kind?: DiaryAttachmentKind | null;
  /** Recording duration stored locally with the media row (used by conversation cards). */
  durationMs?: number | null;
};

export type DiarySyncState = {
  studyId: string;
  cursor: string | null;
  lastSyncedAt: string | null;
};

export type DiarySyncStatus = 'synced' | 'syncing' | 'pending' | 'offline';

export type DiaryScope = 'mine' | 'team';
