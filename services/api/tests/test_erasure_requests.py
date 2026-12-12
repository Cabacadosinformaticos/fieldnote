"""Tests for researcher-initiated erasure requests, admin review counts, and job closure."""

import uuid
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.erasure_job import run_once
from app.models import (
    AuditLog,
    Entry,
    ErasureRequest,
    MediaObject,
    Participant,
    ParticipantIdentity,
    StudyMember,
)
from app.models.enums import AuditActorType, EntryType, ParticipantStatus, StudyRole, UserRole
from app.security import totp
from app.services import erasure_requests as service
from app.services import storage

API = "/api/v1"


def _url(study, participant) -> str:
    """Path for a study's per-participant erasure request endpoint."""
    return f"{API}/studies/{study.id}/participants/{participant.id}/erasure-request"


def _admin(make_user):
    """Create an admin with TOTP enabled so immediate erasure calls succeed."""
    return make_user(
        email="admin@example.org",
        role=UserRole.ADMIN,
        totp_secret=totp.generate_secret(),
    )


def _erase(client: TestClient, admin, headers, participant_id):
    """Execute the admin erasure endpoint with a live TOTP code."""
    return client.post(
        f"{API}/admin/participants/{participant_id}/erasure",
        headers=headers,
        json={"totp_code": totp.generate_code(admin.totp_secret)},
    )


def _add_member(session: Session, study, user, role: StudyRole) -> None:
    """Attach a user to a study with the given role."""
    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _named_user(make_user, session: Session, email: str, name: str | None):
    """Create a researcher account with an explicit display name."""
    user = make_user(email=email)
    user.name = name
    session.commit()
    return user


def _entry(
    session: Session,
    participant,
    *,
    kind: EntryType = EntryType.TEXT,
    key: str = "a" * 64,
) -> Entry:
    """Insert a minimal Entry row to exercise entry/file aggregation counts."""
    entry = Entry(
        participant_id=participant.id,
        entry_type=kind,
        content_sha256=key,
        recorded_at=datetime.now(UTC),
    )
    session.add(entry)
    session.commit()
    return entry


def _media(session: Session, participant, entry) -> MediaObject:
    """Attach a single MediaObject row to an entry for file count assertions."""
    media = MediaObject(
        entry_id=entry.id,
        object_key=f"entries/{participant.id}/{entry.id}/photo.jpg",
        mime_type="image/jpeg",
        size_bytes=10,
        sha256="b" * 64,
    )
    session.add(media)
    session.commit()
    return media


def _no_files(monkeypatch) -> None:
    """Stub S3 deletion to avoid network calls when testing DB/request state transitions."""
    monkeypatch.setattr(storage, "delete_participant_objects", lambda _participant_id: 0)


