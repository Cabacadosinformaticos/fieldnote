"""Tests for periodic maintenance tasks (PT-001: automatic closing of expired studies)."""

from datetime import UTC, date, datetime, time

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.maintenance import close_expired_studies
from app.models import Activity, AuditLog, Prompt, Study
from app.models.enums import AuditActorType, EntryType, PromptStatus, StudyStatus


def _configure(
    session: Session,
    study: Study,
    *,
    status: StudyStatus,
    ends_on: date | None,
    timezone: str = "Europe/Lisbon",
) -> Study:
    study.status = status
    study.ends_on = ends_on
    study.timezone = timezone
    session.commit()
    return study


def test_closes_yesterdays_study_writes_system_audit_and_is_idempotent(
    session: Session, make_study, make_participant
) -> None:
    now = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)
    expired = _configure(
        session,
        make_study(title="Ended yesterday"),
        status=StudyStatus.RUNNING,
        ends_on=date(2026, 11, 15),
    )
    participant = make_participant(expired)
    activity = Activity(
        study_id=expired.id,
        title="Walk",
        entry_types=[EntryType.TEXT.value],
        prompts_per_day=1,
        window_start=time(8, 0),
        window_end=time(20, 0),
        min_gap_minutes=30,
        expected_minutes=3,
    )
    session.add(activity)
    session.flush()
    prompt = Prompt(
        participant_id=participant.id,
        activity_id=activity.id,
        plan_date=date(2026, 11, 15),
        occurrence=0,
        scheduled_at=datetime(2026, 11, 15, 12, 0, tzinfo=UTC),
        status=PromptStatus.PLANNED,
    )
    session.add(prompt)
    session.commit()

    assert close_expired_studies(session, now) == 1

    session.expire_all()
    assert session.get(Study, expired.id).status == StudyStatus.CLOSED
    # Planned prompts stay untouched when the study closes automatically.
    assert session.get(Prompt, prompt.id).status == PromptStatus.PLANNED

    audits = session.scalars(
        select(AuditLog).where(
            AuditLog.action == "study_closed",
            AuditLog.target == str(expired.id),
        )
    ).all()
    assert len(audits) == 1
    assert audits[0].actor_type == AuditActorType.SYSTEM
    assert audits[0].actor_id is None
    assert audits[0].details == {"study_id": str(expired.id), "reason": "ends_on_passed"}

    # Second call does nothing and writes no duplicate audit row.
    assert close_expired_studies(session, now) == 0
    audits_after = session.scalars(
        select(AuditLog).where(
            AuditLog.action == "study_closed",
            AuditLog.target == str(expired.id),
        )
    ).all()
    assert len(audits_after) == 1


def test_keeps_studies_ending_today_or_tomorrow_and_ignores_draft_closed_and_null_end(
    session: Session, make_study
) -> None:
    now = datetime(2026, 11, 15, 10, 0, tzinfo=UTC)
    today = _configure(
        session,
        make_study(title="Ends today"),
        status=StudyStatus.RUNNING,
        ends_on=date(2026, 11, 15),
    )
    tomorrow = _configure(
        session,
        make_study(title="Ends tomorrow"),
        status=StudyStatus.RUNNING,
        ends_on=date(2026, 11, 16),
    )
    no_end = _configure(
        session,
        make_study(title="Open-ended"),
        status=StudyStatus.RUNNING,
        ends_on=None,
    )
    draft = _configure(
        session,
        make_study(title="Old draft"),
        status=StudyStatus.DRAFT,
        ends_on=date(2026, 11, 1),
    )
    already_closed = _configure(
        session,
        make_study(title="Already closed"),
        status=StudyStatus.CLOSED,
        ends_on=date(2026, 11, 1),
    )

    assert close_expired_studies(session, now) == 0

    session.expire_all()
    assert session.get(Study, today.id).status == StudyStatus.RUNNING
    assert session.get(Study, tomorrow.id).status == StudyStatus.RUNNING
    assert session.get(Study, no_end.id).status == StudyStatus.RUNNING
    assert session.get(Study, draft.id).status == StudyStatus.DRAFT
    assert session.get(Study, already_closed.id).status == StudyStatus.CLOSED
    assert session.scalars(select(AuditLog).where(AuditLog.action == "study_closed")).all() == []


def test_close_expired_studies_respects_each_studys_timezone(
    session: Session, make_study
) -> None:
    # At 13:00 UTC on Nov 15: Lisbon is still Nov 15 (13:00 WET), Auckland is Nov 16 (02:00 NZDT).
    now = datetime(2026, 11, 15, 13, 0, tzinfo=UTC)
    auckland = _configure(
        session,
        make_study(title="Auckland study"),
        status=StudyStatus.RUNNING,
        ends_on=date(2026, 11, 15),
        timezone="Pacific/Auckland",
    )
    lisbon = _configure(
        session,
        make_study(title="Lisbon study"),
        status=StudyStatus.RUNNING,
        ends_on=date(2026, 11, 15),
        timezone="Europe/Lisbon",
    )

    assert close_expired_studies(session, now) == 1

    session.expire_all()
    assert session.get(Study, auckland.id).status == StudyStatus.CLOSED
    assert session.get(Study, lisbon.id).status == StudyStatus.RUNNING
