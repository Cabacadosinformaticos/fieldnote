"""Add study consent version, stored consent snapshots and per-IP invite attempt log.

Revision ID: 0009_consent_snapshot
Revises: 0008_prompt_requests_plan_run
Create Date: 2026-12-09 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009_consent_snapshot"
down_revision: str | Sequence[str] | None = "0008_prompt_requests_plan_run"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "study",
        sa.Column("consent_version", sa.Integer(), server_default=sa.text("1"), nullable=False),
    )
    op.add_column("consent", sa.Column("text", sa.Text(), nullable=True))
    op.create_table(
        "invite_attempt",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("ip_hash", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    )
    # Looked up on every invite check by hashed IP within the sliding window.
    op.create_index(
        "ix_invite_attempt_ip_hash_created_at",
        "invite_attempt",
        ["ip_hash", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_invite_attempt_ip_hash_created_at", table_name="invite_attempt")
    op.drop_table("invite_attempt")
    op.drop_column("consent", "text")
    op.drop_column("study", "consent_version")
