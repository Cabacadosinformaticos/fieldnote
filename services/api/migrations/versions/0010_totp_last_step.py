"""Track the last accepted TOTP step for each user.

Recording floor(unix_time / 30) prevents the same 6-digit code from being
replayed inside the +/- 1 step verification window (e.g. login then erasure).

Revision ID: 0010_totp_last_step
Revises: 0009_consent_snapshot
Create Date: 2026-12-09
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010_totp_last_step"
down_revision: str | Sequence[str] | None = "0009_consent_snapshot"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # BigInteger avoids 32-bit epoch math assumptions; stays NULL until first TOTP check.
    op.add_column("user_account", sa.Column("last_totp_step", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    # Drop TOTP replay-tracking column.
    op.drop_column("user_account", "last_totp_step")
