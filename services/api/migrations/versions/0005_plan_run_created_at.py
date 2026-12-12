"""Record when a plan run was calculated

Revision ID: 0005_plan_run_created_at
Revises: 0004_totp_confirm_account_links
Create Date: 2026-11-05 00:00:00.000000

Lets the portal and scheduler diagnostics order multiple solver runs for the
same plan_date (for instance after a participant edits their availability).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005_plan_run_created_at"
down_revision: str | Sequence[str] | None = "0004_totp_confirm_account_links"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Backfills existing plan_run rows with the migration timestamp via server_default.
    op.add_column(
        "plan_run",
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    )


def downgrade() -> None:
    # Remove the run calculation timestamp.
    op.drop_column("plan_run", "created_at")