def test_owner_creates_a_request_and_the_admin_card_has_the_counts(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """PI can open an erasure request and admins see full participant + study impact counts."""
    study = make_study(title="Pequenos-almoços em casa")
    owner = _named_user(make_user, session, "owner@example.org", "Rita Ferraz")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study, alias="P-05")
    other = make_participant(study, alias="P-06")
    session.add(ParticipantIdentity(participant_id=participant.id, name="Ana", email="a@e.org"))
    session.commit()
    text = _entry(session, participant, kind=EntryType.TEXT)
    photo = _entry(session, participant, kind=EntryType.PHOTO, key="c" * 64)
    _media(session, participant, photo)
    _entry(session, other, kind=EntryType.TEXT, key="d" * 64)
    received_at = datetime.now(UTC) - timedelta(days=2)

    created = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": received_at.isoformat()},
    )

    assert created.status_code == 201, created.text
    body = created.json()
    assert body["status"] == "pending"
    assert body["participant_id"] == str(participant.id)
    assert body["participant_alias"] == "P-05"
    assert body["study_id"] == str(study.id)
    assert body["requested_by"] == str(owner.id)
    assert body["requested_by_name"] == "Rita Ferraz"
    assert body["received_at"].startswith(received_at.date().isoformat())

    stored = session.scalar(
        select(ErasureRequest).where(ErasureRequest.participant_id == participant.id)
    )
    assert stored is not None and stored.status == "pending"
    assert stored.participant_alias == "P-05"
    audit = session.scalar(select(AuditLog).where(AuditLog.action == "erasure_request_created"))
    assert audit is not None and audit.actor_id == owner.id

    pending = client.get(_url(study, participant), headers=bearer_headers(owner))
    assert pending.status_code == 200
    assert pending.json()["id"] == body["id"]

    listing = client.get(f"{API}/admin/erasure-requests", headers=bearer_headers(owner))
    assert listing.status_code == 403
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    listing = client.get(f"{API}/admin/erasure-requests", headers=bearer_headers(admin))
    assert listing.status_code == 200, listing.text
    rows = listing.json()
    assert len(rows) == 1
    row = rows[0]
    assert row["alias"] == "P-05"
    assert row["study_title"] == "Pequenos-almoços em casa"
    assert row["study_status"] == "draft"
    assert row["study_ends_on"] is None
    assert row["study_timezone"] == "Europe/Lisbon"
    assert row["requested_by_name"] == "Rita Ferraz"
    assert row["requested_by_role"] == "principal_investigator"
    assert row["counts"] == {
        "entries": 2,
        "files": 1,
        "entry_types": {"text": 1, "photo": 1},
        "has_identity": True,
        "study_participants": 2,
        "study_entries": 3,
    }
    assert text.id != photo.id


def test_create_requires_the_study_owner(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Only the study's PI (or a global admin) may open an erasure request; co-PIs and members get 403."""
    study = make_study()
    other_study = make_study(title="Other")
    owner = make_user(email="owner@example.org")
    co = make_user(email="co@example.org")
    member = make_user(email="member@example.org")
    outsider = make_user(email="outsider@example.org")
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, co, StudyRole.CO_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)
    _add_member(session, other_study, outsider, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study)
    outsider_participant = make_participant(other_study)
    payload = {"received_at": datetime.now(UTC).isoformat()}

    assert client.post(_url(study, participant), json=payload).status_code == 401
    for user in (co, member):
        response = client.post(_url(study, participant), headers=bearer_headers(user), json=payload)
        assert response.status_code == 403
    response = client.post(_url(study, participant), headers=bearer_headers(outsider), json=payload)
    assert response.status_code == 403
    response = client.post(
        _url(other_study, outsider_participant),
        headers=bearer_headers(owner),
        json=payload,
    )
    assert response.status_code == 403
    response = client.post(_url(study, participant), headers=bearer_headers(admin), json=payload)
    assert response.status_code == 201, response.text


def test_one_pending_request_per_participant(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """A second open erasure request for the same participant returns 409 erasure_request_pending."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study)
    payload = {"received_at": datetime.now(UTC).isoformat()}

    created = client.post(_url(study, participant), headers=bearer_headers(owner), json=payload)
    assert created.status_code == 201
    second = client.post(_url(study, participant), headers=bearer_headers(owner), json=payload)

    assert second.status_code == 409
    assert second.json()["error"]["code"] == "erasure_request_pending"


def test_request_is_refused_while_the_app_already_schedules_an_erasure(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Do not open a manual request when the participant already has an app-scheduled countdown."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study)
    now = datetime.now(UTC)
    participant.status = ParticipantStatus.ERASURE_SCHEDULED
    participant.erasure_requested_at = now
    participant.erasure_due_at = now + timedelta(days=7)
    session.commit()

    response = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": now.isoformat()},
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "erasure_scheduled"


def test_received_at_cannot_be_after_today_in_the_study(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Check received_at upper bound against today's date in the study's timezone, not UTC."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study)
    zone = ZoneInfo(study.timezone)
    local_today = datetime.now(UTC).astimezone(zone).date()
    end_of_today = datetime.combine(local_today, time.max, tzinfo=zone)
    tomorrow = datetime.combine(local_today + timedelta(days=1), time.min, tzinfo=zone)

    refused = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": tomorrow.isoformat()},
    )
    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "received_at_in_future"

    accepted = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": end_of_today.isoformat()},
    )
    assert accepted.status_code == 201, accepted.text


def test_received_at_cannot_be_before_the_study_was_created(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """received_at cannot predate the study_created audit timestamp."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study)
    created_at = datetime.now(UTC) - timedelta(days=3)
    session.add(
        AuditLog(
            actor_type=AuditActorType.USER,
            actor_id=owner.id,
            action="study_created",
            target=str(study.id),
            at=created_at,
        )
    )
    session.commit()

    refused = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": (created_at - timedelta(days=1)).isoformat()},
    )
    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "received_at_before_study"

    accepted = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": (created_at + timedelta(hours=1)).isoformat()},
    )
    assert accepted.status_code == 201, accepted.text


