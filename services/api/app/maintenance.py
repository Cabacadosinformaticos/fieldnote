"""Periodic maintenance tasks run by the erasure job.

Kept separate from erasure logic so scheduled housekeeping tasks (closing finished studies and
future periodic clean-ups) live in one small module and commit independently.
"""

from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Study
from app.models.enums import StudyStatus
from app.security.audit import record


def _today_in(timezone_name: str, now: datetime) -> date:
    moment = now if now.tzinfo is not None else now.replace(tzinfo=UTC)
    try:
        timezone = ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError:
        timezone = ZoneInfo("UTC")
    return moment.astimezone(timezone).date()


def close_expired_studies(session: Session, now: datetime | None = None) -> int:
    """Close running studies whose end date has passed in their own timezone (PT-001, D2).

    Each candidate is locked individually with ``FOR UPDATE SKIP LOCKED`` and committed on its own,
    so concurrent replicas never close the same study twice and one commit cannot release another
    study's lock. Planned prompts are left untouched; the scheduler already stops at ``ends_on``.
    """
    moment = now or datetime.now(UTC)
    candidates = session.execute(
        select(Study.id, Study.ends_on, Study.timezone)
        .where(Study.status == StudyStatus.RUNNING, Study.ends_on.is_not(None))
        .order_by(Study.ends_on, Study.id)
    ).all()
    expired_ids = [
        study_id
        for study_id, ends_on, tz_name in candidates
        if ends_on is not None and ends_on < _today_in(tz_name, moment)
    ]

    closed = 0
    for study_id in expired_ids:
        study = session.scalar(
            select(Study)
            .where(
                Study.id == study_id,
                Study.status == StudyStatus.RUNNING,
                Study.ends_on.is_not(None),
            )
            .with_for_update(skip_locked=True)
        )
        # Re-check after locking in case another replica closed it or the owner extended ends_on.
        if (
            study is None
            or study.ends_on is None
            or study.ends_on >= _today_in(study.timezone, moment)
        ):
            continue
        study.status = StudyStatus.CLOSED
        record(
            session,
            None,
            "study_closed",
            target=str(study.id),
            details={"study_id": str(study.id), "reason": "ends_on_passed"},
        )
        session.commit()
        closed += 1
    return closed
