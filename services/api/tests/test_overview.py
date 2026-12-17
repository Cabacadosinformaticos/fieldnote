"""Tests for the study overview dashboard endpoint (counts, adherence, alerts, query budget)."""

from collections import Counter
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.models import (
    Activity,
    Entry,
    InviteCode,
    MediaObject,
    Participant,
    PoolInvitation,
    Prompt,
    Study,
    StudyMember,
    UserAccount,
)
from app.models.enums import (
    EntryType,
    InviteCodeKind,
    MediaStatus,
    ParticipantStatus,
    PoolInvitationStatus,
    PromptStatus,
    StudyRole,
    UnplannedReason,
    UserRole,
)


def _add_member(session: Session, study: Study, user: UserAccount) -> None:
    """Attach a regular member to the study so they can read the overview."""
    session.add(StudyMember(study_id=study.id, user_id=user.id, role=StudyRole.MEMBER))
    session.commit()


def _make_activity(session: Session, study: Study) -> Activity:
    """Create a baseline daily walk activity for seeding prompts and entries."""
    activity = Activity(
        study_id=study.id,
        title="Walk",
        entry_types=[EntryType.TEXT.value],
        prompts_per_day=1,
        window_start=time(8, 0),
        window_end=time(20, 0),
        min_gap_minutes=30,
        expected_minutes=3,
    )
    session.add(activity)
    session.commit()
    return activity


def _make_prompt(
    session: Session,
    participant: Participant,
    activity: Activity,
    *,
    plan_date,
    occurrence: int,
    status: PromptStatus,
    unplanned_reason: UnplannedReason | None = None,
    shown_at: datetime | None = None,
    opened_at: datetime | None = None,
) -> Prompt:
    """Insert a prompt row with explicit lifecycle timestamps and status."""
    prompt = Prompt(
        participant_id=participant.id,
        activity_id=activity.id,
        plan_date=plan_date,
        occurrence=occurrence,
        status=status,
        unplanned_reason=unplanned_reason,
        shown_at=shown_at,
        opened_at=opened_at,
    )
    session.add(prompt)
    session.commit()
    return prompt


def _make_entry(
    session: Session,
    participant: Participant,
    activity: Activity,
    *,
    recorded_at: datetime,
    prompt_id=None,
) -> Entry:
    """Insert a text entry, either free or tied to a prompt."""
    entry = Entry(
        participant_id=participant.id,
        prompt_id=prompt_id,
        activity_id=activity.id,
        entry_type=EntryType.TEXT,
        content_sha256="a" * 64,
        recorded_at=recorded_at,
        received_at=recorded_at,
        body="A note",
    )
    session.add(entry)
    session.commit()
    return entry