def test_a_race_on_the_unique_index_returns_the_same_409(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """DB partial unique index violation maps cleanly to 409 even if the pre-check misses a concurrent insert."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study)
    payload = {"received_at": datetime.now(UTC).isoformat()}
    assert (
        client.post(
            _url(study, participant), headers=bearer_headers(owner), json=payload
        ).status_code
        == 201
    )
    # Another transaction inserts between the pre-check and this insert.
    monkeypatch.setattr(service, "pending_request", lambda *_args, **_kwargs: None)

    response = client.post(_url(study, participant), headers=bearer_headers(owner), json=payload)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "erasure_request_pending"


def test_the_erasure_job_closes_a_pending_request_with_the_counts(
    session: Session,
    make_user,
    make_study,
    make_participant,
    monkeypatch,
) -> None:
    """Scheduled job closes any open ErasureRequest once due, preserving counts and auditing once."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study, alias="P-20")
    _entry(session, participant)
    request = service.create_request(
        session,
        study.id,
        participant.id,
        owner,
        datetime.now(UTC) - timedelta(days=1),
    )
    now = datetime.now(UTC)
    participant.status = ParticipantStatus.ERASURE_SCHEDULED
    participant.erasure_requested_at = now
    participant.erasure_due_at = now - timedelta(minutes=1)
    session.commit()
    _no_files(monkeypatch)
    participant_id = participant.id

    assert run_once(session) == 1

    session.expire_all()
    stored = session.get(ErasureRequest, request.id)
    assert stored is not None
    assert stored.status == "done"
    assert stored.participant_id is None
    assert stored.entries == 1
    assert stored.files == 0
    assert stored.done_by is None
    done = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "erasure_request_done",
            AuditLog.target == str(participant_id),
        )
    )
    assert done is not None
    assert done.actor_type == AuditActorType.SYSTEM
    assert done.details is not None
    assert done.details["request_id"] == str(request.id)

    # The request is closed once, by the same guarded point that writes participant_erased.
    assert run_once(session) == 0
    assert (
        len(
            session.scalars(
                select(AuditLog).where(
                    AuditLog.action == "erasure_request_done",
                    AuditLog.target == str(participant_id),
                )
            ).all()
        )
        == 1
    )


