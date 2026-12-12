"""Offline local notification plan endpoint: GET /api/v1/participation/me/plan (FR-08, D4)."""

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Activity, Participant, Prompt, Study
from app.models.enums import ParticipantStatus, PromptStatus, StudyStatus, UnplannedReason
from app.schemas.participation import OpenPromptOut

PLAN = "/api/v1/participation/me/plan"
LISBON = ZoneInfo("Europe/Lisbon")


def _device(token: str) -> dict[str, str]:
    """Build the Device authorization header used by the mobile app."""
    return {"Authorization": f"Device {token}"}


def _running_study(session: Session, make_study, title: str = "Diary study") -> Study:
    """Create a study in RUNNING state so /me/plan returns its scheduled prompts."""
    study = make_study(title=title)
    study.status = StudyStatus.RUNNING
    session.commit()
    return study


def _add_activity(
    session: Session,
    study: Study,
    *,
    title: str = "Check-in",
    window_end: time = time(21, 30),
    options: dict[str, object] | None = None,
) -> Activity:
    """Create an activity with choices so OpenPromptOut field mapping can be checked."""
    activity = Activity(
        study_id=study.id,
        title=title,
        instructions="Describe the moment.",
        entry_types=["text", "choice"],
        options=options or {"choices": ["Calm", "Busy"]},
        prompts_per_day=3,
        window_start=time(8, 0),
        window_end=window_end,
        min_gap_minutes=60,
        capture_location=True,
        allow_free_entries=False,
        max_free_entries_per_day=None,
        expected_minutes=4,
    )
    session.add(activity)
    session.commit()
    return activity


def _add_prompt(
    session: Session,
    participant: Participant,
    activity: Activity,
    *,
    status: PromptStatus,
    scheduled_at: datetime | None,
    plan_date=None,
    occurrence: int = 0,
    unplanned_reason: UnplannedReason | None = None,
) -> Prompt:
    """Seed a prompt row, deriving plan_date in Europe/Lisbon if omitted."""
    resolved_date = plan_date or (scheduled_at or datetime.now(UTC)).astimezone(LISBON).date()
    prompt = Prompt(
        activity_id=activity.id,
        participant_id=participant.id,
        plan_date=resolved_date,
        occurrence=occurrence,
        scheduled_at=scheduled_at,
        sent_at=scheduled_at if status in (PromptStatus.SENT, PromptStatus.ANSWERED) else None,
        status=status,
        unplanned_reason=unplanned_reason,
    )
    session.add(prompt)
    session.commit()
    return prompt


