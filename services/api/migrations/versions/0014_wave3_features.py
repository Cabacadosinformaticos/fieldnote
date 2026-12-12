"""Add field notes, route and weather context, and activity templates.

Extends entry types with 'drawing', attaches optional GPS routes, weather
snapshots, and gallery provenance to entries, and adds researcher field notes
(with ordered media) plus reusable activity templates.

Revision ID: 0014_wave3_features
Revises: 0013_participant_left_at
Create Date: 2026-12-09
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0014_wave3_features"
down_revision: str | Sequence[str] | None = "0013_participant_left_at"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Extend entry/activity schemas and create field_note, field_note_media, activity_template."""
    # o Postgres exige commit antes de usar o novo valor do enum
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE entry_type ADD VALUE IF NOT EXISTS 'drawing'")

    # Replace the activity CHECK constraint to allow 'drawing' in entry_types[].
    op.drop_constraint(op.f("ck_activity_entry_types_valid"), "activity", type_="check")
    op.create_check_constraint(
        op.f("ck_activity_entry_types_valid"),
        "activity",
        "cardinality(entry_types) >= 1 AND entry_types <@ "
        "ARRAY['text', 'photo', 'video', 'audio', 'scale', 'choice', 'drawing']::text[]",
    )
    op.add_column(
        "activity",
        sa.Column("track_route", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )

    op.add_column("entry", sa.Column("route", postgresql.JSONB(), nullable=True))
    op.add_column("entry", sa.Column("weather", postgresql.JSONB(), nullable=True))
    op.add_column(
        "entry",
        sa.Column("from_gallery", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.add_column("entry", sa.Column("captured_at", sa.DateTime(timezone=True), nullable=True))
    # Bound GPS routes to 2000 points and require weather to be a JSON object when present.
    op.create_check_constraint(
        "route_valid",
        "entry",
        "route IS NULL OR "
        "(jsonb_typeof(route) = 'array' AND jsonb_array_length(route) <= 2000)",
    )
    op.create_check_constraint(
        "weather_valid",
        "entry",
        "weather IS NULL OR jsonb_typeof(weather) = 'object'",
    )

    # Private researcher field journal entries, independent of any study.
    op.create_table(
        "field_note",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_user_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("body", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("taken_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        # Enforce all-or-nothing WGS-84 coordinates so half-empty lat/lon pairs are rejected.
        sa.CheckConstraint(
            "(latitude IS NULL AND longitude IS NULL) OR "
            "(latitude IS NOT NULL AND longitude IS NOT NULL AND "
            "latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)",
            name=op.f("ck_field_note_coordinates_valid"),
        ),
        sa.ForeignKeyConstraint(
            ["owner_user_id"],
            ["user_account.id"],
            name=op.f("fk_field_note_owner_user_id_user_account"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_field_note")),
    )
    op.create_index(op.f("ix_field_note_owner_user_id"), "field_note", ["owner_user_id"])
    # Composite index matches the researcher field-notes timeline query (owner + newest/range).
    op.create_index(
        "ix_field_note_owner_user_id_taken_at", "field_note", ["owner_user_id", "taken_at"]
    )

    # One media_object cannot be attached to multiple field notes (unique constraint on media_object_id).
    op.create_table(
        "field_note_media",
        sa.Column("field_note_id", sa.Uuid(), nullable=False),
        sa.Column("media_object_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["field_note_id"],
            ["field_note.id"],
            name=op.f("fk_field_note_media_field_note_id_field_note"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["media_object_id"],
            ["media_object.id"],
            name=op.f("fk_field_note_media_media_object_id_media_object"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "field_note_id", "media_object_id", name=op.f("pk_field_note_media")
        ),
        sa.UniqueConstraint("media_object_id", name=op.f("uq_field_note_media_media_object_id")),
    )

    # Reusable activity presets saved per researcher.
    op.create_table(
        "activity_template",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("owner_user_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("payload", postgresql.JSONB(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.CheckConstraint(
            "jsonb_typeof(payload) = 'object'", name=op.f("ck_activity_template_payload_object")
        ),
        sa.ForeignKeyConstraint(
            ["owner_user_id"],
            ["user_account.id"],
            name=op.f("fk_activity_template_owner_user_id_user_account"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_activity_template")),
    )
    op.create_index(
        op.f("ix_activity_template_owner_user_id"), "activity_template", ["owner_user_id"]
    )
    # Functional unique index prevents case-variant duplicate template names for the same owner.
    op.create_index(
        "uq_activity_template_owner_name",
        "activity_template",
        ["owner_user_id", sa.text("lower(name)")],
        unique=True,
    )


def downgrade() -> None:
    """Revert wave 3 tables, columns, and the 'drawing' enum value if unused."""
    # Fail loudly before touching anything if live rows still reference 'drawing'.
    connection = op.get_bind()
    has_drawing_entries = connection.scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM entry WHERE entry_type = 'drawing')")
    )
    has_drawing_activities = connection.scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM activity "
            "WHERE entry_types @> ARRAY['drawing']::text[])"
        )
    )
    if has_drawing_entries or has_drawing_activities:
        raise RuntimeError(
            "Cannot downgrade 0014 while entries or activities use drawing; migrate that data first."
        )

    op.drop_index("uq_activity_template_owner_name", table_name="activity_template")
    op.drop_index(op.f("ix_activity_template_owner_user_id"), table_name="activity_template")
    op.drop_table("activity_template")
    op.drop_table("field_note_media")
    op.drop_index("ix_field_note_owner_user_id_taken_at", table_name="field_note")
    op.drop_index(op.f("ix_field_note_owner_user_id"), table_name="field_note")
    op.drop_table("field_note")

    op.drop_constraint(op.f("ck_entry_route_valid"), "entry", type_="check")
    op.drop_constraint(op.f("ck_entry_weather_valid"), "entry", type_="check")
    op.drop_column("entry", "captured_at")
    op.drop_column("entry", "from_gallery")
    op.drop_column("entry", "weather")
    op.drop_column("entry", "route")
    op.drop_column("activity", "track_route")

    op.drop_constraint(op.f("ck_activity_entry_types_valid"), "activity", type_="check")
    op.create_check_constraint(
        op.f("ck_activity_entry_types_valid"),
        "activity",
        "cardinality(entry_types) >= 1 AND entry_types <@ "
        "ARRAY['text', 'photo', 'video', 'audio', 'scale', 'choice']::text[]",
    )
    # Postgres still has no DROP VALUE for enums, so we do the rename-create-cast-drop dance.
    op.execute("ALTER TYPE entry_type RENAME TO entry_type_with_drawing")
    op.execute(
        "CREATE TYPE entry_type AS ENUM ('text', 'photo', 'video', 'audio', 'scale', 'choice')"
    )
    op.execute(
        "ALTER TABLE entry ALTER COLUMN entry_type TYPE entry_type "
        "USING entry_type::text::entry_type"
    )
    op.execute("DROP TYPE entry_type_with_drawing")
