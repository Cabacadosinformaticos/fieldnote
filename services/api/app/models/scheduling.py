"""ORM models shared by the API and scheduler: prompts, plan runs, requests and leases."""

import uuid
from datetime import date, datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.enums import (
    PromptStatus,
    UnplannedReason,
    prompt_status,
    unplanned_reason,
)


class Prompt(Base):
    """One scheduled (or unplanned) prompt occurrence for a participant on a local date."""

    __tablename__ = "prompt"
    __table_args__ = (
        UniqueConstraint(
            "participant_id",
            "activity_id",
            "plan_date",
            "occurrence",
            name="uq_prompt_participant_activity_plan_date_occurrence",
        ),
        # se o unplanned_reason existir, o estado tem de ser mesmo unplanned
        CheckConstraint(
            "unplanned_reason IS NULL OR status = 'unplanned'",
            name="unplanned_reason_matches_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    activity_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("activity.id", ondelete="CASCADE"), index=True
    )
    participant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("participant.id", ondelete="CASCADE"), index=True
    )
    plan_date: Mapped[date] = mapped_column(Date)
    occurrence: Mapped[int] = mapped_column(Integer)
    scheduled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    shown_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    opened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[PromptStatus] = mapped_column(prompt_status)
    unplanned_reason: Mapped[UnplannedReason | None] = mapped_column(unplanned_reason)


class PlanRun(Base):
    """Metrics and termination reason recorded each time the scheduler solves a study day."""

    __tablename__ = "plan_run"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    study_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("study.id", ondelete="CASCADE"), index=True
    )
    plan_date: Mapped[date] = mapped_column(Date)
    finished: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    nodes_expanded: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    planned: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    unplanned: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    solve_ms: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )
    # Best plan score and, when the search stopped early, why (the scheduler's CutReason).
    score: Mapped[float | None] = mapped_column(Float)
    cut_reason: Mapped[str | None] = mapped_column(Text)


class PromptRequest(Base):
    """A researcher's request to send an activity now, outside the nightly plan.

    The scheduler turns each pending row into a prompt at the first slot that satisfies the
    plan's hard constraints, or marks it ``unplanned`` with the constraint that blocked it.
    Immediate prompts use ``occurrence >= 1000`` so they never collide with planned ones.
    """

    __tablename__ = "prompt_request"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'planned', 'unplanned')", name="ck_prompt_request_status"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    study_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("study.id", ondelete="CASCADE"), index=True
    )
    activity_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("activity.id", ondelete="CASCADE"))
    participant_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("participant.id", ondelete="CASCADE"), index=True
    )
    requested_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user_account.id", ondelete="SET NULL")
    )
    requested_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()")
    )
    status: Mapped[str] = mapped_column(Text, server_default=text("'pending'"))
    prompt_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("prompt.id", ondelete="SET NULL")
    )
    reason: Mapped[str | None] = mapped_column(Text)
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class LeaderLease(Base):
    """Database lease ensuring only one scheduler replica plans and dispatches at a time."""

    __tablename__ = "leader_lease"

    name: Mapped[str] = mapped_column(Text, primary_key=True)
    holder: Mapped[str | None] = mapped_column(Text)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
