// SQLite persistence and listener pub/sub for offline outbox entries.
import { File } from 'expo-file-system';

import { queueDatabase } from './database';
import type {
  CaptureType,
  EntryPayload,
  MediaAttachment,
  NewOutboxEntry,
  OutboxEntry,
  OutboxState,
} from './types';

type OutboxRow = {
  id: string;
  study_id: string;
  activity_id: string;
  activity_title: string;
  prompt_id: string | null;
  entry_type: CaptureType;
  recorded_at: string;
  payload: string;
  media: string;
  content_sha256: string;
  state: OutboxState;
  attempts: number;
  last_error: string | null;
  next_attempt_at: string;
  created_at: string;
  sent_at: string | null;
  server_received_at: string | null;
};

const listeners = new Set<() => void>();

/** Tells every mounted screen that the outbox changed. */
export function notifyOutbox(): void {
  for (const listener of listeners) {
    listener();
  }
}

/** Registers a callback invoked after any outbox row changes; returns an unsubscribe function. */
export function subscribeOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Maps a raw SQLite row back to an OutboxEntry, parsing serialized JSON columns.
function toEntry(row: OutboxRow): OutboxEntry {
  return {
    id: row.id,
    studyId: row.study_id,
    activityId: row.activity_id,
    activityTitle: row.activity_title,
    promptId: row.prompt_id,
    entryType: row.entry_type,
    recordedAt: row.recorded_at,
    payload: JSON.parse(row.payload) as EntryPayload,
    media: JSON.parse(row.media) as MediaAttachment[],
    contentSha256: row.content_sha256,
    state: row.state,
    attempts: row.attempts,
    lastError: row.last_error,
    nextAttemptAt: row.next_attempt_at,
    createdAt: row.created_at,
    sentAt: row.sent_at,
    serverReceivedAt: row.server_received_at,
  };
}

/** Inserts a new entry in 'queued' state with attempts=0 and notifies listeners. */
export async function insertOutboxEntry(entry: NewOutboxEntry): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync(
    `INSERT INTO outbox
       (id, study_id, activity_id, activity_title, prompt_id, entry_type, recorded_at,
        payload, media, content_sha256, state, attempts, last_error, next_attempt_at,
        created_at, sent_at, server_received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, NULL, ?, ?, NULL, NULL)`,
    [
      entry.id,
      entry.studyId,
      entry.activityId,
      entry.activityTitle,
      entry.promptId,
      entry.entryType,
      entry.recordedAt,
      JSON.stringify(entry.payload),
      JSON.stringify(entry.media),
      entry.contentSha256,
      entry.createdAt,
      entry.createdAt,
    ],
  );
  notifyOutbox();
}

/** Lists all outbox entries newest-first for the Entries tab. */
export async function listOutboxEntries(): Promise<OutboxEntry[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<OutboxRow>(
    'SELECT * FROM outbox ORDER BY recorded_at DESC',
  );
  return rows.map(toEntry);
}

/** Fetches one outbox entry by id, or null if it was sent and deleted or never existed. */
export async function getOutboxEntry(id: string): Promise<OutboxEntry | null> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<OutboxRow>(
    'SELECT * FROM outbox WHERE id = ?',
    [id],
  );
  return row ? toEntry(row) : null;
}

/**
 * Lists queued entries in FIFO order. Pass `includeBackoff: true` on manual retry or network
 * recovery to send entries whose backoff timer hasn't expired yet.
 */
export async function listPendingEntries(includeBackoff: boolean): Promise<OutboxEntry[]> {
  const db = await queueDatabase();
  const now = new Date().toISOString();
  const rows = includeBackoff
    ? await db.getAllAsync<OutboxRow>(
        `SELECT * FROM outbox
         WHERE state = 'queued'
         ORDER BY created_at ASC`,
      )
    : await db.getAllAsync<OutboxRow>(
        `SELECT * FROM outbox
         WHERE state = 'queued' AND next_attempt_at <= ?
         ORDER BY created_at ASC`,
        [now],
      );
  return rows.map(toEntry);
}

