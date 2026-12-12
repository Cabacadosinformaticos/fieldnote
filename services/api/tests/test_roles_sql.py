"""Static checks for infra/deploy/postgres/roles.sql (IN-008)."""

import re
from pathlib import Path

ROLES_SQL = Path(__file__).resolve().parents[3] / "infra" / "deploy" / "postgres" / "roles.sql"

EXPECTED_ROLES = (
    ("fieldnote_api", ":'api_password'"),
    ("fieldnote_scheduler", ":'scheduler_password'"),
    ("fieldnote_media_worker", ":'media_worker_password'"),
    ("fieldnote_backup", ":'backup_password'"),
)


def _sql_text() -> str:
    """Read the Postgres roles provisioning script from infra/deploy/postgres."""
    assert ROLES_SQL.is_file(), f"missing {ROLES_SQL}"
    return ROLES_SQL.read_text(encoding="utf-8")


def test_roles_sql_has_guarded_create_role_for_each_service() -> None:
    """Verify every service role uses an idempotent CREATE ROLE guard and psql password var."""
    sql = _sql_text()

    for role, password_var in EXPECTED_ROLES:
        # Each role must be created with a NOT EXISTS pg_roles guard and a psql variable password.
        pattern = re.compile(
            rf"CREATE ROLE {role}\b[^;]*?{re.escape(password_var)}"
            rf"[^;]*?WHERE NOT EXISTS\s*\(\s*SELECT 1 FROM pg_roles WHERE rolname = '{role}'\s*\)",
            re.IGNORECASE | re.DOTALL,
        )
        assert pattern.search(sql), f"missing idempotent CREATE ROLE guard for {role}"


def test_roles_sql_revokes_audit_log_mutations() -> None:
    """Ensure no service role can UPDATE, DELETE, or TRUNCATE public.audit_log."""
    sql = _sql_text()

    for role, _ in EXPECTED_ROLES:
        pattern = re.compile(
            r"REVOKE\s+UPDATE,\s*DELETE,\s*TRUNCATE\s+ON\s+TABLE\s+public\.audit_log"
            rf"\s+FROM\s+{role}\b",
            re.IGNORECASE,
        )
        assert pattern.search(sql), f"missing audit_log UPDATE/DELETE/TRUNCATE revoke for {role}"


def test_roles_sql_grants_createdb_only_to_backup() -> None:
    """Verify only fieldnote_backup gets CREATEDB while runtime roles stay NOCREATEDB."""
    sql = _sql_text()

    assert re.search(r"CREATE ROLE fieldnote_backup\b[^\n]*\bCREATEDB\b", sql)
    for role in ("fieldnote_api", "fieldnote_scheduler", "fieldnote_media_worker"):
        assert re.search(rf"CREATE ROLE {role}\b[^\n]*\bNOCREATEDB\b", sql)
