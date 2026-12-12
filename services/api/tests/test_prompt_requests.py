"""Tests for investigator-triggered immediate prompt requests (/prompt-requests)."""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    Activity,
    AuditLog,
    Prompt,
    PromptRequest,
    Study,
    StudyMember,
    UserAccount,
)
from app.models.enums import (
    ParticipantStatus,
    PromptStatus,
    StudyRole,
    StudyStatus,
    UserRole,
)


def _add_member(session: Session, study_id: uuid.UUID, user: UserAccount, role: StudyRole) -> None:
    """Attach a user to a study with the given role."""
    session.add(StudyMember(study_id=study_id, user_id=user.id, role=role))
    session.commit()


def _make_activity(session: Session, study: Study, title: str = "Walk") -> Activity:
    """Create a running-study activity used as the prompt request target."""
    activity = Activity(
        study_id=study.id,
        title=title,
        entry_types=["text"],
        prompts_per_day=2,
        window_start="09:00:00",
        window_end="18:00:00",
        min_gap_minutes=60,
        expected_minutes=5,
    )
    session.add(activity)
    session.commit()
    return activity


@pytest.fixture
def principal(make_user) -> UserAccount:
    """Default principal investigator account for prompt-request tests."""
    return make_user(email="principal@example.org")


@pytest.fixture
def study(session: Session, make_study, principal: UserAccount) -> Study:
    """Running study owned by the principal fixture."""
    study = make_study(title="Urban walks")
    study.status = StudyStatus.RUNNING
    session.commit()
    _add_member(session, study.id, principal, StudyRole.PRINCIPAL_INVESTIGATOR)
    return study


@pytest.fixture
def co_investigator(session: Session, study: Study, make_user) -> UserAccount:
    """Study co-investigator who can both list and create prompt requests."""
    user = make_user(email="co@example.org")
    _add_member(session, study.id, user, StudyRole.CO_INVESTIGATOR)
    return user


@pytest.fixture
def member(session: Session, study: Study, make_user) -> UserAccount:
    """Regular study member who can read prompt requests but cannot create them."""
    user = make_user(email="member@example.org")
    _add_member(session, study.id, user, StudyRole.MEMBER)
    return user


def test_roles_for_prompt_requests(
    client: TestClient,
    session: Session,
    study: Study,
    principal: UserAccount,
    co_investigator: UserAccount,
    member: UserAccount,
    make_user,
    make_participant,
    bearer_headers,
) -> None:
    """Verify RBAC matrix: members may read, only PI/co-I/admin may submit requests."""
    activity = _make_activity(session, study)
    p1 = make_participant(study, alias="P-01")
    p2 = make_participant(study, alias="P-02")
    p3 = make_participant(study, alias="P-03")
    outsider = make_user(email="outsider@example.org")
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    url = f"/api/v1/studies/{study.id}/prompt-requests"

    assert client.get(url).status_code == 401
    assert (
        client.post(
            url,
            json={"activity_id": str(activity.id), "participant_ids": [str(p1.id)]},
        ).status_code
        == 401
    )

    assert client.get(url, headers=bearer_headers(outsider)).status_code == 403
    assert (
        client.post(
            url,
            headers=bearer_headers(outsider),
            json={"activity_id": str(activity.id), "participant_ids": [str(p1.id)]},
        ).status_code
        == 403
    )

    assert (
        client.post(
            url,
            headers=bearer_headers(member),
            json={"activity_id": str(activity.id), "participant_ids": [str(p1.id)]},
        ).status_code
        == 403
    )
    assert client.get(url, headers=bearer_headers(member)).status_code == 200

    assert (
        client.post(
            url,
            headers=bearer_headers(principal),
            json={"activity_id": str(activity.id), "participant_ids": [str(p1.id)]},
        ).status_code
        == 202
    )
    assert (
        client.post(
            url,
            headers=bearer_headers(co_investigator),
            json={"activity_id": str(activity.id), "participant_ids": [str(p2.id)]},
        ).status_code
        == 202
    )
    assert (
        client.post(
            url,
            headers=bearer_headers(admin),
            json={"activity_id": str(activity.id), "participant_ids": [str(p3.id)]},
        ).status_code
        == 202
    )


