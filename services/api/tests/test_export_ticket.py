"""Tests for short-lived signed export download tickets (/export/ticket and /export/download)."""

import csv
import io
import zipfile
from datetime import UTC, datetime, time, timedelta
from urllib.parse import parse_qs, urlparse

import jwt
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Activity, AuditLog, Entry, Participant, Study, UserAccount
from app.models.enums import EntryType, StudyRole, UserRole
from app.security.tokens import create_access_token


def _add_member(session: Session, study: Study, user: UserAccount, role=StudyRole.MEMBER) -> None:
    """Attach a user to a study with the given role."""
    from app.models import StudyMember

    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _make_activity(session: Session, study: Study) -> Activity:
    """Minimal text activity for export ticket fixtures."""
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


def _make_entry(
    session: Session,
    participant: Participant,
    activity: Activity,
    *,
    body: str = "Note",
    latitude: float | None = None,
    longitude: float | None = None,
) -> Entry:
    """Insert an entry with optional coordinates to check ticket param forwarding."""
    entry = Entry(
        participant_id=participant.id,
        activity_id=activity.id,
        entry_type=EntryType.TEXT,
        content_sha256="a" * 64,
        recorded_at=datetime(2026, 1, 5, 9, 0, tzinfo=UTC),
        received_at=datetime(2026, 1, 5, 9, 0, 5, tzinfo=UTC),
        body=body,
        latitude=latitude,
        longitude=longitude,
    )
    session.add(entry)
    session.commit()
    return entry


def test_export_ticket_downloads_zip_without_bearer_and_audits_once(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Ticket issuance does not audit; downloading via ?ticket= works without Bearer and writes one audit."""
    study = make_study()
    owner = make_user()
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)
    _make_entry(session, participant, activity, body="Keep", latitude=38.7, longitude=-9.1)
    _make_entry(session, participant, activity, body="Skip")

    ticket_resp = client.post(
        f"/api/v1/studies/{study.id}/export/ticket",
        json={"include_location": True, "scope": "filtered", "q": "Keep"},
        headers=bearer_headers(owner),
    )
    assert ticket_resp.status_code == 200, ticket_resp.text
    ticket_body = ticket_resp.json()
    assert ticket_body["expires_in"] == 60
    assert ticket_body["url"].startswith(f"/api/v1/studies/{study.id}/export/download?ticket=")
    assert session.scalars(select(AuditLog).where(AuditLog.action == "export")).all() == []

    # No Authorization header: the signed ticket itself authorises the download.
    download_resp = client.get(ticket_body["url"])
    assert download_resp.status_code == 200
    assert download_resp.headers["content-type"] == "application/zip"
    assert "attachment;" in download_resp.headers["content-disposition"]

    with zipfile.ZipFile(io.BytesIO(download_resp.content)) as archive:
        text = archive.read("entries.csv").decode("utf-8")
    rows = list(csv.DictReader(io.StringIO(text)))
    assert len(rows) == 1
    assert rows[0]["content"] == "Keep"
    assert rows[0]["latitude"] == "38.7"

    audits = session.scalars(select(AuditLog).where(AuditLog.action == "export")).all()
    assert len(audits) == 1
    assert audits[0].actor_id == owner.id
    assert audits[0].details["entry_count"] == 1
    assert audits[0].details["include_location"] is True
    assert audits[0].details["scope"] == "filtered"


def test_export_ticket_rejects_expired_tampered_wrong_study_and_access_tokens(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Reject cross-study tickets (403), bad signatures, regular access JWTs, and expired tickets (401)."""
    study = make_study(title="One")
    other = make_study(title="Two")
    member = make_user()
    _add_member(session, study, member)
    _add_member(session, other, member)
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)
    _make_entry(session, participant, activity)

    ticket_resp = client.post(
        f"/api/v1/studies/{study.id}/export/ticket",
        json={},
        headers=bearer_headers(member),
    )
    assert ticket_resp.status_code == 200
    url = ticket_resp.json()["url"]
    token = parse_qs(urlparse(url).query)["ticket"][0]

    # Wrong study -> 403.
    wrong_study = client.get(
        f"/api/v1/studies/{other.id}/export/download",
        params={"ticket": token},
    )
    assert wrong_study.status_code == 403

    # Tampered signature -> 401.
    parts = token.split(".")
    tampered = f"{parts[0]}.{parts[1]}.{'A' * len(parts[2])}"
    bad_sig = client.get(f"/api/v1/studies/{study.id}/export/download", params={"ticket": tampered})
    assert bad_sig.status_code == 401

    # Regular access token must not work as an export ticket -> 401.
    access = create_access_token(member)
    wrong_kind = client.get(
        f"/api/v1/studies/{study.id}/export/download",
        params={"ticket": access},
    )
    assert wrong_kind.status_code == 401

    # Expired ticket -> 401.
    now = datetime.now(UTC)
    expired = jwt.encode(
        {
            "sub": str(member.id),
            "study_id": str(study.id),
            "type": "export_ticket",
            "params": {},
            "iss": "fieldnote-api",
            "iat": now - timedelta(seconds=120),
            "exp": now - timedelta(seconds=10),
        },
        settings.jwt_secret,
        algorithm=settings.jwt_algorithm,
    )
    expired_resp = client.get(
        f"/api/v1/studies/{study.id}/export/download", params={"ticket": expired}
    )
    assert expired_resp.status_code == 401
    assert session.scalars(select(AuditLog).where(AuditLog.action == "export")).all() == []


def test_export_ticket_enforces_membership_and_identity_role(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Only study members can mint export tickets, and include_identity still requires PI or admin."""
    study = make_study()
    member = make_user(email="member@example.org")
    outsider = make_user(email="outsider@example.org")
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    _add_member(session, study, member)

    url = f"/api/v1/studies/{study.id}/export/ticket"
    assert client.post(url, json={}).status_code == 401
    assert client.post(url, json={}, headers=bearer_headers(outsider)).status_code == 403
    assert (
        client.post(
            url,
            json={"include_identity": True},
            headers=bearer_headers(member),
        ).status_code
        == 403
    )
    assert (
        client.post(url, json={"include_identity": True}, headers=bearer_headers(admin)).status_code
        == 200
    )
