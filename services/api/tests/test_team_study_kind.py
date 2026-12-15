"""Tests for StudyKind creation defaults and 409 study_kind_mismatch guards."""

import uuid

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import StudyMember
from app.models.enums import StudyKind, StudyRole, StudyStatus, UserRole

STUDIES = "/api/v1/studies"


def test_team_study_creation_defaults_running_and_list_exposes_kind(
    client: TestClient,
    session: Session,
    make_user,
    bearer_headers,
) -> None:
    """Team studies create directly in RUNNING with optional scheduling fields and expose kind in list/detail."""
    pi = make_user(email="pi@example.org")
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)

    created = client.post(
        STUDIES,
        headers=bearer_headers(pi),
        json={"title": "Field Team Diary", "kind": "team"},
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["kind"] == "team"
    assert body["status"] == "running"
    assert body["timezone"] == "UTC"

    listing = client.get(STUDIES, headers=bearer_headers(pi))
    assert listing.status_code == 200
    assert listing.json()[0]["kind"] == "team"
    assert listing.json()[0]["status"] == "running"

    admin_listing = client.get("/api/v1/admin/studies", headers=bearer_headers(admin))
    assert admin_listing.status_code == 200
    admin_row = next(row for row in admin_listing.json() if row["id"] == body["id"])
    assert admin_row["adherence_percentage"] is None

    detail = client.get(f"{STUDIES}/{body['id']}", headers=bearer_headers(pi))
    assert detail.status_code == 200
    assert detail.json()["kind"] == "team"
    assert detail.json()["status"] == "running"

    updated = client.patch(
        f"{STUDIES}/{body['id']}",
        headers=bearer_headers(pi),
        json={"title": "Field Team Diary v2", "description": "Updated"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["title"] == "Field Team Diary v2"
    assert updated.json()["kind"] == "team"
    assert updated.json()["status"] == "running"

    # Regular participants study still requires scheduling fields and starts in DRAFT.
    missing_fields = client.post(
        STUDIES,
        headers=bearer_headers(pi),
        json={"title": "Missing schedule"},
    )
    assert missing_fields.status_code == 422


def test_participant_routes_reject_team_studies_with_409_kind_mismatch(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Participant, invite code, plan, prompt request, consent, question, activity and overview routes answer 409."""
    pi = make_user(email="pi@example.org")
    study = make_study(title="Team", kind=StudyKind.TEAM)
    study.status = StudyStatus.RUNNING
    session.add(StudyMember(study_id=study.id, user_id=pi.id, role=StudyRole.PRINCIPAL_INVESTIGATOR))
    session.commit()
    headers = bearer_headers(pi)
    base = f"{STUDIES}/{study.id}"

    checks = [
        ("post", f"{base}/start", None),
        ("get", f"{base}/participants", None),
        ("post", f"{base}/participants", {"alias": "P-01"}),
        ("get", f"{base}/approvals", None),
        ("get", f"{base}/invite-codes", None),
        (
            "post",
            f"{base}/invite-codes",
            {
                "name": "Poster",
                "end_date": "2027-01-01",
                "requires_approval": True,
                "requires_account": False,
            },
        ),
        ("get", f"{base}/plan?date=2026-12-14", None),
        ("get", f"{base}/prompt-requests", None),
        (
            "post",
            f"{base}/prompt-requests",
            {"activity_id": str(uuid.uuid4()), "participant_ids": [str(uuid.uuid4())]},
        ),
        ("get", f"{base}/overview", None),
        ("get", f"{base}/consent", None),
        ("get", f"{base}/questions", None),
        ("post", f"{base}/questions", {"kind": "yes_no", "text": "Ok?"}),
        ("put", f"{base}/questions/order", {"question_ids": []}),
        ("patch", f"{base}/questions/{uuid.uuid4()}", {"text": "Changed?"}),
        ("delete", f"{base}/questions/{uuid.uuid4()}", None),
        ("get", f"{base}/activities", None),
        (
            "post",
            f"{base}/activities",
            {
                "title": "Walk",
                "entry_types": ["text"],
                "prompts_per_day": 1,
                "window_start": "08:00:00",
                "window_end": "20:00:00",
                "min_gap_minutes": 30,
                "expected_minutes": 5,
            },
        ),
        ("get", f"{base}/activities/{uuid.uuid4()}", None),
        ("patch", f"{base}/activities/{uuid.uuid4()}", {"title": "Walk 2"}),
        ("delete", f"{base}/activities/{uuid.uuid4()}", None),
        ("get", f"{base}/participants/{uuid.uuid4()}", None),
        ("post", f"{base}/participants/{uuid.uuid4()}/invite-code", None),
        ("post", f"{base}/participants/{uuid.uuid4()}/remove", None),
        ("get", f"{base}/participants/{uuid.uuid4()}/identity", None),
        ("post", f"{base}/approvals/{uuid.uuid4()}/approve", None),
        ("post", f"{base}/approvals/{uuid.uuid4()}/decline", None),
        ("patch", f"{base}/invite-codes/{uuid.uuid4()}", {"active": False}),
        ("post", f"{base}/invite-codes/{uuid.uuid4()}/regenerate", None),
        ("post", f"{base}/pool/count", {}),
        ("post", f"{base}/pool/invitations", {}),
    ]
    for method, url, payload in checks:
        res = client.request(method.upper(), url, headers=headers, json=payload)
        assert res.status_code == 409, f"{method} {url} -> {res.status_code} {res.text}"
        assert res.json()["error"]["code"] == "study_kind_mismatch"