def test_create_prompt_requests_and_audit_row(
    client: TestClient,
    session: Session,
    study: Study,
    co_investigator: UserAccount,
    make_participant,
    bearer_headers,
) -> None:
    """Ensure creating prompt requests returns 202 pending rows and logs an audit entry."""
    activity = _make_activity(session, study)
    p1 = make_participant(study, alias="P-01")
    p2 = make_participant(study, alias="P-02")

    response = client.post(
        f"/api/v1/studies/{study.id}/prompt-requests",
        headers=bearer_headers(co_investigator),
        json={"activity_id": str(activity.id), "participant_ids": [str(p1.id), str(p2.id)]},
    )

    assert response.status_code == 202, response.text
    body = response.json()
    assert len(body) == 2
    assert [row["participant_alias"] for row in body] == ["P-01", "P-02"]
    assert all(row["status"] == "pending" for row in body)
    assert all(row["requested_by"] == str(co_investigator.id) for row in body)
    assert all(row["activity_id"] == str(activity.id) for row in body)
    assert all(row["study_id"] == str(study.id) for row in body)

    stored = list(session.scalars(select(PromptRequest).where(PromptRequest.study_id == study.id)))
    assert len(stored) == 2

    audit = session.scalars(
        select(AuditLog).where(AuditLog.action == "prompt_requests_created")
    ).one()
    assert audit.actor_id == co_investigator.id
    assert audit.target == str(activity.id)
    assert audit.details["study_id"] == str(study.id)
    assert audit.details["count"] == 2
    assert audit.details["participant_ids"] == [str(p1.id), str(p2.id)]


