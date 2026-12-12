/**
 * Offline local notification plan store and scheduler (FR-08, D4).
 *
 * No time reveal: the stored plan is strictly internal to local notification scheduling and
 * releasing due prompts offline. Nothing on Today, Studies, Entries or in notification text
 * may ever reveal or hint at a future prompt before its `scheduled_at`, and nothing about the
 * plan is ever written to logs.
 */

import * as Notifications from 'expo-notifications';

import { deviceClientForStudy, type components } from '@/api/client';
import { td } from '@/i18n/td';
import { queueDatabase } from '@/queue/database';
import { listAnsweredPromptIds } from '@/queue/outbox';
import { listLocalPlanRecords, type LocalPlanRecord } from '@/queue/promptCache';
import { activityFromPrompt } from '@/queue/prompts';
import type { PromptActivity } from '@/queue/types';
import { listParticipations } from '@/state/participations';

import {
  DEFAULT_NOTIFICATION_CHANNEL_ID,
  ensureDefaultNotificationChannel,
  hasNotificationPermission,
} from './permission';

export const PLAN_WINDOW_HOURS = 24;
// Stay under iOS's 64-notification ceiling and Android's AlarmManager limits with a bit of margin.
export const MAX_SCHEDULED_NOTIFICATIONS = 60;
export const PLAN_SYNC_DEBOUNCE_MS = 60_000;

type OpenPromptApi = components['schemas']['OpenPromptOut'];

type PlannedPromptsApi = {
  generated_at: string;
  prompts: OpenPromptApi[];
};

// Matches the openapi-fetch signature of GET /api/v1/participation/me/plan so type-checking works
// even before apps/mobile/src/api/schema.d.ts is regenerated.
type PlanFetchClient = {
  GET: (
    path: '/api/v1/participation/me/plan',
    init: { params: { query: { hours: number } } },
  ) => Promise<{ data?: PlannedPromptsApi; response: Response }>;
};

export type PlannedPromptCandidate = {
  promptId: string;
  studyId: string;
  scheduledAt: string;
  closesAt: string;
  activity: PromptActivity;
};

export type ReconcileLocalPlanInput = {
  existing: readonly LocalPlanRecord[];
  incomingByStudy: ReadonlyMap<string, readonly PlannedPromptCandidate[]>;
  activeStudyIds: ReadonlySet<string>;
  answeredIds: ReadonlySet<string>;
  nowMs: number;
  canSchedule: boolean;
  maxNotifications?: number;
};

export type ReconcileLocalPlanResult = {
  toCancelNotificationIds: string[];
  toSchedule: PlannedPromptCandidate[];
  keptRows: LocalPlanRecord[];
  toDeletePromptIds: string[];
};

// Deterministic ordering so slicing to the 60-notification cap always drops the same tail.
function compareByScheduledAt(
  left: { scheduledAt: string; promptId: string },
  right: { scheduledAt: string; promptId: string },
): number {
  const diff = Date.parse(left.scheduledAt) - Date.parse(right.scheduledAt);
  return diff !== 0 ? diff : left.promptId.localeCompare(right.promptId);
}

/**
 * Picks which future prompts should have OS local notifications scheduled: strictly in the
 * future, still open, not already answered, ordered earliest-first and capped at 60.
 *
 * // Examples:
 * // - scheduledAt <= now -> excluded (never schedule a notification in the past)
 * // - promptId in answeredIds -> excluded
 * // - 75 future prompts -> returns the 60 earliest by scheduledAt
 */
export function selectPromptsToSchedule(
  candidates: readonly PlannedPromptCandidate[],
  answeredIds: ReadonlySet<string>,
  nowMs: number,
  limit = MAX_SCHEDULED_NOTIFICATIONS,
): PlannedPromptCandidate[] {
  if (limit <= 0) {
    return [];
  }
  const eligible: PlannedPromptCandidate[] = [];
  for (const candidate of candidates) {
    if (answeredIds.has(candidate.promptId)) {
      continue;
    }
    const scheduledMs = Date.parse(candidate.scheduledAt);
    const closesMs = Date.parse(candidate.closesAt);
    if (!Number.isFinite(scheduledMs) || !Number.isFinite(closesMs)) {
      continue;
    }
    if (scheduledMs <= nowMs || closesMs <= nowMs) {
      continue;
    }
    eligible.push(candidate);
  }
  return eligible.sort(compareByScheduledAt).slice(0, limit);
}

