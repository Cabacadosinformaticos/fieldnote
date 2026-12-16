// Separates a conversation's recording from its generic attachments.
// The recording is the media referenced by the marks (media_id), or the first audio attachment
// when marks have not been backfilled yet.

import type { DiaryMark, DiaryMediaItem, LocalDiaryMedia } from '@/diary';

export type ConversationMediaSplit = {
  recordingServerId: string | null;
  recordingLocalId: string | null;
  recordingUri: string | null;
  genericServerMedia: DiaryMediaItem[];
  genericLocalMedia: LocalDiaryMedia[];
};

/** Splits server/local media into the conversation recording and the remaining "Anexos" items. */
export function splitConversationMedia(
  marks: readonly DiaryMark[],
  serverMedia: readonly DiaryMediaItem[],
  localMedia: readonly LocalDiaryMedia[],
): ConversationMediaSplit {
  const orderedServer = [...serverMedia].sort((a, b) => a.position - b.position);
  const referencedIds = new Set<string>();
  for (const mark of marks) {
    if (mark.media_id) {
      referencedIds.add(mark.media_id);
    }
  }

  let recordingServerId: string | null = null;
  for (const item of orderedServer) {
    if (referencedIds.has(item.id)) {
      recordingServerId = item.id;
      break;
    }
  }
  if (!recordingServerId) {
    const referencedLocal = localMedia.find(
      (item) => item.mediaObjectId !== null && referencedIds.has(item.mediaObjectId),
    );
    if (referencedLocal?.mediaObjectId) {
      recordingServerId = referencedLocal.mediaObjectId;
    }
  }
  if (!recordingServerId) {
    recordingServerId =
      orderedServer.find((item) => item.mime_type.startsWith('audio/'))?.id ?? null;
  }

  let recordingLocal: LocalDiaryMedia | null = null;
  if (recordingServerId) {
    recordingLocal =
      localMedia.find((item) => item.mediaObjectId === recordingServerId) ?? null;
  } else {
    recordingLocal = localMedia.find((item) => item.mimeType.startsWith('audio/')) ?? null;
    if (recordingLocal?.mediaObjectId) {
      recordingServerId = recordingLocal.mediaObjectId;
    }
  }

  const recordingServer = recordingServerId
    ? (orderedServer.find((item) => item.id === recordingServerId) ?? null)
    : null;
  const recordingUri = recordingLocal?.localUri ?? recordingServer?.url ?? null;

  const genericServerMedia = orderedServer.filter(
    (item) => item.id !== recordingServerId,
  );
  const genericLocalMedia = localMedia.filter((item) => {
    if (recordingLocal && item.id === recordingLocal.id) {
      return false;
    }
    if (recordingServerId && item.mediaObjectId === recordingServerId) {
      return false;
    }
    return true;
  });

  return {
    recordingServerId,
    recordingLocalId: recordingLocal?.id ?? null,
    recordingUri,
    genericServerMedia,
    genericLocalMedia,
  };
}
