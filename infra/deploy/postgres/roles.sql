-- Least-privilege PostgreSQL roles for the Fieldnote services (IN-008, NFR-43, NFR-48).
--
-- Run by a database administrator (e.g. postgres) against the Fieldnote database AFTER
-- Alembic migrations have created the schema. Schema migrations keep running as the
-- database owner role (fieldnote), never as one of the service roles below.
--
-- Idempotent: safe to re-run after schema upgrades or password rotations.
--
-- Usage:
--   psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -v api_password='...' \
--     -v scheduler_password='...' \
--     -v media_worker_password='...' \
--     -v backup_password='...' \
--     -f infra/deploy/postgres/roles.sql

\set ON_ERROR_STOP on

-- ---------------------------------------------------------------------------
-- 1. Create or update the four LOGIN roles (passwords from psql variables).
--    Using format() + \gexec because psql does not expand :'var' inside $$ blocks.
-- ---------------------------------------------------------------------------

-- fieldnote_api: REST API replicas, outbox relay, and erasure/maintenance job.
-- Tables: all application tables (SELECT, INSERT, UPDATE, DELETE) EXCEPT audit_log,
-- which is SELECT + INSERT only (UPDATE, DELETE and TRUNCATE are revoked).
-- Sequences: USAGE, SELECT on all sequences (identity columns on audit_log and outbox_event).
-- Schema: USAGE only (no CREATE; Alembic runs as the owner role).
-- Note: erasure_job._audit_missing_requests currently uses FOR UPDATE SKIP LOCKED on
-- audit_log; in PostgreSQL that requires UPDATE privilege, so that query needs an advisory
-- lock (or equivalent) before running erasure_job as fieldnote_api.
SELECT format(
    'CREATE ROLE fieldnote_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L',
    :'api_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fieldnote_api') \gexec
SELECT format(
    'ALTER ROLE fieldnote_api WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L',
    :'api_password'
) \gexec

-- fieldnote_scheduler: CSP planner and prompt delivery daemon (services/scheduler/scheduler/db.py).
-- Tables:
--   study        : SELECT on scheduling columns only (excludes device_salt, NFR-81)
--   activity     : SELECT (windows, min_gap_minutes, prompts_per_day, entry_types)
--   availability : SELECT (participant availability windows and weekdays)
--   participant  : SELECT on scheduling/push columns + UPDATE (push_token) to clear stale tokens
--   prompt       : SELECT, INSERT, UPDATE (nightly plans, immediate prompts, send/expire updates)
--   prompt_request: SELECT, UPDATE (lock and complete pending immediate-prompt requests)
--   plan_run     : SELECT, INSERT (check planned dates and record solver stats)
--   leader_lease : SELECT, INSERT, UPDATE (active/standby lease acquisition, renewal, FOR SHARE)
--   audit_log    : INSERT only (+ USAGE on audit_log_id_seq) for plan/request audit rows
-- Never reads study_member (not used by scheduler), participant_identity, entries, or accounts.
SELECT format(
    'CREATE ROLE fieldnote_scheduler LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L',
    :'scheduler_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fieldnote_scheduler') \gexec
SELECT format(
    'ALTER ROLE fieldnote_scheduler WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L',
    :'scheduler_password'
) \gexec

-- fieldnote_media_worker: ffmpeg consumer (services/media-worker/media_worker/db.py).
-- Tables:
--   media_object : SELECT + UPDATE (status, sha256, size_bytes, mime_type) for processing results
--                  and stale-upload reconciliation
--   entry        : SELECT (id, participant_id) only, to join media_object -> participant without
--                  exposing entry text/scale/location columns (NFR-48)
--   participant  : SELECT (id, alias) only, to resolve the pseudonymous audit target
--   audit_log    : INSERT only (+ USAGE on audit_log_id_seq) for media_failed audit rows
-- Never reads participant_identity, user_account, participant_account, or entry content.
SELECT format(
    'CREATE ROLE fieldnote_media_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L',
    :'media_worker_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fieldnote_media_worker') \gexec
SELECT format(
    'ALTER ROLE fieldnote_media_worker WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L',
    :'media_worker_password'
) \gexec

-- fieldnote_backup: daily encrypted backup job (services/backup/backup/database.py).
-- Tables: SELECT on all tables and sequences in the live database (pg_dump, source counts,
-- pending erasure lookup). No writes on the live database.
-- Role attribute: CREATEDB so it can create, restore into, filter pending erasures from,
-- re-dump and drop its own temporary fieldnote_backup_* scratch database.
-- Note: disaster-recovery restore into the main database runs as the database owner role.
SELECT format(
    'CREATE ROLE fieldnote_backup LOGIN NOSUPERUSER CREATEDB NOCREATEROLE PASSWORD %L',
    :'backup_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fieldnote_backup') \gexec