/**
 * Computes the exact set of OS notifications to cancel and schedule and SQLite rows to keep or
 * delete. Studies whose network fetch failed stay preserved so offline prompts survive; studies
 * that left the active set or future prompts dropped by a replan are cancelled and removed.
 *
 * // Examples:
 * // - study removed from activeStudyIds -> rows deleted and notificationIds queued for cancel
 * // - future prompt missing from a freshly fetched study plan -> deleted and cancelled
 * // - offline study absent from incomingByStudy -> existing rows and notifications kept
 * // - canSchedule = false -> rows kept in local_plan with null notificationId, old alarms cancelled
 */
export function reconcileLocalPlan(
  input: ReconcileLocalPlanInput,
): ReconcileLocalPlanResult {
  const {
    existing,
    incomingByStudy,
    activeStudyIds,
    answeredIds,
    nowMs,
    canSchedule,
    maxNotifications = MAX_SCHEDULED_NOTIFICATIONS,
  } = input;

  const existingById = new Map<string, LocalPlanRecord>();
  // Phase 2: carry over existing rows for offline studies or prompts whose window already opened.
  for (const row of existing) {
    existingById.set(row.promptId, row);
  }

  type MergedEntry = {
    candidate: PlannedPromptCandidate;
    existingNotificationId: string | null;
    existingScheduledAt: string | null;
  };
  const merged = new Map<string, MergedEntry>();

  // Phase 1: ingest fresh server candidates for every study that answered online.
  for (const [studyId, candidates] of incomingByStudy.entries()) {
    if (!activeStudyIds.has(studyId)) {
      continue;
    }
    for (const candidate of candidates) {
      if (answeredIds.has(candidate.promptId)) {
        continue;
      }
      const scheduledMs = Date.parse(candidate.scheduledAt);
      const closesMs = Date.parse(candidate.closesAt);
      if (
        !Number.isFinite(scheduledMs) ||
        !Number.isFinite(closesMs) ||
        closesMs <= nowMs
      ) {
        continue;
      }
      const prev = existingById.get(candidate.promptId);
      merged.set(candidate.promptId, {
        candidate,
        existingNotificationId: prev?.notificationId ?? null,
        existingScheduledAt: prev?.scheduledAt ?? null,
      });
    }
  }

  // Phase 2: carry over existing rows for offline studies or prompts whose window already opened.
  for (const row of existing) {
    if (
      merged.has(row.promptId) ||
      !activeStudyIds.has(row.studyId) ||
      answeredIds.has(row.promptId)
    ) {
      continue;
    }
    const scheduledMs = Date.parse(row.scheduledAt);
    const closesMs = Date.parse(row.closesAt);
    if (
      !Number.isFinite(scheduledMs) ||
      !Number.isFinite(closesMs) ||
      closesMs <= nowMs
    ) {
      continue;
    }

    const fetchedFresh = incomingByStudy.has(row.studyId);
    // A future row missing from a fresh plan was replanned or deleted on the server. A row whose
    // slot time already arrived stays until answered or closed so Today can still release it if
    // the scheduler has not marked it sent yet.
    if (fetchedFresh && scheduledMs > nowMs) {
      continue;
    }

    merged.set(row.promptId, {
      candidate: {
        promptId: row.promptId,
        studyId: row.studyId,
        scheduledAt: row.scheduledAt,
        closesAt: row.closesAt,
        activity: row.activity,
      },
      existingNotificationId: row.notificationId,
      existingScheduledAt: row.scheduledAt,
    });
  }

  // Phase 3: diff merged state against existing alarms to cancel, keep, or schedule.
  const desiredToSchedule = canSchedule
    ? selectPromptsToSchedule(
        [...merged.values()].map((entry) => entry.candidate),
        answeredIds,
        nowMs,
        maxNotifications,
      )
    : [];
  const desiredScheduledIds = new Set(
    desiredToSchedule.map((item) => item.promptId),
  );

  const cancelSet = new Set<string>();
  const toDeletePromptIds: string[] = [];
  // Phase 2: carry over existing rows for offline studies or prompts whose window already opened.
  for (const row of existing) {
    if (!merged.has(row.promptId)) {
      toDeletePromptIds.push(row.promptId);
      if (row.notificationId) {
        cancelSet.add(row.notificationId);
      }
    }
  }

  const toSchedule: PlannedPromptCandidate[] = [];
  const keptRows: LocalPlanRecord[] = [];

  for (const [promptId, entry] of merged.entries()) {
    const wantsSchedule = desiredScheduledIds.has(promptId);
    const unchanged =
      wantsSchedule &&
      entry.existingNotificationId !== null &&
      entry.existingScheduledAt === entry.candidate.scheduledAt;

    if (unchanged) {
      keptRows.push({
        promptId,
        studyId: entry.candidate.studyId,
        scheduledAt: entry.candidate.scheduledAt,
        closesAt: entry.candidate.closesAt,
        activity: entry.candidate.activity,
        notificationId: entry.existingNotificationId,
      });
      continue;
    }

    if (entry.existingNotificationId) {
      cancelSet.add(entry.existingNotificationId);
    }
    if (wantsSchedule) {
      toSchedule.push(entry.candidate);
    }
    keptRows.push({
      promptId,
      studyId: entry.candidate.studyId,
      scheduledAt: entry.candidate.scheduledAt,
      closesAt: entry.candidate.closesAt,
      activity: entry.candidate.activity,
      notificationId: null,
    });
  }

  toSchedule.sort(compareByScheduledAt);

  return {
    toCancelNotificationIds: [...cancelSet],
    toSchedule,
    keptRows,
    toDeletePromptIds,
  };
}