def test_a_participant_of_another_study_is_not_found(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Even a PI of both studies gets 404 when mixing study_id and participant_id across studies."""
    study = make_study()
    other_study = make_study(title="Other")
    owner = make_user(email="owner@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, other_study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    outsider = make_participant(other_study)

    response = client.post(
        _url(study, outsider),
        headers=bearer_headers(owner),
        json={"received_at": datetime.now(UTC).isoformat()},
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "participant_not_found"


def test_only_the_study_owner_can_cancel_a_pending_request(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Pin DELETE permissions (PI or admin only), 204/404 idempotency, and cancellation audit."""
    study = make_study()
    other_study = make_study(title="Other")
    owner = make_user(email="owner@example.org")
    co = make_user(email="co@example.org")
    member = make_user(email="member@example.org")
    outsider = make_user(email="outsider@example.org")
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, co, StudyRole.CO_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)
    _add_member(session, other_study, outsider, StudyRole.PRINCIPAL_INVESTIGATOR)
    payload = {"received_at": datetime.now(UTC).isoformat()}

    for index, actor in enumerate((co, member, outsider)):
        participant = make_participant(study, alias=f"P-{index}")
        assert (
            client.post(
                _url(study, participant), headers=bearer_headers(owner), json=payload
            ).status_code
            == 201
        )
        response = client.delete(_url(study, participant), headers=bearer_headers(actor))
        assert response.status_code == 403, response.text
        assert service.pending_request(session, study.id, participant.id) is not None

    for index, actor in enumerate((owner, admin), start=3):
        participant = make_participant(study, alias=f"P-{index}")
        assert (
            client.post(
                _url(study, participant), headers=bearer_headers(owner), json=payload
            ).status_code
            == 201
        )
        response = client.delete(_url(study, participant), headers=bearer_headers(actor))
        assert response.status_code == 204, response.text
        assert service.pending_request(session, study.id, participant.id) is None

    participant = make_participant(study, alias="P-Z")
    assert (
        client.post(
            _url(study, participant), headers=bearer_headers(owner), json=payload
        ).status_code
        == 201
    )
    missing = client.delete(_url(study, participant), headers=bearer_headers(owner))
    assert missing.status_code == 204
    again = client.delete(_url(study, participant), headers=bearer_headers(owner))
    assert again.status_code == 404

    cancelled = session.scalar(
        select(AuditLog).where(AuditLog.action == "erasure_request_cancelled")
    )
    assert cancelled is not None
    assert cancelled.details is not None and "request_id" in cancelled.details


def test_get_returns_null_when_there_is_no_pending_request(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """GET returns JSON null (not 404) when no request is pending, while still blocking outsiders."""
    study = make_study()
    other_study = make_study(title="Other")
    owner = make_user(email="owner@example.org")
    outsider = make_user(email="outsider@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, other_study, outsider, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study)

    response = client.get(_url(study, participant), headers=bearer_headers(owner))
    assert response.status_code == 200
    assert response.json() is None

    forbidden = client.get(_url(study, participant), headers=bearer_headers(outsider))
    assert forbidden.status_code == 403


def test_the_admin_erasure_closes_the_request_and_keeps_its_record(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Admin executing an open request marks it done, nulls participant_id, and deduplicates history."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    admin = _admin(make_user)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study, alias="P-05")
    _entry(session, participant)
    _no_files(monkeypatch)
    created = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": datetime.now(UTC).isoformat()},
    )
    assert created.status_code == 201
    request_id = uuid.UUID(created.json()["id"])
    participant_id = participant.id

    erased = _erase(client, admin, bearer_headers(admin), participant_id)

    assert erased.status_code == 200, erased.text
    assert erased.json()["entries_deleted"] == 1
    assert erased.json()["files_deleted"] == 0
    session.expire_all()
    assert session.get(Participant, participant_id) is None
    # The participant link is set to null, and the request keeps the alias and counts as record.
    stored = session.get(ErasureRequest, request_id)
    assert stored is not None
    assert stored.status == "done"
    assert stored.participant_id is None
    assert stored.participant_alias == "P-05"
    assert stored.entries == 1
    assert stored.files == 0
    assert stored.done_by == admin.id
    assert stored.done_at is not None
    done = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "erasure_request_done",
            AuditLog.target == str(participant_id),
        )
    )
    assert done is not None
    assert done.actor_id == admin.id
    assert done.details is not None
    assert done.details["request_id"] == str(request_id)
    assert done.details["study_id"] == str(study.id)

    listing = client.get(f"{API}/admin/erasures", headers=bearer_headers(admin))
    assert listing.status_code == 200
    completed = listing.json()["completed"]
    # The erasure of a request shows once, from the request, not again from the audit row.
    assert len(completed) == 1
    assert completed[0]["participant_id"] == str(participant_id)
    assert completed[0]["alias"] == "P-05"
    assert completed[0]["study_title"] == study.title
    assert completed[0]["entries"] == 1
    assert completed[0]["files"] == 0