@pytest.mark.parametrize("status", [StudyStatus.DRAFT, StudyStatus.CLOSED])
def test_study_must_be_running(
    client: TestClient,
    session: Session,
    study: Study,
    principal: UserAccount,
    make_participant,
    bearer_headers,
    status: StudyStatus,
) -> None:
    """Reject prompt requests when the study is draft or closed."""
    activity = _make_activity(session, study)
    p1 = make_participant(study, alias="P-01")
    study.status = status
    session.commit()

    response = client.post(
        f"/api/v1/studies/{study.id}/prompt-requests",
        headers=bearer_headers(principal),
        json={"activity_id": str(activity.id), "participant_ids": [str(p1.id)]},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "study_not_running"


def test_participant_must_be_active(
    client: TestClient,
    session: Session,
    study: Study,
    principal: UserAccount,
    make_participant,
    bearer_headers,
) -> None:
    """Fail the whole batch atomically if any target participant is not active."""
    activity = _make_activity(session, study)
    active = make_participant(study, alias="P-01")
    withdrawn = make_participant(study, alias="P-02")
    withdrawn.status = ParticipantStatus.WITHDRAWN
    session.commit()

    response = client.post(
        f"/api/v1/studies/{study.id}/prompt-requests",
        headers=bearer_headers(principal),
        json={
            "activity_id": str(activity.id),
            "participant_ids": [str(active.id), str(withdrawn.id)],
        },
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "participant_not_active"
    assert session.scalars(select(PromptRequest)).all() == []


def test_validation_errors_for_payload_and_cross_study_references(
    client: TestClient,
    session: Session,
    study: Study,
    principal: UserAccount,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Reject empty, oversized (>200), duplicate, and cross-study participant/activity payloads."""
    activity = _make_activity(session, study)
    p1 = make_participant(study, alias="P-01")

    other_study = make_study(title="Other")
    other_activity = _make_activity(session, other_study, title="Other walk")
    other_participant = make_participant(other_study, alias="P-99")

    url = f"/api/v1/studies/{study.id}/prompt-requests"
    headers = bearer_headers(principal)

    empty = client.post(
        url,
        headers=headers,
        json={"activity_id": str(activity.id), "participant_ids": []},
    )
    assert empty.status_code == 422
    assert empty.json()["error"]["code"] == "validation_error"

    too_many = client.post(
        url,
        headers=headers,
        json={
            "activity_id": str(activity.id),
            "participant_ids": [str(uuid.uuid4()) for _ in range(201)],
        },
    )
    assert too_many.status_code == 422
    assert too_many.json()["error"]["code"] == "validation_error"

    duplicates = client.post(
        url,
        headers=headers,
        json={"activity_id": str(activity.id), "participant_ids": [str(p1.id), str(p1.id)]},
    )
    assert duplicates.status_code == 422
    assert duplicates.json()["error"]["code"] == "validation_error"

    wrong_activity = client.post(
        url,
        headers=headers,
        json={"activity_id": str(other_activity.id), "participant_ids": [str(p1.id)]},
    )
    assert wrong_activity.status_code == 422
    assert wrong_activity.json()["error"]["code"] == "activity_not_in_study"

    wrong_participant = client.post(
        url,
        headers=headers,
        json={"activity_id": str(activity.id), "participant_ids": [str(other_participant.id)]},
    )
    assert wrong_participant.status_code == 422
    assert wrong_participant.json()["error"]["code"] == "participant_not_in_study"


def test_duplicate_pending_request_returns_409(
    client: TestClient,
    session: Session,
    study: Study,
    principal: UserAccount,
    make_participant,
    bearer_headers,
) -> None:
    """Block duplicate pending requests for the same (participant, activity) until processed."""
    activity = _make_activity(session, study)
    other_activity = _make_activity(session, study, title="Evening walk")
    p1 = make_participant(study, alias="P-01")
    p2 = make_participant(study, alias="P-02")
    url = f"/api/v1/studies/{study.id}/prompt-requests"
    headers = bearer_headers(principal)

    first = client.post(
        url,
        headers=headers,
        json={"activity_id": str(activity.id), "participant_ids": [str(p1.id)]},
    )
    assert first.status_code == 202

    duplicate = client.post(
        url,
        headers=headers,
        json={"activity_id": str(activity.id), "participant_ids": [str(p1.id), str(p2.id)]},
    )
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "prompt_request_pending"
    assert len(session.scalars(select(PromptRequest)).all()) == 1

    # Different activity for the same participant is allowed.
    other = client.post(
        url,
        headers=headers,
        json={"activity_id": str(other_activity.id), "participant_ids": [str(p1.id)]},
    )
    assert other.status_code == 202

    # Once processed, a new request for the same participant and activity is allowed.
    first_row = session.get(PromptRequest, uuid.UUID(first.json()[0]["id"]))
    assert first_row is not None
    first_row.status = "planned"
    session.commit()

    after_processed = client.post(
        url,
        headers=headers,
        json={"activity_id": str(activity.id), "participant_ids": [str(p1.id)]},
    )
    assert after_processed.status_code == 202


def test_list_prompt_requests_returns_newest_first_with_prompt_times_and_filters(
    client: TestClient,
    session: Session,
    study: Study,
    member: UserAccount,
    make_participant,
    bearer_headers,
) -> None:
    """Verify reverse-chronological listing, linked prompt timestamps, and activity_id/limit filters."""
    activity_a = _make_activity(session, study, title="Walk")
    activity_b = _make_activity(session, study, title="Read")
    p1 = make_participant(study, alias="P-01")
    p2 = make_participant(study, alias="P-02")

    base_time = datetime(2026, 12, 8, 12, 0, tzinfo=UTC)
    scheduled_at = base_time + timedelta(minutes=15)
    sent_at = base_time + timedelta(minutes=16)

    # Immediate prompts use occurrence >= 1000 so they never collide with daily plan indices.
    prompt = Prompt(
        activity_id=activity_a.id,
        participant_id=p1.id,
        plan_date=date(2026, 12, 8),
        occurrence=1000,
        scheduled_at=scheduled_at,
        sent_at=sent_at,
        status=PromptStatus.SENT,
    )
    session.add(prompt)
    session.flush()

    older = PromptRequest(
        study_id=study.id,
        activity_id=activity_a.id,
        participant_id=p1.id,
        requested_at=base_time,
        status="planned",
        prompt_id=prompt.id,
        processed_at=base_time + timedelta(seconds=5),
    )
    middle = PromptRequest(
        study_id=study.id,
        activity_id=activity_a.id,
        participant_id=p2.id,
        requested_at=base_time + timedelta(minutes=1),
        status="unplanned",
        reason="outside_availability",
        processed_at=base_time + timedelta(minutes=1, seconds=4),
    )
    newest = PromptRequest(
        study_id=study.id,
        activity_id=activity_b.id,
        participant_id=p1.id,
        requested_at=base_time + timedelta(minutes=2),
        status="pending",
    )
    session.add_all([older, middle, newest])
    session.commit()

    all_response = client.get(
        f"/api/v1/studies/{study.id}/prompt-requests",
        headers=bearer_headers(member),
    )
    assert all_response.status_code == 200, all_response.text
    rows = all_response.json()
    assert [row["id"] for row in rows] == [str(newest.id), str(middle.id), str(older.id)]
    assert rows[0]["status"] == "pending"
    assert rows[0]["participant_alias"] == "P-01"
    assert rows[0]["scheduled_at"] is None
    assert rows[0]["sent_at"] is None

    assert rows[1]["status"] == "unplanned"
    assert rows[1]["reason"] == "outside_availability"
    assert rows[1]["participant_alias"] == "P-02"

    assert rows[2]["status"] == "planned"
    assert rows[2]["participant_alias"] == "P-01"
    assert datetime.fromisoformat(rows[2]["scheduled_at"]) == scheduled_at
    assert datetime.fromisoformat(rows[2]["sent_at"]) == sent_at

    filtered = client.get(
        f"/api/v1/studies/{study.id}/prompt-requests",
        headers=bearer_headers(member),
        params={"activity_id": str(activity_a.id), "limit": 1},
    )
    assert filtered.status_code == 200
    assert [row["id"] for row in filtered.json()] == [str(middle.id)]