// Serialises SQLite + OS alarm mutations so a cancellation and a sync never interleave.
let pendingPlanOp: Promise<void> = Promise.resolve();
let inFlightSync: Promise<void> | null = null;
let pendingForcedSync = false;
let lastSyncAt = 0;

// Chains operations onto pendingPlanOp, swallowing errors on the tail so one failure won't wedge the queue.
function enqueuePlanOp<T>(work: () => Promise<T>): Promise<T> {
  const next = pendingPlanOp.then(work);
  pendingPlanOp = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

// Cancels a pending OS trigger and optionally clears an already-delivered banner from the shade.
async function cancelOsNotification(
  notificationId: string,
  dismiss = true,
): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync(notificationId).catch(
    () => undefined,
  );
  if (dismiss) {
    await Notifications.dismissNotificationAsync(notificationId).catch(
      () => undefined,
    );
  }
}

// Schedules one future OS notification for a planned prompt; returns its OS identifier or null.
async function scheduleLocalPromptNotification(
  candidate: PlannedPromptCandidate,
): Promise<string | null> {
  const scheduledMs = Date.parse(candidate.scheduledAt);
  if (!Number.isFinite(scheduledMs) || scheduledMs <= Date.now()) {
    return null;
  }

  // Neutral wording (NFR-52): never include study title, activity title or participant data.
  return Notifications.scheduleNotificationAsync({
    content: {
      title: td('notification.localTitle'),
      body: td('notification.localBody'),
      sound: 'default',
      data: {
        prompt_id: candidate.promptId,
        local: true,
      },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(scheduledMs),
      channelId: DEFAULT_NOTIFICATION_CHANNEL_ID,
    },
  }).catch(() => null);
}

/**
 * Cancels the locally scheduled notification for a single prompt (and dismisses it from the
 * tray unless it is the copy currently being handled). Pass `removeRow: true` when the prompt
 * has been answered so it is also dropped from `local_plan`.
 */
export function cancelLocalNotification(
  promptId: string,
  options: { excludeNotificationId?: string | null; removeRow?: boolean } = {},
): Promise<void> {
  return enqueuePlanOp(async () => {
    const db = await queueDatabase();
    const row = await db.getFirstAsync<{ notification_id: string | null }>(
      'SELECT notification_id FROM local_plan WHERE prompt_id = ?',
      [promptId],
    );
    if (row?.notification_id) {
      const shouldDismiss =
        row.notification_id !== options.excludeNotificationId;
      await cancelOsNotification(row.notification_id, shouldDismiss);
    }
    if (options.removeRow) {
      await db.runAsync('DELETE FROM local_plan WHERE prompt_id = ?', [
        promptId,
      ]);
    } else if (row) {
      await db.runAsync(
        'UPDATE local_plan SET notification_id = NULL WHERE prompt_id = ?',
        [promptId],
      );
    }
  }).catch(() => undefined);
}

/**
 * Cancels every scheduled local notification of a study and wipes its `local_plan` rows.
 * Called when the participant leaves, is removed, or requests erasure.
 */
export function cancelStudyLocalNotifications(studyId: string): Promise<void> {
  return enqueuePlanOp(async () => {
    const db = await queueDatabase();
    const rows = await db.getAllAsync<{ notification_id: string | null }>(
      'SELECT notification_id FROM local_plan WHERE study_id = ?',
      [studyId],
    );
    for (const row of rows) {
      if (row.notification_id) {
        await cancelOsNotification(row.notification_id, true);
      }
    }
    await db.runAsync('DELETE FROM local_plan WHERE study_id = ?', [studyId]);
  }).catch(() => undefined);
}