def test_mark_done_sets_the_status_the_administrator_and_the_counts(
    session: Session,
    make_user,
    make_study,
    make_participant,
) -> None:
    """Service-level mark_done updates status/actor/counts and returns None if called twice."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    admin = _admin(make_user)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study)
    request = service.create_request(
        session,
        study.id,
        participant.id,
        owner,
        datetime.now(UTC) - timedelta(days=1),
    )

    closed = service.mark_done(
        session,
        request.id,
        admin,
        participant_id=participant.id,
        entries=4,
        files=2,
    )

    assert closed is not None
    stored = session.get(ErasureRequest, request.id)
    assert stored is not None
    assert stored.status == "done"
    assert stored.done_by == admin.id
    assert stored.done_at is not None
    assert stored.entries == 4
    assert stored.files == 2
    assert stored.participant_alias == participant.alias
    assert service.pending_request(session, study.id, participant.id) is None
    assert (
        service.mark_done(
            session,
            request.id,
            admin,
            participant_id=participant.id,
            entries=4,
            files=2,
        )
        is None
    )


def test_create_request_refuses_pending_approval_and_declined_participants(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Unadmitted participants have no study data to erase via this workflow, so reject with 409."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    payload = {"received_at": datetime.now(UTC).isoformat()}

    for index, status in enumerate(
        (ParticipantStatus.PENDING_APPROVAL, ParticipantStatus.DECLINED)
    ):
        participant = make_participant(study, alias=f"P-7{index}")
        participant.status = status
        session.commit()

        response = client.post(
            _url(study, participant), headers=bearer_headers(owner), json=payload
        )
        assert response.status_code == 409, response.text
        assert response.json()["error"]["code"] == "erasure_not_applicable"


def test_list_pending_excludes_hidden_participants_from_study_counts(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Study impact counts must only include active/withdrawn/erasure_scheduled, not pending/declined/removed."""
    study = make_study(title="Counts study")
    owner = make_user(email="owner@example.org")
    admin = _admin(make_user)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)

    # Create one participant in each status; only the first three count towards study totals.
    target = make_participant(study, alias="P-01")
    withdrawn = make_participant(study, alias="P-02")
    withdrawn.status = ParticipantStatus.WITHDRAWN
    removed = make_participant(study, alias="P-03")
    removed.status = ParticipantStatus.REMOVED
    erasing = make_participant(study, alias="P-04")
    erasing.status = ParticipantStatus.ERASURE_SCHEDULED
    pending = make_participant(study, alias="P-05")
    pending.status = ParticipantStatus.PENDING_APPROVAL
    declined = make_participant(study, alias="P-06")
    declined.status = ParticipantStatus.DECLINED
    session.commit()

    for index, participant in enumerate((target, withdrawn, removed, erasing, pending, declined)):
        _entry(session, participant, key=f"{index:064x}")

    created = client.post(
        _url(study, target),
        headers=bearer_headers(owner),
        json={"received_at": datetime.now(UTC).isoformat()},
    )
    assert created.status_code == 201

    listing = client.get(f"{API}/admin/erasure-requests", headers=bearer_headers(admin))
    assert listing.status_code == 200, listing.text
    row = listing.json()[0]
    assert row["counts"]["study_participants"] == 3
    assert row["counts"]["study_entries"] == 3


