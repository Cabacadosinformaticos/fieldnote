// Local persistence for study participations: SQLite for cached study cards and SecureStore for device tokens.
// Read by Today, Studies and Settings; updated by join, sync and erasure actions.

import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';

import type { components } from '@/api/schema';
import type { TeamMemberLike } from '@/components/join/format';

export type ParticipationStatus = components['schemas']['ParticipantStatus'];
export type ParticipantMe = components['schemas']['ParticipantMeOut'];

export type ConsentSnapshot = {
  consentText?: string | null;
  consentVersion?: string | null;
  consentedAt?: string | null;
};

type ParticipationStatusListener = (
  studyId: string,
  status: ParticipationStatus,
) => void;

const statusListeners = new Set<ParticipationStatusListener>();

/** Notifies subscribers when a participation enters or leaves the active state. */
export function onParticipationStatusChange(
  listener: ParticipationStatusListener,
): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

// Broadcasts status transitions (e.g. active -> withdrawn) so listeners can reschedule or drop notifications.
function emitStatusChange(studyId: string, status: ParticipationStatus): void {
  for (const listener of statusListeners) {
    listener(studyId, status);
  }
}

export type TodayFreeEntryDisplay = 'both' | 'request_only' | 'notice';

/** A missing or unknown value is the default, so an older cache or API keeps both cards. */
export function normalizeTodayFreeEntryDisplay(
  value: string | null | undefined,
): TodayFreeEntryDisplay {
  return value === 'request_only' || value === 'notice' ? value : 'both';
}

export type Participation = {
  studyId: string;
  title: string;
  description: string | null;
  consentText: string | null;
  consentVersion: string | null;
  consentedAt: string | null;
  enteredAt: string | null;
  team: TeamMemberLike[];
  maxPromptsPerDay: number | null;
  todayFreeEntryDisplay: TodayFreeEntryDisplay;
  status: ParticipationStatus;
  alias: string | null;
  startsOn: string | null;
  endsOn: string | null;
  timezone: string | null;
  updatedAt: string;
};

/** Older callers keep the fields they do not know; the stored value is preserved. */
export type ParticipationInput = Omit<
  Participation,
  | 'updatedAt'
  | 'description'
  | 'consentText'
  | 'consentVersion'
  | 'consentedAt'
  | 'enteredAt'
  | 'team'
  | 'maxPromptsPerDay'
  | 'todayFreeEntryDisplay'
> & {
  description?: string | null;
  consentText?: string | null;
  consentVersion?: string | null;
  consentedAt?: string | null;
  enteredAt?: string | null;
  team?: TeamMemberLike[] | null;
  maxPromptsPerDay?: number | null;
  todayFreeEntryDisplay?: string | null;
};

/**
 * Maps a `ParticipantMeOut` response to the SQLite input shape, optionally attaching
 * the accepted consent snapshot captured at join time.
 *
 * // Examples:
 * // participationFromMe(me).studyId -> me.study.id
 * // participationFromMe(me, { consentVersion: '2.0', consentedAt: '2026-10-09T10:00:00Z' }).consentVersion -> '2.0'
 */
export function participationFromMe(
  me: ParticipantMe,
  consent?: ConsentSnapshot,
): ParticipationInput {
  return {
    studyId: me.study.id,
    title: me.study.title,
    description: me.study.description,
    consentText:
      consent?.consentText !== undefined ? consent.consentText : me.study.consent_text,
    consentVersion: consent?.consentVersion ?? null,
    consentedAt: consent?.consentedAt ?? null,
    enteredAt: me.entered_at,
    team: me.study.team,
    maxPromptsPerDay: me.study.max_prompts_per_day,
    todayFreeEntryDisplay: me.study.today_free_entry_display,
    status: me.status,
    alias: me.alias,
    startsOn: me.study.starts_on,
    endsOn: me.study.ends_on,
    timezone: me.study.timezone,
  };
}

const DATABASE_NAME = 'fieldnote-participations.db';
const TOKEN_PREFIX = 'fieldnote.device.';

