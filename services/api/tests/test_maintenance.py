"""Tests for periodic maintenance tasks (PT-001: automatic closing of expired studies)."""

from datetime import UTC, date, datetime, time, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import erasure_job
from app import maintenance as maintenance_module
from app.maintenance import (
    close_expired_studies,
    decline_expired_code_participants,
    delete_expired_email_codes,
    delete_stale_pending_media,
    expire_pool_invitations,
    prune_published_outbox,
)
from app.models import (
    AccountEmailCode,
    Activity,
    AuditLog,
    Availability,
    Consent,
    InviteCode,
    MediaObject,
    OutboxEvent,
    Participant,
    PoolInvitation,
    Prompt,
    Study,
    StudyAnswer,
)
from app.models.enums import (
    AuditActorType,
    EmailCodePurpose,
    EntryType,
    InviteCodeKind,
    MediaStatus,
    ParticipantStatus,
    PoolInvitationStatus,
    PromptStatus,
    QuestionKind,
    StudyStatus,
)
from app.services import storage


def _configure(
    session: Session,
    study: Study,
    *,
    status: StudyStatus,
    ends_on: date | None,
    timezone: str = "Europe/Lisbon",
) -> Study:
    """Update a study's lifecycle status, end date, and timezone for expiration tests."""
    study.status = status
    study.ends_on = ends_on
    study.timezone = timezone
    session.commit()
    return study


def test_closes_yesterdays_study_writes_system_audit_and_is_idempotent(
    session: Session, make_study, make_participant
) -> None:
    """Past-end RUNNING studies close with a SYSTEM audit, leave prompts alone, and don't double-close."""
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
    """ends_on is inclusive in local time; drafts, closed, open-ended, and today/tomorrow studies stay put."""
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
    """Compare ends_on against each study's own timezone rather than server UTC."""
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


def test_declines_pending_participants_after_their_study_code_ends(
    session: Session, make_study
) -> None:
    """Auto-decline pending participants whose invite code expired, scrubbing PII and freeing code uses."""
    now = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)
    study = make_study()
    ended_code = InviteCode(
        study_id=study.id,
        kind=InviteCodeKind.STUDY,
        code_value="ENDED-CODE",
        expires_at=now - timedelta(seconds=1),
        uses=1,
        requires_approval=True,
    )
    live_code = InviteCode(
        study_id=study.id,
        kind=InviteCodeKind.STUDY,
        code_value="LIVE-CODE",
        expires_at=now + timedelta(seconds=1),
        uses=1,
        requires_approval=True,
    )
    session.add_all([ended_code, live_code])
    session.flush()
    expired = Participant(
        study_id=study.id,
        status=ParticipantStatus.PENDING_APPROVAL,
        admitted_by_code_id=ended_code.id,
        push_token="push-token",
    )
    waiting = Participant(
        study_id=study.id,
        status=ParticipantStatus.PENDING_APPROVAL,
        admitted_by_code_id=live_code.id,
    )
    session.add_all([expired, waiting])
    session.flush()
    session.add_all(
        [
            Consent(participant_id=expired.id, version="1", text="consent"),
            StudyAnswer(
                participant_id=expired.id,
                question_text="Question",
                kind=QuestionKind.SHORT_TEXT,
                answer="Answer",
            ),
            Availability(
                participant_id=expired.id,
                start_time=time(9, 0),
                end_time=time(17, 0),
                weekdays=[1],
            ),
        ]
    )
    session.commit()

    assert decline_expired_code_participants(session, now) == 1

    session.expire_all()
    assert session.get(Participant, expired.id).status == ParticipantStatus.DECLINED
    assert session.get(Participant, expired.id).push_token is None
    assert session.get(Participant, expired.id).decided_by is None
    assert session.get(Participant, waiting.id).status == ParticipantStatus.PENDING_APPROVAL
    assert session.get(InviteCode, ended_code.id).uses == 0
    assert session.get(InviteCode, live_code.id).uses == 1
    assert session.scalars(select(Consent).where(Consent.participant_id == expired.id)).all() == []
    assert (
        session.scalars(select(StudyAnswer).where(StudyAnswer.participant_id == expired.id)).all()
        == []
    )
    assert (
        session.scalars(select(Availability).where(Availability.participant_id == expired.id)).all()
        == []
    )
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "participant_declined",
            AuditLog.target == str(expired.id),
        )
    )
    assert audit is not None
    assert audit.actor_type == AuditActorType.SYSTEM
    assert audit.actor_id is None
    assert audit.details["reason"] == "code_ended"
    assert decline_expired_code_participants(session, now) == 0


