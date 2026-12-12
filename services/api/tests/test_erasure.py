"""Tests for GDPR participant erasure: admin TOTP flow, background job, and S3 retry recovery."""

import json
import uuid
from datetime import UTC, date, datetime, time, timedelta

import pytest
from botocore.stub import Stubber
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.config import settings
from app.erasure_job import _audit_missing_requests, run_once
from app.models import (
    AccountParticipation,
    AuditLog,
    Availability,
    Consent,
    Entry,
    ErasureFileDeletion,
    ErasureRequest,
    MediaObject,
    Participant,
    ParticipantAccount,
    ParticipantIdentity,
    StudyAnswer,
    UserAccount,
)
from app.models.enums import (
    AuditActorType,
    EntryType,
    ParticipantStatus,
    QuestionKind,
    StudyStatus,
    UserRole,
)
from app.security import totp
from app.security.audit import record
from app.services import storage
from app.services.erasure import erase_participant

API = "/api/v1"
ADMIN = f"{API}/admin"


@pytest.fixture
def admin(make_user):
    """Admin user with a fresh TOTP secret for destructive erasure confirmations."""
    return make_user(
        email="admin@example.org",
        role=UserRole.ADMIN,
        totp_secret=totp.generate_secret(),
    )


def _code(admin) -> str:
    """Current valid 6-digit TOTP code for the admin fixture."""
    return totp.generate_code(admin.totp_secret)


def _erase(client: TestClient, admin, headers, participant_id, code: str | None = None):
    """POST to the admin erasure endpoint, omitting totp_code when code is None."""
    body = {} if code is None else {"totp_code": code}
    return client.post(f"{ADMIN}/participants/{participant_id}/erasure", headers=headers, json=body)


@pytest.fixture
def researcher(make_user):
    """Non-admin researcher used to verify 403 enforcement on admin erasure routes."""
    return make_user(email="researcher@example.org")


def _seed(
    session: Session,
    study,
    make_participant,
    *,
    alias: str = "P-01",
    device_token: str | None = None,
):
    """A participant with every kind of row an erasure must remove."""
    participant = make_participant(study, device_token=device_token, alias=alias)
    participant.device_hash = "d" * 64
    participant.push_token = "push-token"
    now = datetime.now(UTC)
    session.add_all(
        [
            ParticipantIdentity(
                participant_id=participant.id,
                name="Ana Silva",
                email="ana@example.org",
            ),
            Consent(participant_id=participant.id, version="1.0", accepted_at=now),
            Availability(
                participant_id=participant.id,
                start_time=time(9, 0),
                end_time=time(18, 0),
                weekdays=[1, 2, 3],
            ),
            StudyAnswer(
                participant_id=participant.id,
                question_text="Why?",
                kind=QuestionKind.SHORT_TEXT,
                answer="Because",
            ),
        ]
    )
    entry = Entry(
        participant_id=participant.id,
        entry_type=EntryType.TEXT,
        content_sha256="a" * 64,
        recorded_at=now,
        body="an entry",
    )
    session.add(entry)
    session.flush()
    media = MediaObject(
        entry_id=entry.id,
        object_key=f"entries/{participant.id}/{entry.id}/{uuid.uuid4()}",
        mime_type="image/jpeg",
        size_bytes=10,
        sha256="b" * 64,
    )
    account = ParticipantAccount(
        recovery_hash="recovery-hash",
        recovery_lookup=f"lookup-{participant.id}",
    )
    session.add_all([media, account])
    session.flush()
    session.add(
        AccountParticipation(
            participant_id=participant.id,
            account_id=account.id,
            study_id=study.id,
        )
    )
    session.commit()
    return participant, entry, media, account


def _delete_file_calls(monkeypatch, deleted_files: int = 4) -> list[uuid.UUID]:
    """Stub storage deletion and record which participant IDs were purged."""
    calls: list[uuid.UUID] = []

    def fake_delete(participant_id: uuid.UUID) -> int:
        calls.append(participant_id)
        return deleted_files

    monkeypatch.setattr(storage, "delete_participant_objects", fake_delete)
    return calls