// Fetches the next 24h plan per active study in parallel, then reconciles OS alarms and SQLite atomically.
async function runSyncLocalPlan(): Promise<void> {
  const participations = await listParticipations();
  const active = participations.filter(
    (participation) => participation.status === 'active',
  );
  const activeStudyIds = new Set(
    active.map((participation) => participation.studyId),
  );

  const incomingByStudy = new Map<string, PlannedPromptCandidate[]>();

  await Promise.all(
    active.map(async (participation) => {
      const client = await deviceClientForStudy(participation.studyId).catch(
        () => null,
      );
      if (!client) {
        return;
      }
      try {
        const planClient = client as unknown as PlanFetchClient;
        const { data, response } = await planClient.GET(
          '/api/v1/participation/me/plan',
          {
            params: { query: { hours: PLAN_WINDOW_HOURS } },
          },
        );
        if (!response.ok || !data) {
          return;
        }
        const candidates: PlannedPromptCandidate[] = [];
        for (const prompt of data.prompts) {
          if (!prompt.scheduled_at) {
            continue;
          }
          candidates.push({
            promptId: prompt.id,
            studyId: participation.studyId,
            scheduledAt: prompt.scheduled_at,
            closesAt: prompt.closes_at,
            activity: activityFromPrompt(prompt, participation, 'local_plan'),
          });
        }
        incomingByStudy.set(participation.studyId, candidates);
      } catch {
        // Offline or unreachable: leave this study absent from incomingByStudy so its stored
        // plan stays intact until connectivity returns.
      }
    }),
  );

  await enqueuePlanOp(async () => {
    const [existing, answered, canSchedule] = await Promise.all([
      listLocalPlanRecords(),
      listAnsweredPromptIds(),
      hasNotificationPermission(),
    ]);

    if (canSchedule) {
      await ensureDefaultNotificationChannel();
    }

    const plan = reconcileLocalPlan({
      existing,
      incomingByStudy,
      activeStudyIds,
      answeredIds: answered,
      nowMs: Date.now(),
      canSchedule,
    });

    for (const notificationId of plan.toCancelNotificationIds) {
      await cancelOsNotification(notificationId, true);
    }

    const scheduledIds = new Map<string, string | null>();
    if (canSchedule) {
      for (const candidate of plan.toSchedule) {
        const id = await scheduleLocalPromptNotification(candidate);
        scheduledIds.set(candidate.promptId, id);
      }
    }

    const db = await queueDatabase();
    await db.withTransactionAsync(async () => {
      for (const promptId of plan.toDeletePromptIds) {
        await db.runAsync('DELETE FROM local_plan WHERE prompt_id = ?', [
          promptId,
        ]);
      }
      for (const row of plan.keptRows) {
        const notificationId = scheduledIds.has(row.promptId)
          ? (scheduledIds.get(row.promptId) ?? null)
          : row.notificationId;
        await db.runAsync(
          `INSERT INTO local_plan
             (prompt_id, study_id, scheduled_at, closes_at, payload, notification_id)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(prompt_id) DO UPDATE SET
             study_id = excluded.study_id,
             scheduled_at = excluded.scheduled_at,
             closes_at = excluded.closes_at,
             payload = excluded.payload,
             notification_id = excluded.notification_id`,
          [
            row.promptId,
            row.studyId,
            row.scheduledAt,
            row.closesAt,
            JSON.stringify({ ...row.activity, source: 'local_plan' }),
            notificationId,
          ],
        );
      }
    });
  });
}

/**
 * Downloads the 24-hour prompt plan for every active study, updates `local_plan` and reconciles
 * scheduled OS notifications. Debounced to at most once a minute unless `force: true` is passed
 * (e.g. approval, permission granted, or a replan push). Failures are silent.
 */
export function syncLocalPlan(
  options: { force?: boolean } = {},
): Promise<void> {
  const now = Date.now();
  if (!options.force && now - lastSyncAt < PLAN_SYNC_DEBOUNCE_MS) {
    return Promise.resolve();
  }
  if (inFlightSync) {
    if (options.force) {
      // se pedirem force a meio de um sync, agenda logo outro no fim
      pendingForcedSync = true;
    }
    return inFlightSync;
  }

  lastSyncAt = now;
  inFlightSync = runSyncLocalPlan()
    .catch(() => {
      if (__DEV__) {
        console.warn('local plan sync failed');
      }
    })
    .finally(() => {
      inFlightSync = null;
      if (pendingForcedSync) {
        pendingForcedSync = false;
        void syncLocalPlan({ force: true });
      }
    });

  return inFlightSync;
}