def test_removes_pending_media_older_than_seven_days(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Garbage-collect abandoned PENDING media (>7 days) from both S3 and DB without touching recent or UPLOADED."""
    now = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)
    old = MediaObject(
        object_key="old-object",
        mime_type="image/jpeg",
        size_bytes=10,
        sha256="a" * 64,
        status=MediaStatus.PENDING,
        created_at=now - timedelta(days=8),
    )
    recent = MediaObject(
        object_key="recent-object",
        mime_type="image/jpeg",
        size_bytes=10,
        sha256="b" * 64,
        status=MediaStatus.PENDING,
        created_at=now - timedelta(days=6),
    )
    uploaded = MediaObject(
        object_key="uploaded-object",
        mime_type="image/jpeg",
        size_bytes=10,
        sha256="c" * 64,
        status=MediaStatus.UPLOADED,
        created_at=now - timedelta(days=8),
    )
    session.add_all([old, recent, uploaded])
    session.commit()
    deleted_keys: list[str] = []
    monkeypatch.setattr(storage, "delete_object", deleted_keys.append)

    assert delete_stale_pending_media(session, now) == 1

    assert deleted_keys == ["old-object"]
    assert session.get(MediaObject, old.id) is None
    assert session.get(MediaObject, recent.id) is not None
    assert session.get(MediaObject, uploaded.id) is not None
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "pending_media_deleted",
            AuditLog.target == str(old.id),
        )
    )
    assert audit is not None and audit.actor_id is None


def test_keeps_pending_media_row_when_object_storage_delete_fails(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Do not drop the MediaObject row if S3 delete fails, otherwise the bucket leaks an orphan key forever."""
    now = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)
    media = MediaObject(
        object_key="object-that-cannot-be-deleted",
        mime_type="image/jpeg",
        size_bytes=10,
        sha256="a" * 64,
        status=MediaStatus.PENDING,
        created_at=now - timedelta(days=8),
    )
    session.add(media)
    session.commit()

    def fail_delete(_key: str) -> None:
        raise RuntimeError("storage unavailable")

    monkeypatch.setattr(storage, "delete_object", fail_delete)

    assert delete_stale_pending_media(session, now) == 0

    session.expire_all()
    assert session.get(MediaObject, media.id) is not None


def test_prunes_published_outbox_events_older_than_seven_days(session: Session) -> None:
    """Delete published outbox rows older than 7 days while keeping recent and unpublished rows."""
    now = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)
    old = OutboxEvent(
        event_type="published",
        payload={},
        published_at=now - timedelta(days=8),
    )
    recent = OutboxEvent(
        event_type="published",
        payload={},
        published_at=now - timedelta(days=6),
    )
    unpublished = OutboxEvent(event_type="pending", payload={})
    session.add_all([old, recent, unpublished])
    session.commit()

    assert prune_published_outbox(session, now) == 1

    assert session.get(OutboxEvent, old.id) is None
    assert session.get(OutboxEvent, recent.id) is not None
    assert session.get(OutboxEvent, unpublished.id) is not None
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "outbox_events_pruned",
            AuditLog.target == str(old.id),
        )
    )
    assert audit is not None and audit.actor_id is None


