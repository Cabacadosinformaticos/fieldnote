// SQLite cache operations for prompts, free-entry activities, and the offline local_plan table.
import { queueDatabase } from './database';
import type { FreeEntryActivity, PromptActivity } from './types';

type PromptRow = {
  payload: string;
};

export type LocalPlanRecord = {
  promptId: string;
  studyId: string;
  scheduledAt: string;
  closesAt: string;
  activity: PromptActivity;
  notificationId: string | null;
};

type LocalPlanRow = {
  prompt_id: string;
  study_id: string;
  scheduled_at: string;
  closes_at: string;
  payload: string;
  notification_id: string | null;
};

// Yes, every write chains onto one promise; SQLite transactions don't love concurrent writers anyway.
let pendingWrite: Promise<void> = Promise.resolve();

/** Replaces all cached prompts for one study inside a single transaction. */
export function replaceCachedPrompts(
  studyId: string,
  activities: PromptActivity[],
): Promise<void> {
  const write = pendingWrite.then(async () => {
    const db = await queueDatabase();
    await db.withTransactionAsync(async () => {
      await db.runAsync('DELETE FROM prompt_activities WHERE study_id = ?', [studyId]);
      for (const activity of activities) {
        if (!activity.promptId) {
          continue;
        }
        await db.runAsync(
          `INSERT INTO prompt_activities
             (prompt_id, activity_id, study_id, closes_at, payload, cached_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            activity.promptId,
            activity.id,
            activity.studyId,
            activity.closesAt,
            JSON.stringify(activity),
            new Date().toISOString(),
          ],
        );
      }
    });
  });
  pendingWrite = write.catch(() => undefined);
  return write;
}

/** Lists all cached prompt activities ordered by earliest close time. */
export async function listCachedPromptActivities(): Promise<PromptActivity[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<PromptRow>(
    'SELECT payload FROM prompt_activities ORDER BY closes_at ASC',
  );
  return rows.map((row) => JSON.parse(row.payload) as PromptActivity);
}

/** Looks up the soonest-closing cached prompt matching an activityId (fallback when promptId is unknown). */
export async function getCachedActivity(
  activityId: string | undefined,
): Promise<PromptActivity | null> {
  if (!activityId) {
    return null;
  }
  const db = await queueDatabase();
  const row = await db.getFirstAsync<PromptRow>(
    `SELECT payload FROM prompt_activities
       WHERE activity_id = ?
       ORDER BY closes_at ASC
       LIMIT 1`,
    [activityId],
  );
  return row ? (JSON.parse(row.payload) as PromptActivity) : null;
}

/** Looks up a specific cached prompt by its promptId. */
export async function getCachedActivityByPrompt(
  promptId: string,
): Promise<PromptActivity | null> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<PromptRow>(
    'SELECT payload FROM prompt_activities WHERE prompt_id = ?',
    [promptId],
  );
  return row ? (JSON.parse(row.payload) as PromptActivity) : null;
}

/** Replaces all cached free-entry activities for a study. */
export function replaceCachedFreeActivities(
  studyId: string,
  activities: FreeEntryActivity[],
): Promise<void> {
  const write = pendingWrite.then(async () => {
    const db = await queueDatabase();
    await db.withTransactionAsync(async () => {
      await db.runAsync('DELETE FROM free_entry_activities WHERE study_id = ?', [studyId]);
      for (const activity of activities) {
        await db.runAsync(
          `INSERT OR REPLACE INTO free_entry_activities
             (activity_id, study_id, payload, cached_at)
           VALUES (?, ?, ?, ?)`,
          [
            activity.id,
            activity.studyId,
            JSON.stringify(activity),
            new Date().toISOString(),
          ],
        );
      }
    });
  });
  pendingWrite = write.catch(() => undefined);
  return write;
}

/** Upserts a single free-entry activity into the cache before opening the recorder. */
export function cacheFreeActivity(activity: FreeEntryActivity): Promise<void> {
  const write = pendingWrite.then(async () => {
    const db = await queueDatabase();
    await db.runAsync(
      `INSERT OR REPLACE INTO free_entry_activities
         (activity_id, study_id, payload, cached_at)
       VALUES (?, ?, ?, ?)`,
      [
        activity.id,
        activity.studyId,
        JSON.stringify(activity),
        new Date().toISOString(),
      ],
    );
  });
  pendingWrite = write.catch(() => undefined);
  return write;
}

/** Lists cached free-entry activities belonging to the given active study ids. */
export async function listCachedFreeActivities(
  studyIds: Set<string>,
): Promise<FreeEntryActivity[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<PromptRow>(
    'SELECT payload FROM free_entry_activities ORDER BY cached_at ASC',
  );
  return rows
    .map((row) => JSON.parse(row.payload) as FreeEntryActivity)
    .filter((activity) => studyIds.has(activity.studyId));
}

/** Fetches one cached free-entry activity by activityId. */
export async function getCachedFreeActivity(
  activityId: string | undefined,
): Promise<FreeEntryActivity | null> {
  if (!activityId) {
    return null;
  }
  const db = await queueDatabase();
  const row = await db.getFirstAsync<PromptRow>(
    'SELECT payload FROM free_entry_activities WHERE activity_id = ?',
    [activityId],
  );
  return row ? (JSON.parse(row.payload) as FreeEntryActivity) : null;
}

/**
 * Drops both activity caches of a study, waiting for the writes already queued so a refresh in
 * flight cannot put the cached prompts back after the erasure.
 */
export function clearCachedStudy(studyId: string): Promise<void> {
  const write = pendingWrite.then(async () => {
    const db = await queueDatabase();
    await db.runAsync('DELETE FROM prompt_activities WHERE study_id = ?', [
      studyId,
    ]);
    await db.runAsync('DELETE FROM free_entry_activities WHERE study_id = ?', [
      studyId,
    ]);
  });
  pendingWrite = write.catch(() => undefined);
  return write;
}

/** A prompt opened for the same activity must not reuse the free-entry copy. */
export function clearCachedFreeActivity(activityId: string): Promise<void> {
  const write = pendingWrite.then(async () => {
    const db = await queueDatabase();
    await db.runAsync('DELETE FROM free_entry_activities WHERE activity_id = ?', [
      activityId,
    ]);
  });
  pendingWrite = write.catch(() => undefined);
  return write;
}

// Deserializes a local_plan row, tagging its source so Today knows it came from the local schedule.
function parseLocalPlanRow(row: LocalPlanRow): LocalPlanRecord | null {
  try {
    const activity = JSON.parse(row.payload) as PromptActivity;
    return {
      promptId: row.prompt_id,
      studyId: row.study_id,
      scheduledAt: row.scheduled_at,
      closesAt: row.closes_at,
      activity: { ...activity, source: 'local_plan' },
      notificationId: row.notification_id,
    };
  } catch {
    return null;
  }
}

/** Lists all local_plan rows ordered by scheduledAt ascending. */
export async function listLocalPlanRecords(): Promise<LocalPlanRecord[]> {
  const db = await queueDatabase();
  const rows = await db.getAllAsync<LocalPlanRow>(
    `SELECT prompt_id, study_id, scheduled_at, closes_at, payload, notification_id
       FROM local_plan
       ORDER BY scheduled_at ASC`,
  );
  return rows
    .map(parseLocalPlanRow)
    .filter((record): record is LocalPlanRecord => record !== null);
}

/** Fetches a single local_plan row by promptId. */
export async function getLocalPlanRecord(
  promptId: string,
): Promise<LocalPlanRecord | null> {
  const db = await queueDatabase();
  const row = await db.getFirstAsync<LocalPlanRow>(
    `SELECT prompt_id, study_id, scheduled_at, closes_at, payload, notification_id
       FROM local_plan
       WHERE prompt_id = ?`,
    [promptId],
  );
  return row ? parseLocalPlanRow(row) : null;
}
