"""Add immediate prompt requests and keep the plan score and cut reason

A researcher can ask for an activity to be sent now to some participants. The API stores the
request; the scheduler picks it up, finds the first slot that satisfies the same hard
constraints as the nightly plan and creates the prompt, or records why it could not.
Also records solver score and early-stop reason on plan_run for diagnostics.

Revision ID: 0008_prompt_requests_plan_run
Revises: 0007_names_origin_requests
Create Date: 2026-11-16 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008_prompt_requests_plan_run"
down_revision: str | Sequence[str] | None = "0007_names_origin_requests"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create prompt_request with its pending partial index and extend plan_run."""
    op.create_table(
        "prompt_request",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "study_id", sa.Uuid(), sa.ForeignKey("study.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column(
            "activity_id",
            sa.Uuid(),
            sa.ForeignKey("activity.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "participant_id",
            sa.Uuid(),
            sa.ForeignKey("participant.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "requested_by",
            sa.Uuid(),
            sa.ForeignKey("user_account.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "requested_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("status", sa.Text(), server_default=sa.text("'pending'"), nullable=False),
        sa.Column(
            "prompt_id", sa.Uuid(), sa.ForeignKey("prompt.id", ondelete="SET NULL"), nullable=True
        ),  # SET NULL preserves the request history even if the prompt is later deleted
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("processed_at", sa.DateTime(timezone=True), nullable=True),
        # Terminal states match the two scheduler outcomes for an immediate request.
        sa.CheckConstraint(
            "status IN ('pending', 'planned', 'unplanned')", name="ck_prompt_request_status"
        ),
    )
    op.create_index("ix_prompt_request_study_id", "prompt_request", ["study_id"])
    op.create_index("ix_prompt_request_participant_id", "prompt_request", ["participant_id"])
    # The scheduler polls only the pending rows, every few seconds; partial index keeps scans tiny.
    op.create_index(
        "ix_prompt_request_pending",
        "prompt_request",
        ["requested_at"],
        postgresql_where=sa.text("status = 'pending'"),
    )
    # Branch-and-bound objective value and why search stopped (e.g. node_budget or timeout).
    op.add_column("plan_run", sa.Column("score", sa.Float(), nullable=True))
    op.add_column("plan_run", sa.Column("cut_reason", sa.Text(), nullable=True))


def downgrade() -> None:
    """Drop plan_run solver metadata and the prompt_request table."""
    op.drop_column("plan_run", "cut_reason")
    op.drop_column("plan_run", "score")
    op.drop_index("ix_prompt_request_pending", table_name="prompt_request")
    op.drop_index("ix_prompt_request_participant_id", table_name="prompt_request")
    op.drop_index("ix_prompt_request_study_id", table_name="prompt_request")
    op.drop_table("prompt_request")
