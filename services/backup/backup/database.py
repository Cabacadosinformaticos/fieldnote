"""PostgreSQL dump, filtered copy and restore helpers."""

from __future__ import annotations

import logging
import os
import re
import subprocess
import tempfile
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from backup.config import Settings
from backup.errors import BackupError

logger = logging.getLogger(__name__)

PARTICIPANT_OBJECT_PREFIX = "entries"
PENDING_STATUS = "erasure_scheduled"
TEMP_DB_PREFIX = "fieldnote_backup_"
_TEMP_DB_PATTERN = re.compile(r"^fieldnote_backup_(\d{14})_[0-9a-f]+$")
# Keep Windows system env keys alongside POSIX ones so subprocesses work on dev machines too.
_MINIMAL_ENV_KEYS = frozenset(
    {
        "PATH",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "LC_MESSAGES",
        "TZ",
        "SYSTEMROOT",
        "COMSPEC",
        "PATHEXT",
        "TEMP",
        "TMP",
    }
)


@dataclass(frozen=True)
class SourceCounts:
    """Snapshot of active rows and pending-erasure participants before/after dumping."""

    pending_participants: tuple[uuid.UUID, ...]
    entries: int
    media_objects: int

    def skipped_object_prefixes(self) -> tuple[str, ...]:
        """Return S3 key prefixes whose media objects belong to pending-erasure participants."""
        return tuple(
            f"{PARTICIPANT_OBJECT_PREFIX}/{participant_id}/"
            for participant_id in self.pending_participants
        )


def libpq_url(database_url: str) -> str:
    """Strip SQLAlchemy's ``+psycopg`` scheme suffix so libpq and pg_dump accept the URI."""
    return database_url.replace("postgresql+psycopg://", "postgresql://", 1)


def _command_env(conninfo: str) -> tuple[list[str], dict[str, str]]:
    """Build ``--dbname`` args and a stripped env, moving the password out of argv into PGPASSWORD."""
    params = conninfo_to_dict(conninfo)
    password = params.pop("password", None)
    dbname = params.pop("dbname", None)
    if dbname is not None:
        params["dbname"] = dbname
    # Pass only PATH, locale and PG* variables so S3 keys and tokens never leak to subprocesses.
    env = {
        key: value
        for key, value in os.environ.items()
        if key in _MINIMAL_ENV_KEYS or key.startswith("PG")
    }
    if password:
        env["PGPASSWORD"] = password
    return ["--dbname", make_conninfo(**params)], env


def _run(command: list[str], env: dict[str, str], description: str, *, timeout: int) -> None:
    """Execute a PostgreSQL CLI subprocess and wrap failures/timeouts as BackupError."""
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            env=env,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise BackupError(f"{description} timed out after {timeout}s") from exc
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()
        raise BackupError(f"{description} failed: {detail}")


def _pg_dump(settings: Settings, conninfo: str, destination: Path) -> None:
    """Run ``pg_dump --format=custom`` into ``destination``."""
    connection_args, env = _command_env(conninfo)
    _run(
        [
            settings.pg_dump,
            "--format=custom",
            "--no-password",
            f"--file={destination}",
            *connection_args,
        ],
        env,
        "pg_dump",
        timeout=settings.command_timeout_seconds,
    )


def _pg_restore(settings: Settings, conninfo: str, dump_path: Path) -> None:
    """Restore a custom-format dump without restoring ownership or ACL grants."""
    connection_args, env = _command_env(conninfo)
    _run(
        [
            settings.pg_restore,
            "--no-owner",
            "--no-acl",
            "--exit-on-error",
            *connection_args,
            str(dump_path),
        ],
        env,
        "pg_restore",
        timeout=settings.command_timeout_seconds,
    )


def pending_participants(settings: Settings) -> tuple[uuid.UUID, ...]:
    """Return sorted UUIDs of participants currently awaiting erasure."""
    with psycopg.connect(libpq_url(settings.database_url)) as connection:
        rows = connection.execute(
            "SELECT id FROM participant WHERE status::text = %s ORDER BY id",
            (PENDING_STATUS,),
        ).fetchall()
    return tuple(row[0] for row in rows)


def source_counts(
    settings: Settings, pending: tuple[uuid.UUID, ...] | None = None
) -> SourceCounts:
    """Count entries and media objects excluding any participants in ``pending``."""
    pending = pending_participants(settings) if pending is None else pending
    with psycopg.connect(libpq_url(settings.database_url)) as connection:
        if pending:
            entries = connection.execute(
                "SELECT count(*) FROM entry WHERE participant_id <> ALL(%s::uuid[])",
                (list(pending),),
            ).fetchone()[0]
            # LEFT JOIN keeps any media row without an entry rather than silently dropping it.
            media_objects = connection.execute(
                "SELECT count(*) FROM media_object AS media "
                "LEFT JOIN entry ON entry.id = media.entry_id "
                "WHERE entry.participant_id IS NULL "
                "OR entry.participant_id <> ALL(%s::uuid[])",
                (list(pending),),
            ).fetchone()[0]
        else:
            entries = connection.execute("SELECT count(*) FROM entry").fetchone()[0]
            media_objects = connection.execute("SELECT count(*) FROM media_object").fetchone()[0]
    return SourceCounts(
        pending_participants=pending,
        entries=int(entries),
        media_objects=int(media_objects),
    )


def _maintenance_conninfo(settings: Settings) -> str:
    """Connect to the ``postgres`` maintenance database to issue CREATE/DROP DATABASE."""
    params = conninfo_to_dict(libpq_url(settings.database_url))
    params["dbname"] = "postgres"
    return make_conninfo(**params)