SELECT format(
    'ALTER ROLE fieldnote_backup WITH LOGIN NOSUPERUSER CREATEDB NOCREATEROLE PASSWORD %L',
    :'backup_password'
) \gexec

-- ---------------------------------------------------------------------------
-- 2. Reset grants on the current database and public schema so re-runs stay exact.
-- ---------------------------------------------------------------------------

SELECT format(
    'GRANT CONNECT ON DATABASE %I TO fieldnote_api, fieldnote_scheduler, fieldnote_media_worker, fieldnote_backup',
    current_database()
) \gexec

-- Backup connects to the maintenance database to issue CREATE/DROP DATABASE for scratch copies.
GRANT CONNECT ON DATABASE postgres TO fieldnote_backup;

REVOKE ALL ON SCHEMA public FROM fieldnote_api, fieldnote_scheduler, fieldnote_media_worker, fieldnote_backup;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM fieldnote_api, fieldnote_scheduler, fieldnote_media_worker, fieldnote_backup;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM fieldnote_api, fieldnote_scheduler, fieldnote_media_worker, fieldnote_backup;

GRANT USAGE ON SCHEMA public TO fieldnote_api, fieldnote_scheduler, fieldnote_media_worker, fieldnote_backup;

-- ---------------------------------------------------------------------------
-- 3. Grants for fieldnote_api
-- ---------------------------------------------------------------------------

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fieldnote_api;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fieldnote_api;

-- Append-only enforcement on audit_log (NFR-43, NFR-48).
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_log FROM fieldnote_api;

-- Migrations run as the owner role; the API never modifies alembic_version.
DO $$
BEGIN
    IF to_regclass('public.alembic_version') IS NOT NULL THEN
        REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.alembic_version FROM fieldnote_api;
    END IF;
END
$$;

-- ---------------------------------------------------------------------------
-- 4. Grants for fieldnote_scheduler
-- ---------------------------------------------------------------------------

GRANT SELECT (
    id, status, timezone, max_prompts_per_day, max_prompts_per_slot,
    schedule_style, starts_on, ends_on
) ON TABLE public.study TO fieldnote_scheduler;

GRANT SELECT ON TABLE public.activity, public.availability TO fieldnote_scheduler;

GRANT SELECT (
    id, study_id, status, availability_any_time, push_token, locale
) ON TABLE public.participant TO fieldnote_scheduler;
GRANT UPDATE (push_token) ON TABLE public.participant TO fieldnote_scheduler;

GRANT SELECT, INSERT, UPDATE ON TABLE public.prompt, public.leader_lease TO fieldnote_scheduler;
GRANT SELECT, UPDATE ON TABLE public.prompt_request TO fieldnote_scheduler;
GRANT SELECT, INSERT ON TABLE public.plan_run TO fieldnote_scheduler;

GRANT INSERT ON TABLE public.audit_log TO fieldnote_scheduler;
GRANT USAGE ON SEQUENCE public.audit_log_id_seq TO fieldnote_scheduler;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_log FROM fieldnote_scheduler;

-- ---------------------------------------------------------------------------
-- 5. Grants for fieldnote_media_worker
-- ---------------------------------------------------------------------------

GRANT SELECT ON TABLE public.media_object TO fieldnote_media_worker;
GRANT UPDATE (status, sha256, size_bytes, mime_type)
    ON TABLE public.media_object TO fieldnote_media_worker;
GRANT SELECT (id, participant_id) ON TABLE public.entry TO fieldnote_media_worker;
GRANT SELECT (id, alias) ON TABLE public.participant TO fieldnote_media_worker;

GRANT INSERT ON TABLE public.audit_log TO fieldnote_media_worker;
GRANT USAGE ON SEQUENCE public.audit_log_id_seq TO fieldnote_media_worker;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_log FROM fieldnote_media_worker;

-- ---------------------------------------------------------------------------
-- 6. Grants for fieldnote_backup
-- ---------------------------------------------------------------------------

GRANT SELECT ON ALL TABLES IN SCHEMA public TO fieldnote_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO fieldnote_backup;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_log FROM fieldnote_backup;

-- ---------------------------------------------------------------------------
-- 7. Default privileges for future tables/sequences created by the DB owner role
-- ---------------------------------------------------------------------------

SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fieldnote_api',
    pg_get_userbyid(datdba)
)
FROM pg_database
WHERE datname = current_database() \gexec

SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO fieldnote_api',
    pg_get_userbyid(datdba)
)
FROM pg_database
WHERE datname = current_database() \gexec

SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO fieldnote_backup',
    pg_get_userbyid(datdba)
)
FROM pg_database
WHERE datname = current_database() \gexec

SELECT format(
    'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON SEQUENCES TO fieldnote_backup',
    pg_get_userbyid(datdba)
)
FROM pg_database
WHERE datname = current_database() \gexec