def test_admin_erasure_removes_rows_files_and_audits_without_personal_data(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Verify full cascade delete across participant tables, S3 purge, token invalidation, and PII-free audit."""
    study = make_study()
    participant, entry, media, account = _seed(
        session, study, make_participant, device_token="raw-device-token"
    )
    calls = _delete_file_calls(monkeypatch)
    participant_id = participant.id
    entry_id, media_id = entry.id, media.id
    account_id = account.id

    response = _erase(client, admin, bearer_headers(admin), participant_id, _code(admin))

    assert response.status_code == 200, response.text
    assert response.json() == {
        "participant_id": str(participant_id),
        "entries_deleted": 1,
        "files_deleted": 4,
    }
    assert calls == [participant_id]

    session.expire_all()
    assert session.get(Participant, participant_id) is None
    assert session.get(ParticipantIdentity, participant_id) is None
    for model in (Consent, Availability, StudyAnswer, AccountParticipation):
        assert (
            session.scalars(select(model).where(model.participant_id == participant_id)).all() == []
        )
    assert session.get(Entry, entry_id) is None
    assert session.get(MediaObject, media_id) is None
    # Shared account stays intact; only the link to this study is removed.
    assert session.get(ParticipantAccount, account_id) is not None

    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "participant_erased",
            AuditLog.target == str(participant_id),
        )
    )
    assert audit is not None
    assert audit.actor_type == AuditActorType.USER
    assert audit.actor_id == admin.id
    assert audit.details == {
        "study_id": str(study.id),
        "alias": "P-01",
        "entries": 1,
        "files": 4,
    }
    serialised = json.dumps(audit.details)
    assert "Ana" not in serialised
    assert "ana@example.org" not in serialised

    device = client.get(
        f"{API}/participation/me", headers={"Authorization": "Device raw-device-token"}
    )
    assert device.status_code == 401


def test_admin_erasure_refuses_a_participant_scheduled_by_the_app(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Refuse immediate admin erasure when the participant already scheduled erasure via the app."""
    study = make_study()
    participant = make_participant(study)
    now = datetime.now(UTC)
    participant.status = ParticipantStatus.ERASURE_SCHEDULED
    participant.erasure_requested_at = now
    participant.erasure_due_at = now + timedelta(days=7)
    session.commit()
    calls = _delete_file_calls(monkeypatch)

    response = _erase(client, admin, bearer_headers(admin), participant.id, _code(admin))

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "erasure_scheduled"
    assert calls == []
    session.expire_all()
    assert session.get(Participant, participant.id) is not None


def test_erasure_endpoints_are_admin_only(
    client: TestClient,
    researcher,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Regular researchers cannot trigger or list participant erasures."""
    study = make_study()
    participant = make_participant(study)
    url = f"{ADMIN}/participants/{participant.id}/erasure"

    assert client.post(url).status_code == 401
    assert client.post(url, headers=bearer_headers(researcher)).status_code == 403
    assert client.get(f"{ADMIN}/erasures", headers=bearer_headers(researcher)).status_code == 403


def _wrong_code(admin) -> str:
    """Pick a 6-digit code guaranteed not to collide with the +/-1 TOTP window."""
    now = datetime.now(UTC)
    valid = {
        totp.generate_code(admin.totp_secret, now + timedelta(seconds=step * 30))
        for step in (-1, 0, 1)
    }
    candidate = "000000"
    while candidate in valid:
        candidate = f"{(int(candidate) + 1) % 10**6:06d}"
    return candidate


def test_a_wrong_totp_code_refuses_the_erasure_and_audits_it(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Bad TOTP code leaves the participant intact and logs an erasure_failed audit entry."""
    study = make_study()
    participant = make_participant(study)
    calls = _delete_file_calls(monkeypatch)

    response = _erase(client, admin, bearer_headers(admin), participant.id, _wrong_code(admin))

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_totp"
    assert calls == []
    session.expire_all()
    assert session.get(Participant, participant.id) is not None
    audit = session.scalar(select(AuditLog).where(AuditLog.action == "erasure_failed"))
    assert audit is not None
    assert audit.actor_id == admin.id
    assert audit.target == str(participant.id)
    assert audit.details == {"reason": "bad_totp"}


def test_repeated_wrong_codes_lock_the_admin_like_failed_sign_ins(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Pin shared brute-force lockout: bad TOTP attempts increment failed_logins and lock at threshold."""
    study = make_study()
    participant = make_participant(study)
    calls = _delete_file_calls(monkeypatch)
    headers = bearer_headers(admin)

    for _ in range(settings.login_max_failures - 1):
        response = _erase(client, admin, headers, participant.id, _wrong_code(admin))
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "invalid_totp"

    locking = _erase(client, admin, headers, participant.id, _wrong_code(admin))

    assert locking.status_code == 429
    assert locking.json()["error"]["code"] == "account_locked"
    session.expire_all()
    stored = session.get(UserAccount, admin.id)
    assert stored is not None
    assert stored.failed_logins == settings.login_max_failures
    assert stored.locked_until is not None
    assert stored.locked_until > datetime.now(UTC)
    assert calls == []
    assert session.get(Participant, participant.id) is not None


def test_a_locked_admin_gets_the_sign_in_lock_error(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Already-locked admin receives 403 account_locked before TOTP is even checked."""
    study = make_study()
    participant = make_participant(study)
    calls = _delete_file_calls(monkeypatch)
    admin.locked_until = datetime.now(UTC) + timedelta(minutes=5)
    session.commit()

    response = _erase(client, admin, bearer_headers(admin), participant.id, _code(admin))

    # A locked account is refused immediately at token verification (BK-013), before TOTP runs.
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "account_locked"
    assert calls == []
    session.expire_all()
    assert session.get(Participant, participant.id) is not None


def test_a_correct_code_resets_the_failed_counter(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """A valid TOTP clears accumulated failed_logins once the erasure succeeds."""
    study = make_study()
    participant = make_participant(study)
    _delete_file_calls(monkeypatch)
    headers = bearer_headers(admin)
    for _ in range(2):
        assert _erase(client, admin, headers, participant.id, _wrong_code(admin)).status_code == 401
    session.expire_all()
    assert session.get(UserAccount, admin.id).failed_logins == 2

    erased = _erase(client, admin, headers, participant.id, _code(admin))

    assert erased.status_code == 200, erased.text
    session.expire_all()
    stored = session.get(UserAccount, admin.id)
    assert stored is not None
    assert stored.failed_logins == 0
    assert stored.locked_until is None


def test_a_missing_totp_code_refuses_the_erasure_without_auditing_it(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Missing TOTP is rejected as totp_required without burning login failure attempts or auditing."""
    study = make_study()
    participant = make_participant(study)
    calls = _delete_file_calls(monkeypatch)
    url = f"{ADMIN}/participants/{participant.id}/erasure"

    no_body = client.post(url, headers=bearer_headers(admin))
    empty_body = client.post(url, headers=bearer_headers(admin), json={})

    assert no_body.status_code == 401
    assert no_body.json()["error"]["code"] == "totp_required"
    assert empty_body.status_code == 401
    assert empty_body.json()["error"]["code"] == "totp_required"
    assert calls == []
    session.expire_all()
    assert session.get(Participant, participant.id) is not None
    assert session.scalar(select(AuditLog).where(AuditLog.action == "erasure_failed")) is None
    assert session.get(UserAccount, admin.id).failed_logins == 0


def test_erasures_list_shows_scheduled_and_completed_ones(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Verify /admin/erasures separates pending scheduled erasures from completed ones with counts."""
    study = make_study()
    now = datetime.now(UTC)
    scheduled = make_participant(study, alias="P-07")
    scheduled.status = ParticipantStatus.ERASURE_SCHEDULED
    scheduled.erasure_requested_at = now
    scheduled.erasure_due_at = now + timedelta(days=7)
    session.commit()

    erased, _, _, _ = _seed(session, study, make_participant, alias="P-08")
    _delete_file_calls(monkeypatch, deleted_files=2)
    erased_id = erased.id
    response = _erase(client, admin, bearer_headers(admin), erased_id, _code(admin))
    assert response.status_code == 200

    listing = client.get(f"{ADMIN}/erasures", headers=bearer_headers(admin))

    assert listing.status_code == 200
    body = listing.json()
    assert [row["participant_id"] for row in body["scheduled"]] == [str(scheduled.id)]
    assert body["scheduled"][0]["alias"] == "P-07"
    assert body["scheduled"][0]["study_id"] == str(study.id)
    assert body["scheduled"][0]["study_title"] == study.title
    assert body["scheduled"][0]["requested_at"] is not None
    assert body["scheduled"][0]["due_at"] is not None
    assert body["completed"][0]["participant_id"] == str(erased_id)
    assert body["completed"][0]["alias"] == "P-08"
    assert body["completed"][0]["study_id"] == str(study.id)
    assert body["completed"][0]["study_title"] == study.title
    assert body["completed"][0]["actor_type"] == "user"
    assert body["completed"][0]["actor_id"] == str(admin.id)
    assert body["completed"][0]["entries"] == 1
    assert body["completed"][0]["files"] == 2


def test_erasures_list_names_a_system_erasure_by_its_alias_and_counts(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    bearer_headers,
) -> None:
    """System-triggered erasures read alias, study title, and entry/file counts from the audit log."""
    study = make_study(title="Pequenos-almoços em casa")
    erased_id = uuid.uuid4()
    record(
        session,
        None,
        "participant_erased",
        target=str(erased_id),
        details={
            "study_id": str(study.id),
            "alias": "P-09",
            "entries": 24,
            "files": 6,
        },
    )
    session.commit()

    listing = client.get(f"{ADMIN}/erasures", headers=bearer_headers(admin))

    assert listing.status_code == 200, listing.text
    row = listing.json()["completed"][0]
    assert row["participant_id"] == str(erased_id)
    assert row["alias"] == "P-09"
    assert row["study_title"] == "Pequenos-almoços em casa"
    assert row["actor_type"] == "system"
    assert row["entries"] == 24
    assert row["files"] == 6


def test_erasures_list_leaves_the_alias_empty_on_an_old_audit_row(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    bearer_headers,
) -> None:
    """Backwards compatibility for legacy participant_erased audit rows written before alias was stored."""
    study = make_study()
    erased_id = uuid.uuid4()
    record(
        session,
        None,
        "participant_erased",
        target=str(erased_id),
        details={"study_id": str(study.id), "entries": 0, "files": 0},
    )
    session.commit()

    listing = client.get(f"{ADMIN}/erasures", headers=bearer_headers(admin))

    assert listing.status_code == 200, listing.text
    row = listing.json()["completed"][0]
    assert row["alias"] is None
    assert row["study_title"] == study.title


def test_completed_erasures_are_paginated(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    bearer_headers,
) -> None:
    """Cursor pagination over completed erasures returns every row once across pages."""
    study = make_study()
    targets = [uuid.uuid4() for _ in range(3)]
    for target in targets:
        record(
            session,
            None,
            "participant_erased",
            target=str(target),
            details={"study_id": str(study.id), "entries": 0, "files": 0},
        )
    session.commit()
    headers = bearer_headers(admin)

    first = client.get(f"{ADMIN}/erasures", params={"limit": 2}, headers=headers)
    assert first.status_code == 200, first.text
    first_body = first.json()
    assert len(first_body["completed"]) == 2
    assert first_body["next_cursor"] is not None

    second = client.get(
        f"{ADMIN}/erasures",
        params={"limit": 2, "cursor": first_body["next_cursor"]},
        headers=headers,
    )
    assert second.status_code == 200, second.text
    second_body = second.json()
    assert len(second_body["completed"]) == 1
    assert second_body["next_cursor"] is None
    returned = {row["participant_id"] for row in first_body["completed"] + second_body["completed"]}
    assert returned == {str(target) for target in targets}


def test_job_erases_only_due_participants_and_runs_twice_safely(
    session: Session,
    make_study,
    make_participant,
    monkeypatch,
) -> None:
    """Background job deletes only past-due scheduled participants and is idempotent on re-run."""
    study = make_study()
    due, due_entry, due_media, _ = _seed(session, study, make_participant, alias="P-01")
    entry_id, media_id = due_entry.id, due_media.id
    now = datetime.now(UTC)
    due.status = ParticipantStatus.ERASURE_SCHEDULED
    due.erasure_requested_at = now - timedelta(days=7)
    due.erasure_due_at = now - timedelta(hours=1)
    later = make_participant(study, alias="P-02")
    later.status = ParticipantStatus.ERASURE_SCHEDULED
    later.erasure_requested_at = now
    later.erasure_due_at = now + timedelta(hours=1)
    active = make_participant(study, alias="P-03")
    session.commit()
    calls = _delete_file_calls(monkeypatch, deleted_files=3)
    due_id = due.id

    assert run_once(session) == 1

    assert calls == [due_id]
    session.expire_all()
    assert session.get(Participant, due_id) is None
    assert session.get(Entry, entry_id) is None
    assert session.get(MediaObject, media_id) is None
    assert session.get(Participant, later.id) is not None
    assert session.get(Participant, active.id) is not None
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "participant_erased",
            AuditLog.target == str(due_id),
        )
    )
    assert audit is not None
    assert audit.actor_type == AuditActorType.SYSTEM
    assert audit.actor_id is None
    assert audit.details == {
        "study_id": str(study.id),
        "alias": "P-01",
        "entries": 1,
        "files": 3,
    }

    assert run_once(session) == 0


def test_job_does_nothing_when_no_erasure_is_due(
    session: Session, make_study, make_participant, monkeypatch
) -> None:
    """Participants whose erasure_due_at is still in the future stay untouched."""
    study = make_study()
    participant = make_participant(study)
    participant.status = ParticipantStatus.ERASURE_SCHEDULED
    participant.erasure_due_at = datetime.now(UTC) + timedelta(days=7)
    session.commit()
    calls = _delete_file_calls(monkeypatch)

    assert run_once(session) == 0
    assert calls == []
    assert session.get(Participant, participant.id) is not None


def test_erasing_a_participant_deleted_by_another_worker_is_skipped(
    session: Session, make_study, make_participant, monkeypatch
) -> None:
    """Concurrent worker race: skip cleanly without touching S3 if the row disappeared mid-batch."""
    study = make_study()
    participant = make_participant(study)
    calls = _delete_file_calls(monkeypatch)

    # Another worker reached the row first, after this worker selected it.
    session.execute(text("DELETE FROM participant WHERE id = :id"), {"id": str(participant.id)})
    assert erase_participant(session, participant) is None
    assert calls == []


def test_erasure_removes_a_staged_upload_that_has_no_entry(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Orphan MediaObjects (uploaded before an entry was saved) are matched by object_key prefix and deleted."""
    study = make_study()
    participant = make_participant(study)
    staged = MediaObject(
        entry_id=None,
        object_key=f"entries/{participant.id}/staged/{uuid.uuid4()}",
        mime_type="audio/mpeg",
        size_bytes=12,
        sha256="c" * 64,
    )
    session.add(staged)
    session.commit()
    staged_id = staged.id
    _delete_file_calls(monkeypatch)

    response = _erase(client, admin, bearer_headers(admin), participant.id, _code(admin))

    assert response.status_code == 200, response.text
    session.expire_all()
    assert session.get(MediaObject, staged_id) is None


def test_a_storage_failure_keeps_the_database_erasure_and_the_job_retries_the_files(
    session: Session, make_study, make_participant, monkeypatch
) -> None:
    """If S3 fails after DB commit, keep an ErasureFileDeletion row so the job finishes cleanup later."""
    study = make_study()
    participant, entry, media, _ = _seed(session, study, make_participant)
    participant_id = participant.id
    entry_id, media_id = entry.id, media.id
    calls: list[uuid.UUID] = []

    def failing_delete(identifier: uuid.UUID) -> int:
        calls.append(identifier)
        raise RuntimeError("storage is down")

    monkeypatch.setattr(storage, "delete_participant_objects", failing_delete)
    with pytest.raises(RuntimeError):
        erase_participant(session, participant)

    assert calls == [participant_id]
    session.expire_all()
    assert session.get(Participant, participant_id) is None
    assert session.get(Entry, entry_id) is None
    assert session.get(MediaObject, media_id) is None
    assert session.get(ErasureFileDeletion, participant_id) is not None
    assert (
        session.scalar(
            select(AuditLog.id).where(
                AuditLog.action == "participant_erased",
                AuditLog.target == str(participant_id),
            )
        )
        is None
    )

    monkeypatch.setattr(storage, "delete_participant_objects", lambda identifier: 3)

    assert run_once(session) == 1

    assert session.get(ErasureFileDeletion, participant_id) is None
    assert session.get(Participant, participant_id) is None
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "participant_erased",
            AuditLog.target == str(participant_id),
        )
    )
    assert audit is not None
    assert audit.details == {"study_id": str(study.id), "entries": 1, "files": 3}


def test_job_audits_a_due_request_whose_participant_row_is_gone(
    session: Session, monkeypatch
) -> None:
    """Backfill participant_erased for old due erasure_requested rows whose participant already vanished."""
    now = datetime.now(UTC)
    missing_id = uuid.uuid4()
    future_id = uuid.uuid4()
    record(
        session,
        None,
        "erasure_requested",
        target=str(missing_id),
        details={"due_at": (now - timedelta(minutes=5)).isoformat()},
        actor_type=AuditActorType.PARTICIPANT,
    )
    record(
        session,
        None,
        "erasure_requested",
        target=str(future_id),
        details={"due_at": (now + timedelta(days=7)).isoformat()},
        actor_type=AuditActorType.PARTICIPANT,
    )
    session.commit()
    calls = _delete_file_calls(monkeypatch)

    assert run_once(session) == 1

    assert calls == []
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "participant_erased",
            AuditLog.target == str(missing_id),
        )
    )
    assert audit is not None
    assert audit.actor_type == AuditActorType.SYSTEM
    assert audit.details == {"entries": 0, "files": 0}
    assert (
        session.scalar(
            select(AuditLog.id).where(
                AuditLog.action == "participant_erased",
                AuditLog.target == str(future_id),
            )
        )
        is None
    )
    assert run_once(session) == 0


def test_missing_erasure_audit_skips_when_another_replica_holds_the_lock(
    session: Session, monkeypatch
) -> None:
    """Two replicas racing on _audit_missing_requests: advisory lock loss skips cleanly."""
    now = datetime.now(UTC)
    missing_id = uuid.uuid4()
    record(
        session,
        None,
        "erasure_requested",
        target=str(missing_id),
        details={"due_at": (now - timedelta(minutes=5)).isoformat()},
        actor_type=AuditActorType.PARTICIPANT,
    )
    session.commit()
    original_scalar = session.scalar

    # Intercept only the advisory lock query; let normal SQLAlchemy reads pass through.
    def scalar(statement, *args, **kwargs):
        if "pg_try_advisory_xact_lock" in str(statement):
            return False
        return original_scalar(statement, *args, **kwargs)

    monkeypatch.setattr(session, "scalar", scalar)

    assert _audit_missing_requests(session, now) == 0
    assert (
        original_scalar(
            select(AuditLog.id).where(
                AuditLog.action == "participant_erased",
                AuditLog.target == str(missing_id),
            )
        )
        is None
    )


def test_the_job_deletes_accounts_left_unconfirmed_for_24_hours(session: Session) -> None:
    """Prune abandoned ParticipantAccounts older than 24h without touching confirmed or fresh ones."""
    now = datetime.now(UTC)
    old_unconfirmed = ParticipantAccount(
        recovery_lookup="old", created_at=now - timedelta(hours=25), confirmed_at=None
    )
    recent_unconfirmed = ParticipantAccount(
        recovery_lookup="recent", created_at=now - timedelta(hours=23), confirmed_at=None
    )
    old_confirmed = ParticipantAccount(
        recovery_lookup="confirmed",
        created_at=now - timedelta(days=30),
        confirmed_at=now - timedelta(days=29),
    )
    session.add_all([old_unconfirmed, recent_unconfirmed, old_confirmed])
    session.commit()
    kept = {recent_unconfirmed.id, old_confirmed.id}

    assert run_once(session, now=now) == 0

    session.expire_all()
    assert set(session.scalars(select(ParticipantAccount.id))) == kept
    row = session.scalar(select(AuditLog).where(AuditLog.action == "unconfirmed_accounts_deleted"))
    assert row is not None
    assert row.actor_type == AuditActorType.SYSTEM
    assert row.details == {"count": 1}

    assert run_once(session, now=now) == 0
    assert (
        len(
            session.scalars(
                select(AuditLog).where(AuditLog.action == "unconfirmed_accounts_deleted")
            ).all()
        )
        == 1
    )


def test_the_job_closes_expired_running_studies(session: Session, make_study) -> None:
    """Smoke-check that run_once delegates to study expiration cleanup."""
    now = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)
    study = make_study(title="Past end date")
    study.status = StudyStatus.RUNNING
    study.ends_on = date(2026, 11, 15)
    session.commit()

    assert run_once(session, now=now) == 0

    session.expire_all()
    assert study.status == StudyStatus.CLOSED
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "study_closed",
            AuditLog.target == str(study.id),
        )
    )
    assert audit is not None
    assert audit.actor_type == AuditActorType.SYSTEM
    assert audit.details == {"study_id": str(study.id), "reason": "ends_on_passed"}


def test_partial_s3_delete_failure_returns_502_and_keeps_pending_row_for_retry(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Partial S3 batch error returns 502 while keeping ErasureFileDeletion queued for the next job tick."""
    study = make_study()
    participant, entry, media, _ = _seed(session, study, make_participant, alias="P-55")
    participant_id = participant.id
    entry_id, media_id = entry.id, media.id
    prefix = f"entries/{participant_id}/"
    key_ok = f"{prefix}{entry_id}/ok.jpg"
    key_failed = f"{prefix}{entry_id}/stuck.jpg"
    # sem isto o S3 real ia responder em vez do stub
    s3_client = storage._client(settings.s3_endpoint)

    # Stub the real S3 client without monkeypatching delete_participant_objects.
    with Stubber(s3_client) as stubber:
        stubber.add_response(
            "list_objects_v2",
            {
                "IsTruncated": False,
                "Contents": [{"Key": key_ok}, {"Key": key_failed}],
            },
            {"Bucket": settings.s3_bucket, "Prefix": prefix},
        )
        stubber.add_response(
            "delete_objects",
            {
                "Errors": [
                    {
                        "Key": key_failed,
                        "Code": "InternalError",
                        "Message": "storage timeout",
                    }
                ]
            },
            {
                "Bucket": settings.s3_bucket,
                "Delete": {
                    "Objects": [{"Key": key_ok}, {"Key": key_failed}],
                    "Quiet": True,
                },
            },
        )

        response = _erase(client, admin, bearer_headers(admin), participant_id, _code(admin))
        stubber.assert_no_pending_responses()

    assert response.status_code == 502, response.text
    assert response.json()["error"]["code"] == "storage_error"

    session.expire_all()
    assert session.get(Participant, participant_id) is None
    assert session.get(Entry, entry_id) is None
    assert session.get(MediaObject, media_id) is None
    assert session.get(ErasureFileDeletion, participant_id) is not None
    assert (
        session.scalar(
            select(AuditLog.id).where(
                AuditLog.action == "participant_erased",
                AuditLog.target == str(participant_id),
            )
        )
        is None
    )

    with Stubber(s3_client) as stubber:
        stubber.add_response(
            "list_objects_v2",
            {"IsTruncated": False, "Contents": [{"Key": key_failed}]},
            {"Bucket": settings.s3_bucket, "Prefix": prefix},
        )
        stubber.add_response(
            "delete_objects",
            {},
            {
                "Bucket": settings.s3_bucket,
                "Delete": {"Objects": [{"Key": key_failed}], "Quiet": True},
            },
        )

        assert run_once(session) == 1
        stubber.assert_no_pending_responses()

    session.expire_all()
    assert session.get(ErasureFileDeletion, participant_id) is None
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "participant_erased",
            AuditLog.target == str(participant_id),
        )
    )
    assert audit is not None
    assert audit.details == {"study_id": str(study.id), "entries": 1, "files": 1}


def test_completed_erasures_pagination_merges_requests_and_audits_across_three_pages(
    client: TestClient,
    session: Session,
    admin,
    make_study,
    bearer_headers,
) -> None:
    """Keyset cursor across mixed ErasureRequest and standalone AuditLog rows orders newest-first with no gaps."""
    study = make_study(title="Mixed history")
    base = datetime(2026, 11, 1, 10, 0, tzinfo=UTC)
    expected_ids: list[str] = []

    # Create 7 interleaved erasures: 3 team requests (each with its matching participant_erased
    # and erasure_request_done audit rows) and 4 standalone audit rows.
    for index in range(7):
        at = base + timedelta(hours=index)
        participant_id = uuid.uuid4()
        expected_ids.append(str(participant_id))
        if index in (1, 3, 5):
            request = ErasureRequest(
                study_id=study.id,
                participant_id=None,
                participant_alias=f"P-{index:02d}",
                entries=index,
                files=1,
                requested_by=admin.id,
                received_at=at - timedelta(days=1),
                created_at=at - timedelta(hours=1),
                status="done",
                done_at=at,
                done_by=admin.id,
            )
            session.add(request)
            session.flush()
            session.add_all(
                [
                    AuditLog(
                        actor_type=AuditActorType.USER,
                        actor_id=admin.id,
                        action="participant_erased",
                        target=str(participant_id),
                        details={
                            "study_id": str(study.id),
                            "alias": f"P-{index:02d}",
                            "entries": index,
                            "files": 1,
                        },
                        at=at,
                    ),
                    AuditLog(
                        actor_type=AuditActorType.USER,
                        actor_id=admin.id,
                        action="erasure_request_done",
                        target=str(participant_id),
                        details={
                            "request_id": str(request.id),
                            "study_id": str(study.id),
                            "entries": index,
                            "files": 1,
                        },
                        at=at,
                    ),
                ]
            )
        else:
            session.add(
                AuditLog(
                    actor_type=AuditActorType.SYSTEM,
                    actor_id=None,
                    action="participant_erased",
                    target=str(participant_id),
                    details={
                        "study_id": str(study.id),
                        "alias": f"S-{index:02d}",
                        "entries": index,
                        "files": 0,
                    },
                    at=at,
                )
            )
    session.commit()

    headers = bearer_headers(admin)
    pages: list[list[dict]] = []
    cursor: str | None = None
    while True:
        params: dict[str, object] = {"limit": 3}
        if cursor is not None:
            params["cursor"] = cursor
        response = client.get(f"{ADMIN}/erasures", params=params, headers=headers)
        assert response.status_code == 200, response.text
        body = response.json()
        pages.append(body["completed"])
        cursor = body["next_cursor"]
        if cursor is None:
            break

    assert [len(page) for page in pages] == [3, 3, 1]
    all_rows = [row for page in pages for row in page]
    returned_ids = [row["participant_id"] for row in all_rows]
    # Newest first, no duplicates, none missing, and linked audit rows never reappear.
    assert returned_ids == list(reversed(expected_ids))
    timestamps = [datetime.fromisoformat(row["at"]) for row in all_rows]
    assert timestamps == sorted(timestamps, reverse=True)

    invalid = client.get(f"{ADMIN}/erasures", params={"cursor": "not-valid"}, headers=headers)
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "invalid_cursor"
