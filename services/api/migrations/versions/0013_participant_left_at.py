"""Track when a participant leaves a study so the return screen can show the real date (AP-040).

Revision ID: 0013_participant_left_at
Revises: 0012_audit_log_append_only
Create Date: 2026-12-09
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013_participant_left_at"
down_revision: str | Sequence[str] | None = "0012_audit_log_append_only"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # tiny migration, big relief when a participant asks which date we recorded
    # Populated only when a participant withdraws or is removed; stays NULL for active rows.
    op.add_column("participant", sa.Column("left_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    # Remove participant departure timestamp.
    op.drop_column("participant", "left_at")