def test_deletes_account_email_codes_a_day_after_expiry(session: Session) -> None:
    """Purge email verification codes only once 24h past expiry so recent support/debug checks still see them."""
    now = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)
    old = AccountEmailCode(
        email_lookup="old@example.org",
        purpose=EmailCodePurpose.SIGN_IN,
        code_hash="old",
        expires_at=now - timedelta(days=1, seconds=1),
    )
    recent = AccountEmailCode(
        email_lookup="recent@example.org",
        purpose=EmailCodePurpose.SIGN_IN,
        code_hash="recent",
        expires_at=now - timedelta(hours=23),
    )
    session.add_all([old, recent])
    session.commit()

    assert delete_expired_email_codes(session, now) == 1

    assert session.get(AccountEmailCode, old.id) is None
    assert session.get(AccountEmailCode, recent.id) is not None
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "account_email_codes_deleted",
            AuditLog.target == str(old.id),
        )
    )
    assert audit is not None and audit.actor_id is None


def test_expires_sent_pool_invitations_after_their_deadline(session: Session, make_study) -> None:
    """Flip SENT pool invitations past expires_at to EXPIRED."""
    now = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)
    study = make_study()
    expired = PoolInvitation(
        study_id=study.id,
        status=PoolInvitationStatus.SENT,
        expires_at=now - timedelta(seconds=1),
    )
    current = PoolInvitation(
        study_id=study.id,
        status=PoolInvitationStatus.SENT,
        expires_at=now + timedelta(seconds=1),
    )
    session.add_all([expired, current])
    session.commit()

    assert expire_pool_invitations(session, now) == 1

    session.expire_all()
    assert session.get(PoolInvitation, expired.id).status == PoolInvitationStatus.EXPIRED
    assert session.get(PoolInvitation, current.id).status == PoolInvitationStatus.SENT


def test_erasure_job_runs_independent_maintenance_tasks_after_study_closure(
    session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Verify run_once executes every maintenance step in isolation so one failure doesn't stall the rest."""
    called: list[str] = []
    monkeypatch.setattr(erasure_job, "_retry_pending_files", lambda _session: 0)
    monkeypatch.setattr(erasure_job, "_due_participants", lambda *_args: [])
    monkeypatch.setattr(erasure_job, "_audit_missing_requests", lambda *_args: 0)
    monkeypatch.setattr(
        erasure_job,
        "delete_unconfirmed_accounts",
        lambda *_args: called.append("delete_unconfirmed_accounts"),
    )
    monkeypatch.setattr(
        maintenance_module,
        "close_expired_studies",
        lambda *_args: called.append("close_expired_studies"),
    )
    monkeypatch.setattr(
        maintenance_module,
        "decline_expired_code_participants",
        lambda *_args: called.append("decline_expired_code_participants"),
    )

    def fail_media_cleanup(*_args) -> None:
        called.append("delete_stale_pending_media")
        raise RuntimeError("storage unavailable")

    monkeypatch.setattr(maintenance_module, "delete_stale_pending_media", fail_media_cleanup)
    monkeypatch.setattr(
        maintenance_module,
        "prune_published_outbox",
        lambda *_args: called.append("prune_published_outbox"),
    )
    monkeypatch.setattr(
        maintenance_module,
        "delete_expired_email_codes",
        lambda *_args: called.append("delete_expired_email_codes"),
    )
    monkeypatch.setattr(
        maintenance_module,
        "expire_pool_invitations",
        lambda *_args: called.append("expire_pool_invitations"),
    )

    assert erasure_job.run_once(session, now=datetime(2026, 11, 16, tzinfo=UTC)) == 0

    assert called == [
        "delete_unconfirmed_accounts",
        "close_expired_studies",
        "decline_expired_code_participants",
        "delete_stale_pending_media",
        "prune_published_outbox",
        "delete_expired_email_codes",
        "expire_pool_invitations",
    ]