def test_overview_counts_entries_adherence_and_alerts(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Pin overview counts, adherence math, hidden-status filtering, and query count."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    activity = _make_activity(session, study)

    # Mix visible and hidden statuses: pending/declined/erasure_scheduled must not leak into entry or adherence totals.
    participants = {}
    for alias, status in (
        ("P01", ParticipantStatus.ACTIVE),
        ("P02", ParticipantStatus.PENDING_APPROVAL),
        ("P03", ParticipantStatus.ACTIVE),
        ("P04", ParticipantStatus.ACTIVE),
        ("P05", ParticipantStatus.DECLINED),
        ("P06", ParticipantStatus.WITHDRAWN),
        ("P07", ParticipantStatus.REMOVED),
        ("P08", ParticipantStatus.ERASURE_SCHEDULED),
    ):
        participant = make_participant(study, alias=alias)
        participant.status = status
        session.commit()
        participants[alias] = participant

    now = datetime.now(UTC)
    today_local = now.astimezone(ZoneInfo("Europe/Lisbon")).date()
    yesterday = today_local - timedelta(days=1)
    study.starts_on = today_local - timedelta(days=13)
    session.commit()

    answered_today = _make_prompt(
        session,
        participants["P01"],
        activity,
        plan_date=today_local,
        occurrence=0,
        status=PromptStatus.ANSWERED,
        shown_at=now,
        opened_at=now,
    )
    _make_prompt(
        session,
        participants["P01"],
        activity,
        plan_date=today_local,
        occurrence=1,
        status=PromptStatus.SENT,
        shown_at=now,
    )
    _make_prompt(
        session,
        participants["P01"],
        activity,
        plan_date=today_local,
        occurrence=2,
        status=PromptStatus.EXPIRED,
    )
    _make_prompt(
        session,
        participants["P01"],
        activity,
        plan_date=today_local,
        occurrence=3,
        status=PromptStatus.PLANNED,
    )
    _make_prompt(
        session,
        participants["P01"],
        activity,
        plan_date=today_local,
        occurrence=4,
        status=PromptStatus.UNPLANNED,
        unplanned_reason=UnplannedReason.DAILY_CAP,
    )
    answered_yesterday = _make_prompt(
        session,
        participants["P01"],
        activity,
        plan_date=yesterday,
        occurrence=0,
        status=PromptStatus.ANSWERED,
        shown_at=now - timedelta(days=1),
        opened_at=now - timedelta(days=1),
    )
    _make_prompt(
        session,
        participants["P02"],
        activity,
        plan_date=today_local,
        occurrence=0,
        status=PromptStatus.ANSWERED,
        shown_at=now,
        opened_at=now,
    )
    # Withdrawn participants keep their prompt history, but their prompts do not count as today's plan.
    _make_prompt(
        session,
        participants["P06"],
        activity,
        plan_date=today_local,
        occurrence=0,
        status=PromptStatus.UNPLANNED,
        unplanned_reason=UnplannedReason.DAILY_CAP,
    )

    newest = _make_entry(
        session,
        participants["P01"],
        activity,
        recorded_at=now,
        prompt_id=answered_today.id,
    )
    yesterday_entry = _make_entry(
        session,
        participants["P01"],
        activity,
        recorded_at=now - timedelta(days=1),
        prompt_id=answered_yesterday.id,
    )
    _make_entry(
        session,
        participants["P03"],
        activity,
        recorded_at=now - timedelta(days=3),
    )
    withdrawn_entry = _make_entry(
        session,
        participants["P06"],
        activity,
        recorded_at=now,
    )
    _make_entry(
        session,
        participants["P07"],
        activity,
        recorded_at=now - timedelta(days=10),
    )
    _make_entry(session, participants["P02"], activity, recorded_at=now)
    _make_entry(
        session,
        participants["P05"],
        activity,
        recorded_at=now - timedelta(days=4),
    )
    _make_entry(session, participants["P08"], activity, recorded_at=now)

    # Hook SQLAlchemy execution so we catch N+1 regressions early.
    statements = 0

    def count_statement(*_args) -> None:
        nonlocal statements
        statements += 1

    engine = session.get_bind()
    event.listen(engine, "before_cursor_execute", count_statement)
    try:
        response = client.get(f"/api/v1/studies/{study.id}/overview", headers=bearer_headers(user))
    finally:
        event.remove(engine, "before_cursor_execute", count_statement)

    assert response.status_code == 200, response.text
    # 12 queries is plenty; if this creeps up we probably introduced an N+1.
    assert statements <= 12
    body = response.json()
    assert body["date"] == today_local.isoformat()
    assert body["timezone"] == "Europe/Lisbon"
    assert body["participants"] == {
        "total": 7,
        "active": 3,
        "pending_approval": 1,
        "declined": 1,
        "withdrawn": 1,
        "removed": 1,
    }
    assert body["entries"] == {
        "total": 5,
        "today": 2,
        "today_answered": 1,
        "today_free": 1,
    }
    assert body["adherence_today"] == {
        "answered": 1,
        "sent": 1,
        "shown": 2,
        "opened": 1,
        "expired": 1,
        "planned": 1,
        "percentage": 33.3,
    }
    assert body["adherence_study"] == {
        "answered": 2,
        "sent": 1,
        "shown": 3,
        "opened": 2,
        "expired": 1,
        "planned": 1,
        "percentage": 50.0,
    }

    assert len(body["last_entries"]) == 5
    assert {item["id"] for item in body["last_entries"][:2]} == {
        str(newest.id),
        str(withdrawn_entry.id),
    }
    assert body["last_entries"][2]["id"] == str(yesterday_entry.id)
    assert body["last_entries"][0]["participant_alias"] in {"P01", "P06"}
    assert body["last_entries"][0]["activity_title"] == "Walk"
    stamps = [item["recorded_at"] for item in body["last_entries"]]
    assert stamps == sorted(stamps, reverse=True)

    alerts = {(alert["kind"], alert.get("alias")) for alert in body["alerts"]}
    assert alerts == {("pending_approval", "P02"), ("unplanned_prompts", None)}

    by_day = {item["date"]: item for item in body["days"]}
    assert len(by_day) == 14
    assert by_day[today_local.isoformat()] == {
        "date": today_local.isoformat(),
        "answered": 1,
        "expired": 1,
        "sent_pending": 1,
        "planned": 1,
        "unplanned": 1,
        "free_entries": 1,
    }
    assert by_day[yesterday.isoformat()]["answered"] == 1
    assert by_day[yesterday.isoformat()]["free_entries"] == 0
    assert body["entries_by_type"] == {"text": 5}
    assert body["entries_by_activity"] == [
        {"activity_id": str(activity.id), "title": "Walk", "total": 5, "free": 3, "late": 0}
    ]
    assert body["late_total"] == 0

    # Cross-check today's overview bucket against /plan (active participants only) so the two views
    # never drift apart. /plan still returns the withdrawn participant's prompt for history.
    plan_response = client.get(
        f"/api/v1/studies/{study.id}/plan",
        headers=bearer_headers(user),
        params={"date": today_local.isoformat()},
    )
    assert plan_response.status_code == 200, plan_response.text
    plan_body = plan_response.json()
    active_plan_ids = {
        person["participant_id"] for person in plan_body["participants"] if person["active"]
    }
    assert any(prompt["participant_alias"] == "P06" for prompt in plan_body["prompts"])
    plan_counts = Counter(
        prompt["status"]
        for prompt in plan_body["prompts"]
        if prompt["participant_id"] in active_plan_ids
    )
    assert by_day[today_local.isoformat()]["answered"] == plan_counts["answered"]
    assert by_day[today_local.isoformat()]["expired"] == plan_counts["expired"]
    assert by_day[today_local.isoformat()]["sent_pending"] == plan_counts["sent"]
    assert by_day[today_local.isoformat()]["planned"] == plan_counts["planned"]
    assert by_day[today_local.isoformat()]["unplanned"] == plan_counts["unplanned"]


def test_overview_includes_actionable_alert_kinds(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Verify all five actionable alert types appear with their expected metadata."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    activity = _make_activity(session, study)
    now = datetime.now(UTC)
    today = now.astimezone(ZoneInfo(study.timezone)).date()
    waiting = make_participant(study, alias="P01")
    waiting.status = ParticipantStatus.PENDING_APPROVAL
    code = InviteCode(
        study_id=study.id,
        kind=InviteCodeKind.STUDY,
        code_value="STUDY-CODE",
        name="Study recruitment",
        expires_at=now + timedelta(hours=12),
        active=True,
        requires_approval=True,
        requires_account=False,
    )
    session.add(code)
    session.flush()
    waiting.admitted_by_code_id = code.id
    failed_participant = make_participant(study, alias="P02")
    unplanned = _make_prompt(
        session,
        failed_participant,
        activity,
        plan_date=today,
        occurrence=1,
        status=PromptStatus.UNPLANNED,
        unplanned_reason=UnplannedReason.DAILY_CAP,
    )
    _make_entry(session, failed_participant, activity, recorded_at=now, prompt_id=unplanned.id)
    failed_entry = _make_entry(session, failed_participant, activity, recorded_at=now)
    session.add(
        MediaObject(
            entry_id=failed_entry.id,
            object_key="failed/object",
            mime_type="image/jpeg",
            size_bytes=1,
            sha256="b" * 64,
            status=MediaStatus.FAILED,
        )
    )
    session.add(
        PoolInvitation(
            study_id=study.id,
            status=PoolInvitationStatus.SENT,
            expires_at=now + timedelta(hours=8),
        )
    )
    session.commit()

    response = client.get(f"/api/v1/studies/{study.id}/overview", headers=bearer_headers(user))

    assert response.status_code == 200, response.text
    alerts = response.json()["alerts"]
    by_kind = {alert["kind"]: alert for alert in alerts}
    assert {
        "pending_approval",
        "failed_media",
        "unplanned_prompts",
        "code_ending",
        "invitation_expiring",
    }.issubset(by_kind)
    assert by_kind["failed_media"]["entry_id"] == str(failed_entry.id)
    assert by_kind["unplanned_prompts"]["count"] == 1
    assert by_kind["code_ending"]["code_name"] == "Study recruitment"
    assert by_kind["code_ending"]["waiting_count"] == 1
    assert by_kind["invitation_expiring"]["count"] == 1


def test_overview_requires_membership(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Ensure only study members and platform admins can read the study overview."""
    study = make_study()
    member = make_user(email="member@example.org")
    outsider = make_user(email="outsider@example.org")
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    _add_member(session, study, member)

    url = f"/api/v1/studies/{study.id}/overview"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=bearer_headers(outsider)).status_code == 403
    assert client.get(url, headers=bearer_headers(member)).status_code == 200
    assert client.get(url, headers=bearer_headers(admin)).status_code == 200
    missing = client.get(
        "/api/v1/studies/00000000-0000-0000-0000-000000000000/overview",
        headers=bearer_headers(admin),
    )
    assert missing.status_code == 404