def _temporary_database_created_at(
    name: str, stats_reset: datetime | None
) -> datetime | None:
    """Infer when a temporary DB was created from its name timestamp or pg_stat_database."""
    match = _TEMP_DB_PATTERN.match(name)
    if match:
        return datetime.strptime(match.group(1), "%Y%m%d%H%M%S").replace(tzinfo=UTC)
    if stats_reset is not None:
        return stats_reset.replace(tzinfo=UTC) if stats_reset.tzinfo is None else stats_reset
    return None


def cleanup_stale_temporary_databases(
    settings: Settings,
    *,
    older_than_seconds: int = 3600,
    now: datetime | None = None,
) -> int:
    """Drop leftover ``fieldnote_backup_*`` databases older than ``older_than_seconds``."""
    moment = now or datetime.now(UTC)
    cutoff = moment - timedelta(seconds=older_than_seconds)
    dropped = 0
    with psycopg.connect(_maintenance_conninfo(settings), autocommit=True) as connection:
        rows = connection.execute(
            "SELECT d.datname, s.stats_reset "
            "FROM pg_database AS d "
            "LEFT JOIN pg_stat_database AS s ON s.datid = d.oid "
            "WHERE d.datname LIKE %s",
            (f"{TEMP_DB_PREFIX}%",),
        ).fetchall()
        for datname, stats_reset in rows:
            created_at = _temporary_database_created_at(str(datname), stats_reset)
            if created_at is None or not (created_at < cutoff):
                continue
            logger.warning("dropping stale temporary backup database %s", datname)
            connection.execute(
                # FORCE drops the temp DB even if a leftover connection is still attached.
                sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(
                    sql.Identifier(str(datname))
                ),
            )
            dropped += 1
    return dropped


def _create_temporary_database(
    settings: Settings, *, now: datetime | None = None
) -> tuple[str, str]:
    """Create a uniquely named scratch database and return ``(name, conninfo)``."""
    moment = now or datetime.now(UTC)
    name = f"{TEMP_DB_PREFIX}{moment:%Y%m%d%H%M%S}_{uuid.uuid4().hex[:8]}"
    # CREATE/DROP DATABASE cannot run inside a transaction block, hence autocommit=True.
    with psycopg.connect(_maintenance_conninfo(settings), autocommit=True) as connection:
        connection.execute(
            sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)),
        )
    params = conninfo_to_dict(libpq_url(settings.database_url))
    params["dbname"] = name
    return name, make_conninfo(**params)


def _drop_temporary_database(settings: Settings, name: str) -> None:
    """Drop the scratch database created for filtered dumps."""
    with psycopg.connect(_maintenance_conninfo(settings), autocommit=True) as connection:
        connection.execute(
            sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)),
        )


def _delete_pending_participants(conninfo: str, pending: tuple[uuid.UUID, ...]) -> None:
    """Delete pending-erasure participants inside the scratch DB (FK cascades clean the rest)."""
    with psycopg.connect(conninfo) as connection:
        connection.execute(
            "DELETE FROM participant WHERE id = ANY(%s::uuid[])",
            (list(pending),),
        )
        connection.commit()


def _counts_for_conninfo(conninfo: str) -> tuple[int, int]:
    """Return raw ``(entries, media_objects)`` row counts for any database conninfo."""
    with psycopg.connect(conninfo) as connection:
        entries = connection.execute("SELECT count(*) FROM entry").fetchone()[0]
        media_objects = connection.execute("SELECT count(*) FROM media_object").fetchone()[0]
    return int(entries), int(media_objects)


def dump_database(
    settings: Settings,
    destination: Path,
    pending: tuple[uuid.UUID, ...],
) -> tuple[int, int] | None:
    """Write a custom-format dump that leaves out participants whose erasure is pending.

    PostgreSQL refuses ``CREATE DATABASE ... TEMPLATE`` while the source has sessions, so a
    pending erasure is handled by restoring the dump into a temporary database, deleting the
    participant rows (the foreign keys cascade) and dumping that database again. Returns exact
    ``(entries, media_objects)`` counts from the filtered database when one was created, or
    ``None`` for a direct dump.
    """
    destination = Path(destination)
    source_conninfo = libpq_url(settings.database_url)
    if not pending:
        _pg_dump(settings, source_conninfo, destination)
        return None

    # yes, this is a dump -> restore -> delete -> dump dance, Postgres won't let us TEMPLATE a live DB
    with tempfile.TemporaryDirectory(prefix="fieldnote-backup-") as temporary:
        full_dump = Path(temporary) / "full.dump"
        _pg_dump(settings, source_conninfo, full_dump)

        name, temporary_conninfo = _create_temporary_database(settings)
        try:
            try:
                _pg_restore(settings, temporary_conninfo, full_dump)
            finally:
                # Remove the unfiltered clear-text dump as soon as restore finishes.
                full_dump.unlink(missing_ok=True)
            _delete_pending_participants(temporary_conninfo, pending)
            counts = _counts_for_conninfo(temporary_conninfo)
            _pg_dump(settings, temporary_conninfo, destination)
            return counts
        finally:
            _drop_temporary_database(settings, name)


def restore_database(settings: Settings, dump_path: Path) -> None:
    """Restore a backup dump into the configured target database."""
    _pg_restore(settings, libpq_url(settings.database_url), Path(dump_path))


def restore_counts(settings: Settings) -> tuple[int, int]:
    """Read post-restore ``(entries, media_objects)`` totals for reporting."""
    return _counts_for_conninfo(libpq_url(settings.database_url))