def test_active_participant_gets_only_own_planned_prompts_in_window_ordered(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """Verify /me/plan isolates participant prompts, honours the hours window, and sorts chronologically."""
    study = _running_study(session, make_study)
    activity = _add_activity(session, study, window_end=time(22, 0))
    me = make_participant(study, device_token="my-token", alias="P-01")
    other = make_participant(study, device_token="other-token", alias="P-02")

    now = datetime.now(UTC)
    later = _add_prompt(
        session,
        me,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=now + timedelta(hours=18),
        occurrence=1,
    )
    sooner = _add_prompt(
        session,
        me,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=now + timedelta(hours=2),
        occurrence=0,
    )
    # Prompts that must stay out: another participant, non-planned statuses, past, beyond window.
    _add_prompt(
        session,
        other,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=now + timedelta(hours=3),
        occurrence=0,
    )
    _add_prompt(
        session,
        me,
        activity,
        status=PromptStatus.SENT,
        scheduled_at=now + timedelta(hours=1),
        occurrence=2,
    )
    _add_prompt(
        session,
        me,
        activity,
        status=PromptStatus.ANSWERED,
        scheduled_at=now + timedelta(hours=4),
        occurrence=3,
    )
    _add_prompt(
        session,
        me,
        activity,
        status=PromptStatus.UNPLANNED,
        scheduled_at=None,
        occurrence=4,
        unplanned_reason=UnplannedReason.DAILY_CAP,
    )
    _add_prompt(
        session,
        me,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=now - timedelta(minutes=15),
        occurrence=5,
    )
    beyond_24h = _add_prompt(
        session,
        me,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=now + timedelta(hours=30),
        occurrence=6,
    )
    _add_prompt(
        session,
        me,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=now + timedelta(days=3),
        occurrence=7,
    )

    response = client.get(PLAN, headers=_device("my-token"))

    assert response.status_code == 200
    body = response.json()
    assert datetime.fromisoformat(body["generated_at"]) is not None
    assert [item["id"] for item in body["prompts"]] == [str(sooner.id), str(later.id)]

    # Expanding the window to 48 hours picks up the prompt at +30h while still excluding +3d.
    wider = client.get(PLAN, params={"hours": 48}, headers=_device("my-token"))
    assert wider.status_code == 200
    assert [item["id"] for item in wider.json()["prompts"]] == [
        str(sooner.id),
        str(later.id),
        str(beyond_24h.id),
    ]


def test_plan_item_shape_matches_open_prompt_out_and_uses_each_prompt_plan_date(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """Ensure plan items expose all OpenPromptOut fields and compute closes_at in study timezone."""
    study = _running_study(session, make_study)
    activity = _add_activity(
        session,
        study,
        title="Evening reflection",
        window_end=time(21, 15),
        options={"choices": ["Yes", "No"]},
    )
    participant = make_participant(study, device_token="shape-token", alias="P-01")

    now = datetime.now(UTC)
    tomorrow_local = (now + timedelta(days=1)).astimezone(LISBON).date()
    scheduled_tomorrow = now + timedelta(hours=20)
    prompt = _add_prompt(
        session,
        participant,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=scheduled_tomorrow,
        plan_date=tomorrow_local,
        occurrence=0,
    )

    response = client.get(PLAN, headers=_device("shape-token"))

    assert response.status_code == 200
    prompts = response.json()["prompts"]
    assert len(prompts) == 1
    item = prompts[0]
    assert set(item.keys()) == set(OpenPromptOut.model_fields.keys())
    assert item["id"] == str(prompt.id)
    assert item["activity_id"] == str(activity.id)
    assert item["title"] == "Evening reflection"
    assert item["instructions"] == "Describe the moment."
    assert item["entry_types"] == ["text", "choice"]
    assert item["options"] == {"choices": ["Yes", "No"]}
    assert item["expected_minutes"] == 4
    assert item["capture_location"] is True
    assert item["status"] == "planned"
    assert item["sent_at"] is None
    assert datetime.fromisoformat(item["scheduled_at"]) == scheduled_tomorrow
    # closes_at must combine the prompt's own plan_date with activity.window_end in Lisbon time, not UTC.
    expected_closes = datetime.combine(tomorrow_local, time(21, 15), tzinfo=LISBON)
    assert datetime.fromisoformat(item["closes_at"]) == expected_closes


def test_plan_hours_parameter_bounds(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """Pin the 1..48 inclusive bounds on the hours query parameter."""
    study = _running_study(session, make_study)
    make_participant(study, device_token="bounds-token", alias="P-01")

    assert client.get(PLAN, params={"hours": 0}, headers=_device("bounds-token")).status_code == 422
    assert (
        client.get(PLAN, params={"hours": 49}, headers=_device("bounds-token")).status_code == 422
    )
    assert client.get(PLAN, params={"hours": 1}, headers=_device("bounds-token")).status_code == 200
    assert (
        client.get(PLAN, params={"hours": 48}, headers=_device("bounds-token")).status_code == 200
    )


def test_non_active_and_erased_participants_are_refused(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """Refuse /me/plan with 403 for inactive statuses and 401 once erased."""
    study = _running_study(session, make_study)
    activity = _add_activity(session, study)

    for index, status in enumerate(
        (
            ParticipantStatus.PENDING_APPROVAL,
            ParticipantStatus.DECLINED,
            ParticipantStatus.WITHDRAWN,
            ParticipantStatus.REMOVED,
            ParticipantStatus.ERASURE_SCHEDULED,
        )
    ):
        token = f"inactive-token-{index}"
        participant = make_participant(study, device_token=token, alias=f"P-{index + 1:02d}")
        participant.status = status
        session.commit()
        _add_prompt(
            session,
            participant,
            activity,
            status=PromptStatus.PLANNED,
            scheduled_at=datetime.now(UTC) + timedelta(hours=1),
            occurrence=0,
        )

        response = client.get(PLAN, headers=_device(token))
        assert response.status_code == 403, status
        assert response.json()["error"]["code"] == "participant_not_active"

    # An erased participant no longer has a row, so their old device token is rejected at auth.
    erased = client.get(PLAN, headers=_device("erased-participant-token"))
    assert erased.status_code == 401


def test_closed_and_draft_studies_return_empty_plan(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """Ensure non-running studies hide any planned prompts instead of syncing them to devices."""
    for status in (StudyStatus.CLOSED, StudyStatus.DRAFT):
        study = make_study(title=f"Study {status.value}")
        study.status = status
        session.commit()
        activity = _add_activity(session, study)
        token = f"token-{status.value}"
        participant = make_participant(study, device_token=token, alias="P-01")
        _add_prompt(
            session,
            participant,
            activity,
            status=PromptStatus.PLANNED,
            scheduled_at=datetime.now(UTC) + timedelta(hours=2),
            occurrence=0,
        )

        response = client.get(PLAN, headers=_device(token))
        assert response.status_code == 200
        assert response.json()["prompts"] == []
