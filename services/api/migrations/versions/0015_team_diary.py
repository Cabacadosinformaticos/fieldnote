"""Add study.kind and team field diary tables (pairings, devices, tabs, notes, media).

Revision ID: 0015_team_diary
Revises: 0014_wave3_features
Create Date: 2026-12-14
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0015_team_diary"
down_revision: str | Sequence[str] | None = "0014_wave3_features"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create study_kind enum, add study.kind, and create team diary tables."""
    study_kind_enum = postgresql.ENUM("participants", "team", name="study_kind")
    study_kind_enum.create(op.get_bind(), checkfirst=True)
    op.add_column(
        "study",
        sa.Column(
            "kind",
            postgresql.ENUM("participants", "team", name="study_kind", create_type=False),
            server_default=sa.text("'participants'"),
            nullable=False,
        ),
    )

    op.create_table(
        "team_device",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("study_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("label", sa.Text(), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "char_length(label) BETWEEN 1 AND 80", name=op.f("ck_team_device_label_length")
        ),
        sa.ForeignKeyConstraint(
            ["study_id"],
            ["study.id"],
            name=op.f("fk_team_device_study_id_study"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user_account.id"],
            name=op.f("fk_team_device_user_id_user_account"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_team_device")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_team_device_token_hash")),
    )
    op.create_index(op.f("ix_team_device_study_id"), "team_device", ["study_id"])
    op.create_index(op.f("ix_team_device_user_id"), "team_device", ["user_id"])

    op.create_table(
        "team_pairing",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("study_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("code_hash", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["study_id"],
            ["study.id"],
            name=op.f("fk_team_pairing_study_id_study"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["user_account.id"],
            name=op.f("fk_team_pairing_user_id_user_account"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_team_pairing")),
        sa.UniqueConstraint("code_hash", name=op.f("uq_team_pairing_code_hash")),
    )
    op.create_index(op.f("ix_team_pairing_study_id"), "team_pairing", ["study_id"])
    op.create_index(op.f("ix_team_pairing_user_id"), "team_pairing", ["user_id"])

    op.create_table(
        "diary_tab",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("study_id", sa.Uuid(), nullable=False),
        sa.Column("owner_user_id", sa.Uuid(), nullable=True),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("position", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "char_length(name) BETWEEN 1 AND 60", name=op.f("ck_diary_tab_name_length")
        ),
        sa.ForeignKeyConstraint(
            ["owner_user_id"],
            ["user_account.id"],
            name=op.f("fk_diary_tab_owner_user_id_user_account"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["study_id"],
            ["study.id"],
            name=op.f("fk_diary_tab_study_id_study"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_diary_tab")),
    )
    op.create_index(op.f("ix_diary_tab_study_id"), "diary_tab", ["study_id"])
    op.create_index(op.f("ix_diary_tab_owner_user_id"), "diary_tab", ["owner_user_id"])
    op.create_index(
        "ix_diary_tab_study_id_updated_at", "diary_tab", ["study_id", "updated_at"]
    )

    op.create_table(
        "diary_note",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("study_id", sa.Uuid(), nullable=False),
        sa.Column("tab_id", sa.Uuid(), nullable=False),
        sa.Column("author_user_id", sa.Uuid(), nullable=True),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("body", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("taken_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("latitude", sa.Double(), nullable=True),
        sa.Column("longitude", sa.Double(), nullable=True),
        sa.Column("accuracy_m", sa.Double(), nullable=True),
        sa.Column("weather", postgresql.JSONB(), nullable=True),
        sa.Column(
            "marks", postgresql.JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False
        ),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("updated_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "kind IN ('note', 'conversation')", name=op.f("ck_diary_note_kind_valid")
        ),
        sa.CheckConstraint("char_length(title) <= 200", name=op.f("ck_diary_note_title_length")),
        sa.CheckConstraint("char_length(body) <= 50000", name=op.f("ck_diary_note_body_length")),
        sa.CheckConstraint(
            "(latitude IS NULL AND longitude IS NULL) OR "
            "(latitude IS NOT NULL AND longitude IS NOT NULL AND "
            "latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)",
            name=op.f("ck_diary_note_coordinates_valid"),
        ),
        sa.CheckConstraint(
            "weather IS NULL OR jsonb_typeof(weather) = 'object'",
            name=op.f("ck_diary_note_weather_valid"),
        ),
        sa.CheckConstraint(
            "jsonb_typeof(marks) = 'array'", name=op.f("ck_diary_note_marks_valid")
        ),
        sa.ForeignKeyConstraint(
            ["author_user_id"],
            ["user_account.id"],
            name=op.f("fk_diary_note_author_user_id_user_account"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["study_id"],
            ["study.id"],
            name=op.f("fk_diary_note_study_id_study"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tab_id"],
            ["diary_tab.id"],
            name=op.f("fk_diary_note_tab_id_diary_tab"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_user_id"],
            ["user_account.id"],
            name=op.f("fk_diary_note_updated_by_user_id_user_account"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_diary_note")),
    )
    op.create_index(
        "ix_diary_note_study_id_updated_at", "diary_note", ["study_id", "updated_at"]
    )
    op.create_index("ix_diary_note_tab_id", "diary_note", ["tab_id"])

    op.create_table(
        "diary_note_media",
        sa.Column("note_id", sa.Uuid(), nullable=False),
        sa.Column("media_object_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["media_object_id"],
            ["media_object.id"],
            name=op.f("fk_diary_note_media_media_object_id_media_object"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["note_id"],
            ["diary_note.id"],
            name=op.f("fk_diary_note_media_note_id_diary_note"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("note_id", "media_object_id", name=op.f("pk_diary_note_media")),
        sa.UniqueConstraint("media_object_id", name=op.f("uq_diary_note_media_media_object_id")),
    )


def downgrade() -> None:
    """Drop team diary tables, study.kind, and the study_kind enum."""
    op.drop_table("diary_note_media")
    op.drop_index("ix_diary_note_tab_id", table_name="diary_note")
    op.drop_index("ix_diary_note_study_id_updated_at", table_name="diary_note")
    op.drop_table("diary_note")
    op.drop_index("ix_diary_tab_study_id_updated_at", table_name="diary_tab")
    op.drop_index(op.f("ix_diary_tab_owner_user_id"), table_name="diary_tab")
    op.drop_index(op.f("ix_diary_tab_study_id"), table_name="diary_tab")
    op.drop_table("diary_tab")
    op.drop_index(op.f("ix_team_pairing_user_id"), table_name="team_pairing")
    op.drop_index(op.f("ix_team_pairing_study_id"), table_name="team_pairing")
    op.drop_table("team_pairing")
    op.drop_index(op.f("ix_team_device_user_id"), table_name="team_device")
    op.drop_index(op.f("ix_team_device_study_id"), table_name="team_device")
    op.drop_table("team_device")
    op.drop_column("study", "kind")
    postgresql.ENUM("participants", "team", name="study_kind").drop(op.get_bind(), checkfirst=True)
