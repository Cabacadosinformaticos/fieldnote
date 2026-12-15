"""ORM models for studies, research team memberships, activities, questions and tags."""

import uuid
from datetime import date, time

from sqlalchemy import (
    ARRAY,
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    Integer,
    LargeBinary,
    Text,
    Time,
    Uuid,
)

# Aliased to sa_text so SQL text() expressions never clash with ``text`` columns below.
from sqlalchemy import (
    text as sa_text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.enums import (
    QuestionKind,
    ScheduleStyle,
    StudyKind,
    StudyRole,
    StudyStatus,
    TodayFreeEntryDisplay,
    question_kind,
    schedule_style,
    study_kind,
    study_role,
    study_status,
    today_free_entry_display,
)


class Study(Base):
    """Research study configuration, schedule limits and per-study device HMAC salt."""

    __tablename__ = "study"
    __table_args__ = (CheckConstraint("octet_length(device_salt) = 32", name="device_salt_length"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    title: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    kind: Mapped[StudyKind] = mapped_column(
        study_kind, server_default=sa_text("'participants'"), default=StudyKind.PARTICIPANTS
    )
    status: Mapped[StudyStatus] = mapped_column(study_status, server_default=sa_text("'draft'"))
    starts_on: Mapped[date | None] = mapped_column(Date)
    ends_on: Mapped[date | None] = mapped_column(Date)
    timezone: Mapped[str] = mapped_column(Text)
    max_prompts_per_day: Mapped[int] = mapped_column(Integer)
    max_prompts_per_slot: Mapped[int] = mapped_column(Integer)
    schedule_style: Mapped[ScheduleStyle] = mapped_column(schedule_style)
    today_free_entry_display: Mapped[TodayFreeEntryDisplay] = mapped_column(
        today_free_entry_display,
        server_default=sa_text("'both'"),
        default=TodayFreeEntryDisplay.BOTH,
    )
    device_salt: Mapped[bytes] = mapped_column(LargeBinary(32))
    consent_text: Mapped[str | None] = mapped_column(Text)
    consent_version: Mapped[int] = mapped_column(
        Integer, server_default=sa_text("1"), default=1
    )


class StudyMember(Base):
    """Links a researcher account to a study with a role (PI, co-investigator or member)."""

    __tablename__ = "study_member"

    study_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("study.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user_account.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[StudyRole] = mapped_column(study_role)


class Activity(Base):
    """Data collection protocol within a study (entry types, scale/choices and daily window)."""

    __tablename__ = "activity"
    __table_args__ = (
        CheckConstraint(
            "cardinality(entry_types) >= 1 AND "
            "entry_types <@ "
            "ARRAY['text', 'photo', 'video', 'audio', 'scale', 'choice', 'drawing']::text[]",
            name="entry_types_valid",
        ),
        CheckConstraint(
            "options IS NULL OR NOT options ? 'scale_type' OR "
            "options->>'scale_type' IN ('numbers', 'faces', 'text', 'slider')",
            name="scale_type_valid",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    study_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("study.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(Text)
    instructions: Mapped[str | None] = mapped_column(Text)
    entry_types: Mapped[list[str]] = mapped_column(ARRAY(Text))
    options: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    prompts_per_day: Mapped[int] = mapped_column(Integer)
    window_start: Mapped[time] = mapped_column(Time)
    window_end: Mapped[time] = mapped_column(Time)
    min_gap_minutes: Mapped[int] = mapped_column(Integer)
    capture_location: Mapped[bool] = mapped_column(Boolean, server_default=sa_text("false"))
    track_route: Mapped[bool] = mapped_column(Boolean, server_default=sa_text("false"))
    allow_free_entries: Mapped[bool] = mapped_column(Boolean, server_default=sa_text("false"))
    max_free_entries_per_day: Mapped[int | None] = mapped_column(Integer)
    expected_minutes: Mapped[int] = mapped_column(Integer)


class StudyQuestion(Base):
    """Onboarding question shown to participants before consent."""

    __tablename__ = "study_question"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    study_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("study.id", ondelete="CASCADE"), index=True
    )
    position: Mapped[int] = mapped_column(Integer)
    kind: Mapped[QuestionKind] = mapped_column(question_kind)
    text: Mapped[str] = mapped_column(Text)
    options: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=sa_text("'{}'::text[]"))


class Tag(Base):
    """Study-scoped label researchers attach to entries during coding/analysis."""

    __tablename__ = "tag"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    study_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("study.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(Text)


__all__ = ["Activity", "Study", "StudyMember", "StudyQuestion", "Tag"]