// Tokens live in the system keystore, the cached study card in SQLite. SQLite is already part of
// the agreed mobile stack and gives a durable list without adding another dependency.
const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS participations (
    study_id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    consent_text TEXT,
    consent_version TEXT,
    consented_at TEXT,
    entered_at TEXT,
    team TEXT,
    max_prompts_per_day INTEGER,
    today_free_entry_display TEXT,
    status TEXT NOT NULL,
    alias TEXT,
    starts_on TEXT,
    ends_on TEXT,
    timezone TEXT,
    updated_at TEXT NOT NULL
  );
`;

// Columns added after the first schema; applied lazily with ALTER TABLE on open.
const ADDED_COLUMNS: { name: string; definition: string }[] = [
  { name: 'description', definition: 'TEXT' },
  { name: 'consent_text', definition: 'TEXT' },
  { name: 'consent_version', definition: 'TEXT' },
  { name: 'consented_at', definition: 'TEXT' },
  { name: 'entered_at', definition: 'TEXT' },
  { name: 'team', definition: 'TEXT' },
  { name: 'max_prompts_per_day', definition: 'INTEGER' },
  { name: 'today_free_entry_display', definition: 'TEXT' },
];

let databasePromise: Promise<SQLite.SQLiteDatabase> | null = null;

// cheaper than maintaining a migration table while every change is just an added nullable column
async function ensureColumns(db: SQLite.SQLiteDatabase): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>(
    'PRAGMA table_info(participations)',
  );
  const present = new Set(columns.map((column) => column.name));

  for (const column of ADDED_COLUMNS) {
    if (!present.has(column.name)) {
      await db.execAsync(
        `ALTER TABLE participations ADD COLUMN ${column.name} ${column.definition}`,
      );
    }
  }
}

// Singleton promise so concurrent reads on startup share one open + migrate run.
function database(): Promise<SQLite.SQLiteDatabase> {
  if (!databasePromise) {
    databasePromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DATABASE_NAME);
      await db.execAsync(CREATE_TABLE);
      await ensureColumns(db);
      return db;
    })();
  }

  return databasePromise;
}

type ParticipationRow = {
  study_id: string;
  title: string;
  description: string | null;
  consent_text: string | null;
  consent_version: string | null;
  consented_at: string | null;
  entered_at: string | null;
  team: string | null;
  max_prompts_per_day: number | null;
  today_free_entry_display: string | null;
  status: ParticipationStatus;
  alias: string | null;
  starts_on: string | null;
  ends_on: string | null;
  timezone: string | null;
  updated_at: string;
};

// Type guard for JSON-stored team entries (structured member object vs legacy string).
function isTeamMember(item: unknown): item is Exclude<TeamMemberLike, string> {
  if (typeof item !== 'object' || item === null) {
    return false;
  }
  const candidate = item as { name?: unknown; email?: unknown };
  return typeof candidate.name === 'string' || typeof candidate.email === 'string';
}

// Safely parses the JSON-encoded team column; corrupted data degrades to an empty array.
function parseTeam(value: string | null): TeamMemberLike[] {
  if (!value) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is TeamMemberLike => typeof item === 'string' || isTeamMember(item),
        )
      : [];
  } catch {
    return [];
  }
}

// Maps a snake_case SQLite row into the camelCase Participation object used by screens.
function toParticipation(row: ParticipationRow): Participation {
  return {
    studyId: row.study_id,
    title: row.title,
    description: row.description,
    consentText: row.consent_text,
    consentVersion: row.consent_version,
    consentedAt: row.consented_at,
    enteredAt: row.entered_at,
    team: parseTeam(row.team),
    maxPromptsPerDay: row.max_prompts_per_day,
    todayFreeEntryDisplay: normalizeTodayFreeEntryDisplay(
      row.today_free_entry_display,
    ),
    status: row.status,
    alias: row.alias,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    timezone: row.timezone,
    updatedAt: row.updated_at,
  };
}

// Builds the SecureStore key for a study's device bearer token.
export function deviceTokenKey(studyId: string): string {
  return `${TOKEN_PREFIX}${studyId}`;
}

// Saves a per-study device bearer token in the OS keystore.
export async function saveDeviceToken(studyId: string, deviceToken: string): Promise<void> {
  await SecureStore.setItemAsync(deviceTokenKey(studyId), deviceToken);
}

// Reads a per-study device bearer token from SecureStore, or null if absent.
export async function getDeviceToken(studyId: string): Promise<string | null> {
  return SecureStore.getItemAsync(deviceTokenKey(studyId));
}

// Upserts a cached study card in SQLite and notifies listeners if the status changed.
export async function saveParticipation(input: ParticipationInput): Promise<void> {
  const db = await database();
  const previous = await db.getFirstAsync<{ status: ParticipationStatus }>(
    'SELECT status FROM participations WHERE study_id = ?',
    input.studyId,
  );
  // Consent snapshot fields and entered_at are write-once so later refreshes from /me never
  // replace the accepted version with a newer study text (FR-03, AP-039).
  await db.runAsync(
    `INSERT INTO participations
       (study_id, title, description, consent_text, consent_version, consented_at, entered_at,
        team, max_prompts_per_day, today_free_entry_display, status, alias, starts_on, ends_on,
        timezone, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(study_id) DO UPDATE SET
       title = excluded.title,
       description = COALESCE(excluded.description, participations.description),
       consent_text = COALESCE(participations.consent_text, excluded.consent_text),
       consent_version = COALESCE(participations.consent_version, excluded.consent_version),
       consented_at = COALESCE(participations.consented_at, excluded.consented_at),
       entered_at = COALESCE(participations.entered_at, excluded.entered_at),
       team = COALESCE(excluded.team, participations.team),
       max_prompts_per_day = COALESCE(
         excluded.max_prompts_per_day,
         participations.max_prompts_per_day
       ),
       today_free_entry_display = COALESCE(
         excluded.today_free_entry_display,
         participations.today_free_entry_display
       ),
       status = excluded.status,
       alias = excluded.alias,
       starts_on = excluded.starts_on,
       ends_on = excluded.ends_on,
       timezone = excluded.timezone,
       updated_at = excluded.updated_at`,
    [
      input.studyId,
      input.title,
      input.description ?? null,
      input.consentText ?? null,
      input.consentVersion ?? null,
      input.consentedAt ?? null,
      input.enteredAt ?? null,
      input.team ? JSON.stringify(input.team) : null,
      input.maxPromptsPerDay ?? null,
      input.todayFreeEntryDisplay ?? null,
      input.status,
      input.alias,
      input.startsOn,
      input.endsOn,
      input.timezone,
      new Date().toISOString(),
    ],
  );
  // Only emit when status actually transitions, not on routine metadata refreshes.
  if (previous?.status !== input.status) {
    emitStatusChange(input.studyId, input.status);
  }
}

// Updates only the free-entry display mode for a cached study.
export async function setTodayFreeEntryDisplay(
  studyId: string,
  display: TodayFreeEntryDisplay,
): Promise<void> {
  const db = await database();
  await db.runAsync(
    'UPDATE participations SET today_free_entry_display = ? WHERE study_id = ?',
    [display, studyId],
  );
}

// Fast status + alias update used when the server reports withdrawal, removal or erasure.
export async function updateParticipationStatus(
  studyId: string,
  status: ParticipationStatus,
  alias: string | null,
): Promise<void> {
  const db = await database();
  await db.runAsync(
    `UPDATE participations
       SET status = ?, alias = ?, updated_at = ?
     WHERE study_id = ?`,
    [status, alias, new Date().toISOString(), studyId],
  );
  emitStatusChange(studyId, status);
}

// Returns all cached participations ordered with the most recently updated study first.
export async function listParticipations(): Promise<Participation[]> {
  const db = await database();
  const rows = await db.getAllAsync<ParticipationRow>(
    'SELECT * FROM participations ORDER BY updated_at DESC',
  );

  return rows.map(toParticipation);
}

// Fetches one cached participation by study ID, or null if not stored locally.
export async function getParticipation(studyId: string): Promise<Participation | null> {
  const db = await database();
  const row = await db.getFirstAsync<ParticipationRow>(
    'SELECT * FROM participations WHERE study_id = ?',
    studyId,
  );

  return row ? toParticipation(row) : null;
}