def test_app_erasure_links_pending_team_request_and_job_closes_it(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """When a participant schedules erasure in-app while a team request is open, the job closes both at due time."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    admin = _admin(make_user)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study, device_token="app-token", alias="P-40")
    _entry(session, participant)
    _no_files(monkeypatch)

    created = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": datetime.now(UTC).isoformat()},
    )
    assert created.status_code == 201
    request_id = uuid.UUID(created.json()["id"])
    participant_id = participant.id

    scheduled = client.post(
        f"{API}/participation/me/erasure",
        headers={"Authorization": "Device app-token"},
        json={"confirmation": "APAGAR"},
    )
    assert scheduled.status_code == 200, scheduled.text

    linked_audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "erasure_request_linked",
            AuditLog.target == str(participant_id),
        )
    )
    assert linked_audit is not None
    assert linked_audit.details is not None
    assert linked_audit.details["request_id"] == str(request_id)

    listing = client.get(f"{API}/admin/erasure-requests", headers=bearer_headers(admin))
    assert listing.status_code == 200
    rows = listing.json()
    assert len(rows) == 1
    assert rows[0]["id"] == str(request_id)
    assert rows[0]["erasure_due_at"] is not None

    # Admin cannot bring forward an app-scheduled erasure; the job closes the request when due.
    refused = _erase(client, admin, bearer_headers(admin), participant_id)
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "erasure_scheduled"

    participant.erasure_due_at = datetime.now(UTC) - timedelta(minutes=1)
    session.commit()
    assert run_once(session) == 1

    session.expire_all()
    stored = session.get(ErasureRequest, request_id)
    assert stored is not None
    assert stored.status == "done"
    assert stored.done_by is None
    assert stored.entries == 1
    assert stored.files == 0


def test_cancelling_app_erasure_keeps_team_request_pending_and_executable(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """If the participant cancels the app grace period, the PI's erasure request remains actionable by an admin."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    admin = _admin(make_user)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study, device_token="cancel-token", alias="P-41")
    _no_files(monkeypatch)

    created = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": datetime.now(UTC).isoformat()},
    )
    assert created.status_code == 201
    request_id = uuid.UUID(created.json()["id"])

    assert (
        client.post(
            f"{API}/participation/me/erasure",
            headers={"Authorization": "Device cancel-token"},
            json={"confirmation": "APAGAR"},
        ).status_code
        == 200
    )
    cancelled = client.post(
        f"{API}/participation/me/erasure/cancel",
        headers={"Authorization": "Device cancel-token"},
    )
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "active"

    listing = client.get(f"{API}/admin/erasure-requests", headers=bearer_headers(admin))
    assert listing.status_code == 200
    rows = listing.json()
    assert len(rows) == 1
    assert rows[0]["id"] == str(request_id)
    assert rows[0]["erasure_due_at"] is None

    erased = _erase(client, admin, bearer_headers(admin), participant.id)
    assert erased.status_code == 200, erased.text
    session.expire_all()
    stored = session.get(ErasureRequest, request_id)
    assert stored is not None
    assert stored.status == "done"
    assert stored.done_by == admin.id


def test_list_pending_keeps_request_when_participant_row_is_missing(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Admin queue still renders safely using stored participant_alias if the participant row is already gone."""
    study = make_study(title="Orphan request study")
    owner = make_user(email="owner@example.org")
    admin = _admin(make_user)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    participant = make_participant(study, alias="P-42")
    created = client.post(
        _url(study, participant),
        headers=bearer_headers(owner),
        json={"received_at": datetime.now(UTC).isoformat()},
    )
    assert created.status_code == 201
    request_id = created.json()["id"]

    # Simulate the window after the DB rows were erased while S3 deletion is waiting for retry.
    session.delete(participant)
    session.commit()

    listing = client.get(f"{API}/admin/erasure-requests", headers=bearer_headers(admin))
    assert listing.status_code == 200, listing.text
    rows = listing.json()
    assert len(rows) == 1
    row = rows[0]
    assert row["id"] == request_id
    assert row["participant_id"] is None
    assert row["participant_alias"] == "P-42"
    assert row["alias"] == "P-42"
    assert row["study_title"] == "Orphan request study"
    assert row["counts"] == {
        "entries": 0,
        "files": 0,
        "entry_types": {},
        "has_identity": False,
        "study_participants": 0,
        "study_entries": 0,
    }
