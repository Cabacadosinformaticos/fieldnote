// SQLite schema initialization for the offline team field diary tables in the shared queue database.

import type * as SQLite from 'expo-sqlite';

const CREATE_DIARY_TABS = `
  CREATE TABLE IF NOT EXISTS diary_tabs (
    id TEXT PRIMARY KEY NOT NULL,
    study_id TEXT NOT NULL,
    owner_user_id TEXT,
    owner_name TEXT,
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT,
    updated_at TEXT NOT NULL,
    dirty INTEGER NOT NULL DEFAULT 0,
    pending_delete INTEGER NOT NULL DEFAULT 0,
    base_version INTEGER,
    last_error TEXT
  );
`;

const CREATE_DIARY_TABS_INDEX = `
  CREATE INDEX IF NOT EXISTS diary_tabs_study
    ON diary_tabs (study_id, deleted_at, position);
`;

const CREATE_DIARY_NOTES = `
  CREATE TABLE IF NOT EXISTS diary_notes (
    id TEXT PRIMARY KEY NOT NULL,
    study_id TEXT NOT NULL,
    tab_id TEXT NOT NULL,
    author_user_id TEXT,
    author_name TEXT,
    kind TEXT NOT NULL DEFAULT 'note',
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    taken_at TEXT NOT NULL,
    latitude REAL,
    longitude REAL,
    accuracy_m REAL,
    weather TEXT,
    marks TEXT NOT NULL DEFAULT '[]',
    media TEXT NOT NULL DEFAULT '[]',
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    updated_by_name TEXT,
    deleted_at TEXT,
    dirty INTEGER NOT NULL DEFAULT 0,
    pending_delete INTEGER NOT NULL DEFAULT 0,
    base_version INTEGER,
    last_error TEXT
  );
`;

const CREATE_DIARY_NOTES_INDEX = `
  CREATE INDEX IF NOT EXISTS diary_notes_study_tab
    ON diary_notes (study_id, tab_id, deleted_at, taken_at);
`;

const CREATE_DIARY_MEDIA_LOCAL = `
  CREATE TABLE IF NOT EXISTS diary_media_local (
    id TEXT PRIMARY KEY NOT NULL,
    note_id TEXT NOT NULL,
    local_uri TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'local',
    media_object_id TEXT,
    kind TEXT,
    duration_ms INTEGER
  );
`;

const CREATE_DIARY_MEDIA_LOCAL_INDEX = `
  CREATE INDEX IF NOT EXISTS diary_media_local_note
    ON diary_media_local (note_id, state);
`;

const CREATE_DIARY_SYNC_STATE = `
  CREATE TABLE IF NOT EXISTS diary_sync_state (
    study_id TEXT PRIMARY KEY NOT NULL,
    cursor TEXT,
    last_synced_at TEXT
  );
`;

async function ensureColumn(
  db: SQLite.SQLiteDatabase,
  table: string,
  column: string,
  definition: string,
): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!columns.some((item) => item.name === column)) {
    await db.execAsync(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** Creates the diary tables and indexes if absent; safe to call on every database open. */
export async function ensureDiaryTables(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync(CREATE_DIARY_TABS);
  await ensureColumn(db, 'diary_tabs', 'base_version', 'INTEGER');
  await ensureColumn(db, 'diary_tabs', 'last_error', 'TEXT');
  await db.execAsync(CREATE_DIARY_TABS_INDEX);

  await db.execAsync(CREATE_DIARY_NOTES);
  await ensureColumn(db, 'diary_notes', 'last_error', 'TEXT');
  await db.execAsync(CREATE_DIARY_NOTES_INDEX);

  await db.execAsync(CREATE_DIARY_MEDIA_LOCAL);
  await ensureColumn(db, 'diary_media_local', 'kind', 'TEXT');
  await ensureColumn(db, 'diary_media_local', 'duration_ms', 'INTEGER');
  await db.execAsync(CREATE_DIARY_MEDIA_LOCAL_INDEX);

  await db.execAsync(CREATE_DIARY_SYNC_STATE);
  await ensureColumn(db, 'diary_sync_state', 'last_synced_at', 'TEXT');
}