/** Crash recovery: moves entries left in 'sending' when the app was killed back to 'queued' ready for immediate retry. */
export async function resetInterruptedEntries(): Promise<void> {
  const db = await queueDatabase();
  const now = new Date().toISOString();
  // Clear any future backoff timestamp left from an earlier retry so an interrupted send runs right away.
  const result = await db.runAsync(
    "UPDATE outbox SET state = 'queued', next_attempt_at = ? WHERE state = 'sending'",
    [now],
  );
  if (result.changes > 0) {
    notifyOutbox();
  }
}

/** Marks an entry as 'sending' and bumps attempts up front so repeated crashes still count. */
export async function markEntrySending(id: string): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync(
    "UPDATE outbox SET state = 'sending', attempts = attempts + 1 WHERE id = ?",
    [id],
  );
}

/** Marks an entry as 'sent', storing both local send time and the server's received_at. */
export async function markEntrySent(id: string, serverReceivedAt: string): Promise<void> {
  const db = await queueDatabase();
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE outbox
     SET state = 'sent', sent_at = ?, server_received_at = ?, last_error = NULL
     WHERE id = ?`,
    [now, serverReceivedAt, id],
  );
  notifyOutbox();
}

/** Puts an entry back in 'queued' with a new backoff deadline after a transient failure. */
export async function markEntryRetry(
  id: string,
  error: string,
  nextAttemptAt: string,
): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync(
    `UPDATE outbox
     SET state = 'queued', last_error = ?, next_attempt_at = ?
     WHERE id = ?`,
    [error, nextAttemptAt, id],
  );
  notifyOutbox();
}

/** Marks an entry as permanently 'failed' until the participant retries or discards it. */
export async function markEntryFailed(id: string, error: string): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync(
    "UPDATE outbox SET state = 'failed', last_error = ? WHERE id = ?",
    [error, id],
  );
  notifyOutbox();
}

/** Resets a failed entry so the outbox tries sending it right away with fresh attempts. */
export async function requeueEntry(id: string): Promise<void> {
  const db = await queueDatabase();
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE outbox
     SET state = 'queued', attempts = 0, last_error = NULL, next_attempt_at = ?
     WHERE id = ?`,
    [now, id],
  );
  notifyOutbox();
}

/** Removes one entry from the outbox along with any local media copies it still holds. */
export async function deleteOutboxEntry(id: string): Promise<void> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<{ media: string }>(
    'SELECT media FROM outbox WHERE id = ?',
    [id],
  );

  if (row) {
    let media: MediaAttachment[];
    try {
      const parsed: unknown = JSON.parse(row.media);
      media = Array.isArray(parsed) ? (parsed as MediaAttachment[]) : [];
    } catch {
      media = [];
    }

    for (const item of media) {
      try {
        const file = new File(item.localPath);
        if (file.exists) {
          file.delete();
        }
      } catch {
        // A missing local file must not stop the entry itself from being discarded.
      }
    }
  }

  await db.runAsync('DELETE FROM outbox WHERE id = ?', [id]);
  notifyOutbox();
}

/** Persists uploaded mediaObjectIds so a subsequent retry skips already-uploaded files. */
export async function updateEntryMedia(
  id: string,
  media: MediaAttachment[],
): Promise<void> {
  const db = await queueDatabase();
  await db.runAsync('UPDATE outbox SET media = ? WHERE id = ?', [
    JSON.stringify(media),
    id,
  ]);
}

/** A failed entry was rejected for good, so its prompt is still open for the participant. */
export async function listAnsweredPromptIds(): Promise<Set<string>> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<{ prompt_id: string }>(
    `SELECT DISTINCT prompt_id FROM outbox
     WHERE prompt_id IS NOT NULL AND state IN ('queued', 'sending', 'sent')`,
  );
  return new Set(rows.map((row) => row.prompt_id));
}

/** Deletes the copies of the media files that the queued entries of a study still hold. */
export async function deleteStudyMedia(studyId: string): Promise<void> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<{ media: string }>(
    'SELECT media FROM outbox WHERE study_id = ?',
    [studyId],
  );

  for (const row of rows) {
    let media: MediaAttachment[];
    try {
      const parsed: unknown = JSON.parse(row.media);
      media = Array.isArray(parsed) ? (parsed as MediaAttachment[]) : [];
    } catch {
      continue;
    }

    for (const item of media) {
      try {
        const file = new File(item.localPath);
        if (file.exists) {
          file.delete();
        }
      } catch {
        // A file that is already gone must not stop the rest of the wipe.
      }
    }
  }
}
