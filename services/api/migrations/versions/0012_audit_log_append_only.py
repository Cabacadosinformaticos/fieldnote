"""Enforce append-only behaviour on audit_log at the database layer (IN-008, NFR-43).

Blocks UPDATE, DELETE, and TRUNCATE via PostgreSQL triggers unless the session
sets `fieldnote.audit_maintenance = 'on'` for explicit maintenance runs.

Revision ID: 0012_audit_log_append_only
Revises: 0010_totp_last_step
Create Date: 2026-12-09
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0012_audit_log_append_only"
down_revision: str | Sequence[str] | None = "0010_totp_last_step"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Install the audit_log trigger function and attach row/statement triggers."""
    # Shared trigger function for both row-level UPDATE/DELETE and statement-level TRUNCATE.
    # Returning OLD on DELETE and NEW on UPDATE lets maintenance runs proceed when the flag is on.
    # o segundo argumento 'true' evita erro quando a variável de sessão não está definida
    op.execute(
        """
        CREATE OR REPLACE FUNCTION audit_log_prevent_modification()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            IF current_setting('fieldnote.audit_maintenance', true) = 'on' THEN
                IF TG_OP = 'DELETE' THEN
                    RETURN OLD;
                END IF;
                IF TG_OP = 'UPDATE' THEN
                    RETURN NEW;
                END IF;
                RETURN NULL;
            END IF;
            RAISE EXCEPTION 'audit_log is append only';
        END;
        $$;
        """
    )
    # Drop first so re-running the migration on a partially migrated DB stays idempotent.
    op.execute("DROP TRIGGER IF EXISTS trg_audit_log_no_update_delete ON audit_log")
    op.execute(
        """
        CREATE TRIGGER trg_audit_log_no_update_delete
        BEFORE UPDATE OR DELETE ON audit_log
        FOR EACH ROW
        EXECUTE FUNCTION audit_log_prevent_modification();
        """
    )
    # PostgreSQL only allows statement-level triggers on TRUNCATE, so it gets its own trigger.
    op.execute("DROP TRIGGER IF EXISTS trg_audit_log_no_truncate ON audit_log")
    op.execute(
        """
        CREATE TRIGGER trg_audit_log_no_truncate
        BEFORE TRUNCATE ON audit_log
        FOR EACH STATEMENT
        EXECUTE FUNCTION audit_log_prevent_modification();
        """
    )


def downgrade() -> None:
    """Drop the triggers before dropping the function they reference."""
    op.execute("DROP TRIGGER IF EXISTS trg_audit_log_no_truncate ON audit_log")
    op.execute("DROP TRIGGER IF EXISTS trg_audit_log_no_update_delete ON audit_log")
    op.execute("DROP FUNCTION IF EXISTS audit_log_prevent_modification()")
