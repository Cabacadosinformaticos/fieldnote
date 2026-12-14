"""Tests for study participant management, approvals, identity access, and adherence."""

from datetime import UTC, date, datetime, time, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import (
    Activity,
    AuditLog,
    Availability,
    Consent,
    Entry,
    InviteCode,
    OutboxEvent,
    Participant,
    ParticipantIdentity,
    Prompt,
    StudyMember,
)
from app.models.enums import (
    AuditActorType,
    EntryType,
    InviteCodeKind,
    Locale,
    ParticipantStatus,
    PromptStatus,
    StudyRole,
    UserRole,
)
from app.security import codes, tokens

API = "/api/v1"


def _url(study, suffix: str = "") -> str:
    """Build the study-scoped participants endpoint path."""
    return f"{API}/studies/{study.id}/participants{suffix}"


def _add_member(session: Session, study, user, role: StudyRole = StudyRole.MEMBER) -> None:
    """Add a researcher to the study with the given role."""
    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _add_participant(client: TestClient, study, headers, **body) -> dict:
    """POST a new participant through the API and return the created JSON body."""
    response = client.post(_url(study), headers=headers, json={"alias": "P-01", **body})
    assert response.status_code == 201, response.text
    return response.json()


def test_add_participant_returns_the_personal_code_once_and_stores_only_its_hash(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Verify creating a participant returns the raw personal code once and only hashes it in DB."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)

    response = client.post(
        _url(study),
        headers=bearer_headers(user),
        json={"alias": "P-01", "name": "Ana Silva", "email": "ana@example.org"},
    )

    assert response.status_code == 201
    body = response.json()
    raw = body["invite_code"]["code"]
    assert codes.is_personal_code(raw)
    expires_at = datetime.fromisoformat(body["invite_code"]["expires_at"])
    assert timedelta(days=6, hours=23) < expires_at - datetime.now(UTC) <= timedelta(days=7)
    assert body["alias"] == "P-01"
    assert body["status"] == "active"
    assert body["entry_route"] == "personal_code"

    participant = session.scalar(select(Participant).where(Participant.alias == "P-01"))
    assert participant is not None
    assert str(participant.id) == body["id"]
    identity = session.get(ParticipantIdentity, participant.id)
    assert identity is not None and (identity.name, identity.email) == (
        "Ana Silva",
        "ana@example.org",
    )

    stored = session.scalar(select(InviteCode).where(InviteCode.participant_id == participant.id))
    assert stored is not None
    assert stored.kind == InviteCodeKind.PERSONAL
    assert stored.code_value is None
    assert stored.code_hash == codes.hash_code(raw)
    assert stored.used_at is None
    assert stored.expires_at == expires_at

    actions = {
        row.action
        for row in session.scalars(select(AuditLog).where(AuditLog.target == str(participant.id)))
    }
    assert {"participant_added", "participant_invite_issued"} <= actions


def test_add_participant_without_name_or_email_creates_no_identity_row(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Skip creating ParticipantIdentity when neither name nor email is provided."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)

    _add_participant(client, study, bearer_headers(user))

    assert session.scalars(select(ParticipantIdentity)).all() == []


def test_participant_endpoints_refuse_outsiders_and_anonymous_callers(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Reject unauthenticated callers with 401 and non-members with 403."""
    study = make_study()
    outsider = make_user(email="outsider@example.org")

    assert client.get(_url(study)).status_code == 401
    assert (
        client.post(
            _url(study), headers=bearer_headers(outsider), json={"alias": "P-01"}
        ).status_code
        == 403
    )
    assert client.get(_url(study), headers=bearer_headers(outsider)).status_code == 403


def test_issuing_a_new_personal_code_replaces_the_unused_one(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Ensure re-issuing a personal invite invalidates the previous unused code and audits it."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    headers = bearer_headers(user)
    added = _add_participant(client, study, headers)
    old_code = added["invite_code"]["code"]
    participant_id = added["id"]

    response = client.post(_url(study, f"/{participant_id}/invite-code"), headers=headers)

    assert response.status_code == 201
    new_code = response.json()["code"]
    assert new_code != old_code
    assert codes.is_personal_code(new_code)
    session.expire_all()
    assert (
        session.scalar(select(InviteCode).where(InviteCode.code_hash == codes.hash_code(old_code)))
        is None
    )
    stored = session.scalar(
        select(InviteCode).where(InviteCode.code_hash == codes.hash_code(new_code))
    )
    assert stored is not None
    audits = session.scalars(
        select(AuditLog).where(
            AuditLog.target == participant_id, AuditLog.action == "participant_invite_issued"
        )
    ).all()
    assert len(audits) == 2


def test_list_shows_states_and_how_each_participant_entered(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Check participant listing exposes status, entry_route, and hides metadata while erasing."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    headers = bearer_headers(user)
    added = _add_participant(client, study, headers)

    study_code = InviteCode(
        study_id=study.id,
        kind=InviteCodeKind.STUDY,
        code_value=codes.generate_study_code(),
        name="Cartaz",
        expires_at=datetime.now(UTC) + timedelta(days=7),
    )
    session.add(study_code)
    session.flush()
    pending = Participant(
        study_id=study.id,
        status=ParticipantStatus.PENDING_APPROVAL,
        admitted_by_code_id=study_code.id,
        entered_at=datetime.now(UTC),
        device_token_hash=tokens.hash_token(codes.generate_device_token()),
    )
    removed = Participant(
        study_id=study.id,
        alias="P-09",
        status=ParticipantStatus.REMOVED,
        entered_at=datetime.now(UTC),
        erasure_due_at=None,
    )
    erasing = Participant(
        study_id=study.id,
        alias="P-10",
        status=ParticipantStatus.ERASURE_SCHEDULED,
        entered_at=datetime.now(UTC),
        erasure_due_at=datetime.now(UTC) + timedelta(days=7),
    )
    session.add_all([pending, removed, erasing])
    session.commit()

    response = client.get(_url(study), headers=headers)

    assert response.status_code == 200
    rows = {row["id"]: row for row in response.json()}
    assert rows[added["id"]]["entry_route"] == "personal_code"
    assert rows[str(pending.id)]["alias"] is None
    assert rows[str(pending.id)]["status"] == "pending_approval"
    assert rows[str(pending.id)]["entry_route"] == "study_code"
    assert rows[str(removed.id)]["status"] == "removed"
    assert rows[str(removed.id)]["entry_route"] == "pool"
    assert rows[str(erasing.id)]["status"] == "erasure_scheduled"
    assert rows[str(erasing.id)]["erasure_due_at"] is not None
    assert rows[str(erasing.id)]["entered_at"] is None
    assert rows[str(erasing.id)]["entry_route"] is None


@pytest.mark.parametrize(
    ("decision", "expected_status"),
    [
        ("approve", ParticipantStatus.ACTIVE),
        ("decline", ParticipantStatus.DECLINED),
    ],
)
def test_approval_decisions_write_outbox_events(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch,
    decision: str,
    expected_status: ParticipantStatus,
) -> None:
    """Verify approving or declining a pending participant records a participant.decided outbox event."""
    from app.services import push_notice

    monkeypatch.setattr(push_notice.settings, "push_enabled", False)
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = Participant(
        study_id=study.id,
        status=ParticipantStatus.PENDING_APPROVAL,
        push_token="ExponentPushToken[test]",
        entered_at=datetime.now(UTC),
    )
    session.add(participant)
    session.commit()

    response = client.post(
        f"{API}/studies/{study.id}/approvals/{participant.id}/{decision}",
        headers=bearer_headers(user),
    )

    assert response.status_code == 200
    assert response.json()["status"] == expected_status.value
    event = session.scalar(
        select(OutboxEvent).where(OutboxEvent.event_type == "participant.decided")
    )
    assert event is not None
    assert event.payload == {
        "study_id": str(study.id),
        "participant_id": str(participant.id),
        "decision": "approved" if decision == "approve" else "declined",
        "decided_at": participant.decided_at.isoformat(),
    }


def test_approval_response_succeeds_when_push_transport_fails(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch,
) -> None:
    """Keep approval decisions 200 OK even if the push notification transport throws."""
    from app.routers import participants as participant_router
    from app.services import push_notice

    monkeypatch.setattr(push_notice.settings, "push_enabled", True)

    def failing_send(*args):
        raise OSError("network unavailable")

    monkeypatch.setattr(
        participant_router,
        "notify_participation_decided",
        lambda token, study_id: push_notice.notify_participation_decided(
            token, study_id, send=failing_send
        ),
    )
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = Participant(
        study_id=study.id,
        status=ParticipantStatus.PENDING_APPROVAL,
        push_token="ExponentPushToken[test]",
        entered_at=datetime.now(UTC),
    )
    session.add(participant)
    session.commit()

    response = client.post(
        f"{API}/studies/{study.id}/approvals/{participant.id}/approve",
        headers=bearer_headers(user),
    )

    assert response.status_code == 200
    assert response.json()["status"] == ParticipantStatus.ACTIVE.value


def test_list_and_detail_include_consent_availability_and_last_entry(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Ensure list and detail include consent, availability, locale, and last_entry_at without PII."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    headers = bearer_headers(user)
    participant = make_participant(study, alias="P-20")
    participant.locale = Locale.PT
    consented_at = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    latest = datetime(2026, 10, 3, 18, 0, tzinfo=UTC)
    session.add_all(
        [
            Consent(participant_id=participant.id, version="1.0", accepted_at=consented_at),
            Availability(
                participant_id=participant.id,
                start_time=time(9, 0),
                end_time=time(12, 0),
                weekdays=[1, 2, 3],
            ),
            Entry(
                participant_id=participant.id,
                entry_type=EntryType.TEXT,
                content_sha256="a" * 64,
                recorded_at=latest - timedelta(hours=1),
                received_at=latest - timedelta(hours=1),
            ),
            Entry(
                participant_id=participant.id,
                entry_type=EntryType.TEXT,
                content_sha256="b" * 64,
                recorded_at=latest,
                received_at=latest,
            ),
        ]
    )
    session.commit()

    listed = client.get(_url(study), headers=headers)
    detail = client.get(_url(study, f"/{participant.id}"), headers=headers)

    assert listed.status_code == detail.status_code == 200
    row = next(item for item in listed.json() if item["id"] == str(participant.id))
    for body in (row, detail.json()):
        assert datetime.fromisoformat(body["consented_at"].replace("Z", "+00:00")) == consented_at
        assert body["consent_version"] == "1.0"
        assert body["locale"] == "pt"
        assert body["availability_summary"]["any_time"] is False
        assert body["availability_summary"]["intervals"] == [
            {"start_time": "09:00:00", "end_time": "12:00:00", "weekdays": [1, 2, 3]}
        ]
        assert datetime.fromisoformat(body["last_entry_at"].replace("Z", "+00:00")) == latest
        assert "name" not in body
        assert "email" not in body


def test_get_one_participant_is_scoped_to_the_study(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Return 404 when fetching a participant that belongs to a different study."""
    study = make_study()
    other_study = make_study(title="Other")
    user = make_user()
    _add_member(session, study, user)
    headers = bearer_headers(user)
    added = _add_participant(client, study, headers)
    foreign = Participant(study_id=other_study.id, alias="X-01", entered_at=datetime.now(UTC))
    session.add(foreign)
    session.commit()

    found = client.get(_url(study, f"/{added['id']}"), headers=headers)
    missing = client.get(_url(study, f"/{foreign.id}"), headers=headers)

    assert found.status_code == 200
    assert found.json()["alias"] == "P-01"
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "participant_not_found"


def test_remove_cancels_planned_prompts_keeps_sent_ones_and_audits(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Removing a participant deletes future planned prompts while keeping sent prompts and entries."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    headers = bearer_headers(user)
    added = _add_participant(client, study, headers)
    participant = session.get(Participant, added["id"])
    assert participant is not None

    activity = Activity(
        study_id=study.id,
        title="Walk",
        entry_types=["text"],
        prompts_per_day=1,
        window_start=time(9, 0),
        window_end=time(21, 0),
        min_gap_minutes=60,
        expected_minutes=5,
    )
    session.add(activity)
    session.flush()
    planned = Prompt(
        activity_id=activity.id,
        participant_id=participant.id,
        plan_date=date.today(),
        occurrence=1,
        status=PromptStatus.PLANNED,
    )
    sent = Prompt(
        activity_id=activity.id,
        participant_id=participant.id,
        plan_date=date.today(),
        occurrence=2,
        status=PromptStatus.SENT,
        sent_at=datetime.now(UTC),
    )
    entry = Entry(
        participant_id=participant.id,
        activity_id=activity.id,
        entry_type=EntryType.TEXT,
        content_sha256="a" * 64,
        recorded_at=datetime.now(UTC),
        body="already sent",
    )
    session.add_all([planned, sent, entry])
    session.commit()
    planned_id, sent_id, entry_id = planned.id, sent.id, entry.id

    response = client.post(_url(study, f"/{added['id']}/remove"), headers=headers)

    assert response.status_code == 204
    session.expire_all()
    assert session.get(Participant, participant.id).status == ParticipantStatus.REMOVED
    assert session.get(Prompt, planned_id) is None
    assert session.get(Prompt, sent_id) is not None
    assert session.get(Entry, entry_id) is not None
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.target == str(participant.id), AuditLog.action == "participant_removed"
        )
    )
    assert audit is not None


def test_identity_is_readable_only_by_the_owner_and_admins_and_every_read_is_audited(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Restrict /identity PII reads to PI and admins and log every read in AuditLog."""
    study = make_study()
    owner = make_user(email="owner@example.org")
    co_investigator = make_user(email="co@example.org")
    member = make_user(email="member@example.org")
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, co_investigator, StudyRole.CO_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)
    added = _add_participant(
        client,
        study,
        bearer_headers(owner),
        name="Ana Silva",
        email="ana@example.org",
    )
    url = _url(study, f"/{added['id']}/identity")

    assert client.get(url, headers=bearer_headers(co_investigator)).status_code == 403
    assert client.get(url, headers=bearer_headers(member)).status_code == 403

    owner_read = client.get(url, headers=bearer_headers(owner))
    assert owner_read.status_code == 200
    assert owner_read.json() == {"name": "Ana Silva", "email": "ana@example.org"}
    admin_read = client.get(url, headers=bearer_headers(admin))
    assert admin_read.status_code == 200
    assert admin_read.json() == {"name": "Ana Silva", "email": "ana@example.org"}

    reads = session.scalars(
        select(AuditLog).where(
            AuditLog.target == added["id"], AuditLog.action == "participant_identity_read"
        )
    ).all()
    assert len(reads) == 2
    assert {row.actor_id for row in reads} == {owner.id, admin.id}


def test_identity_is_hidden_while_an_erasure_is_scheduled(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Return 404 and write no audit log when reading identity during scheduled erasure."""
    study = make_study()
    owner = make_user()
    _add_member(session, study, owner, StudyRole.PRINCIPAL_INVESTIGATOR)
    headers = bearer_headers(owner)
    added = _add_participant(client, study, headers, name="Ana")
    participant = session.get(Participant, added["id"])
    assert participant is not None
    participant.status = ParticipantStatus.ERASURE_SCHEDULED
    participant.erasure_due_at = datetime.now(UTC) + timedelta(days=7)
    session.commit()

    response = client.get(_url(study, f"/{added['id']}/identity"), headers=headers)

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "participant_not_found"
    assert (
        session.scalar(select(AuditLog).where(AuditLog.action == "participant_identity_read"))
        is None
    )


def test_two_participants_of_a_study_cannot_share_an_alias(
    session: Session, make_study, make_participant
) -> None:
    """Enforce the per-study unique alias constraint at the database level."""
    study = make_study()
    make_participant(study, alias="P-01")
    session.add(
        Participant(
            study_id=study.id,
            alias="P-01",
            entered_at=datetime.now(UTC),
        )
    )

    with pytest.raises(IntegrityError):
        session.commit()
    session.rollback()


def test_a_participant_shows_the_invitation_state_until_the_invitation_is_accepted(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Track invite_state transitions from unused -> expired -> None once consent is recorded."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    headers = bearer_headers(user)
    added = _add_participant(client, study, headers)
    participant_id = added["id"]

    def invite_state() -> str | None:
        return client.get(_url(study, f"/{participant_id}"), headers=headers).json()["invite_state"]

    assert invite_state() == "unused"
    code_row = session.scalar(select(InviteCode).where(InviteCode.participant_id == added["id"]))
    code_row.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    session.commit()
    assert invite_state() == "expired"

    session.add(Consent(participant_id=participant_id, version="1"))
    session.commit()
    assert invite_state() is None


@pytest.mark.parametrize(
    ("status", "expected_status", "expected_code"),
    [
        (ParticipantStatus.ACTIVE, 204, None),
        (ParticipantStatus.WITHDRAWN, 204, None),
        (ParticipantStatus.PENDING_APPROVAL, 409, "use_decline_for_pending"),
        (ParticipantStatus.ERASURE_SCHEDULED, 409, "participant_not_removable"),
        (ParticipantStatus.REMOVED, 409, "participant_not_removable"),
        (ParticipantStatus.DECLINED, 409, "participant_not_removable"),
    ],
)
def test_remove_participant_checks_status(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    status: ParticipantStatus,
    expected_status: int,
    expected_code: str | None,
) -> None:
    """Only active and withdrawn participants can be removed; other statuses return 409."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study, alias="P-30")
    participant.status = status
    if status == ParticipantStatus.ERASURE_SCHEDULED:
        participant.erasure_due_at = datetime.now(UTC) + timedelta(days=7)
    session.commit()

    response = client.post(_url(study, f"/{participant.id}/remove"), headers=bearer_headers(user))

    assert response.status_code == expected_status, response.text
    session.expire_all()
    refreshed = session.get(Participant, participant.id)
    assert refreshed is not None
    audits = session.scalars(
        select(AuditLog).where(
            AuditLog.target == str(participant.id),
            AuditLog.action == "participant_removed",
        )
    ).all()
    if expected_code is None:
        assert refreshed.status == ParticipantStatus.REMOVED
        assert len(audits) == 1
    else:
        assert response.json()["error"]["code"] == expected_code
        assert refreshed.status == status
        assert audits == []


@pytest.mark.parametrize(
    ("status", "expected_status", "expected_code"),
    [
        (ParticipantStatus.ACTIVE, 201, None),
        (ParticipantStatus.WITHDRAWN, 201, None),
        (ParticipantStatus.PENDING_APPROVAL, 409, "participant_not_invitable"),
        (ParticipantStatus.ERASURE_SCHEDULED, 409, "participant_not_invitable"),
        (ParticipantStatus.REMOVED, 409, "participant_not_invitable"),
        (ParticipantStatus.DECLINED, 409, "participant_not_invitable"),
    ],
)
def test_issue_personal_code_checks_status(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    status: ParticipantStatus,
    expected_status: int,
    expected_code: str | None,
) -> None:
    """Only active and withdrawn participants may receive a new personal invite code."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study, alias="P-31")
    participant.status = status
    session.commit()

    response = client.post(
        _url(study, f"/{participant.id}/invite-code"), headers=bearer_headers(user)
    )

    assert response.status_code == expected_status, response.text
    session.expire_all()
    audits = session.scalars(
        select(AuditLog).where(
            AuditLog.target == str(participant.id),
            AuditLog.action == "participant_invite_issued",
        )
    ).all()
    invite_rows = session.scalars(
        select(InviteCode).where(InviteCode.participant_id == participant.id)
    ).all()
    if expected_code is None:
        assert codes.is_personal_code(response.json()["code"])
        assert len(audits) == 1
        assert len(invite_rows) == 1
    else:
        assert response.json()["error"]["code"] == expected_code
        assert audits == []
        assert invite_rows == []


def test_add_participant_without_alias_assigns_next_under_lock_and_respects_audit_max(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Auto-assign sequential aliases under a study row lock, accounting for erased aliases."""
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    headers = bearer_headers(user)

    # Existing P-03 and erased P-05 in the audit log must push the next alias
    # to P-06.
    make_participant(study, alias="P-03")
    session.add(
        AuditLog(
            actor_type=AuditActorType.USER,
            actor_id=user.id,
            action="participant_erased",
            target=str(study.id),
            details={"study_id": str(study.id), "alias": "P-05", "entries": 0, "files": 0},
        )
    )
    session.commit()

    statements: list[str] = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)

    engine = session.get_bind()
    event.listen(engine, "before_cursor_execute", capture)
    try:
        first = client.post(_url(study), headers=headers, json={"name": "Ana"})
        second = client.post(_url(study), headers=headers, json={"name": "Bruno"})
    finally:
        event.remove(engine, "before_cursor_execute", capture)

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert first.json()["alias"] == "P-06"
    assert second.json()["alias"] == "P-07"
    # o lock no estudo tem de acontecer antes de calcular o próximo alias
    assert any("FOR NO KEY UPDATE" in stmt and "study" in stmt for stmt in statements)

    explicit = client.post(_url(study), headers=headers, json={"alias": "P-99"})
    assert explicit.status_code == 201, explicit.text
    assert explicit.json()["alias"] == "P-99"


def test_list_includes_recent_adherence_for_visible_participants_only(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    """Include recent adherence only for visible statuses and exclude planned prompts from denominator."""
    study = make_study()
    study.starts_on = date.today() - timedelta(days=5)
    study.ends_on = date.today() + timedelta(days=5)
    user = make_user()
    _add_member(session, study, user)

    activity = Activity(
        study_id=study.id,
        title="Walk",
        entry_types=["text"],
        prompts_per_day=3,
        window_start=time(9, 0),
        window_end=time(21, 0),
        min_gap_minutes=60,
        expected_minutes=5,
    )
    session.add(activity)
    session.flush()

    active = make_participant(study, alias="P-01")
    withdrawn = make_participant(study, alias="P-02")
    withdrawn.status = ParticipantStatus.WITHDRAWN
    pending = make_participant(study, alias="P-03")
    pending.status = ParticipantStatus.PENDING_APPROVAL
    declined = make_participant(study, alias="P-04")
    declined.status = ParticipantStatus.DECLINED
    erasing = make_participant(study, alias="P-05")
    erasing.status = ParticipantStatus.ERASURE_SCHEDULED
    erasing.erasure_due_at = datetime.now(UTC) + timedelta(days=7)

    today = date.today()
    yesterday = today - timedelta(days=1)
    session.add_all(
        [
            Prompt(
                activity_id=activity.id,
                participant_id=active.id,
                plan_date=today,
                occurrence=1,
                status=PromptStatus.ANSWERED,
            ),
            Prompt(
                activity_id=activity.id,
                participant_id=active.id,
                plan_date=today,
                occurrence=2,
                status=PromptStatus.EXPIRED,
            ),
            # Planned prompts have not been sent yet, so they stay out of the denominator.
            Prompt(
                activity_id=activity.id,
                participant_id=active.id,
                plan_date=today,
                occurrence=3,
                status=PromptStatus.PLANNED,
            ),
            Prompt(
                activity_id=activity.id,
                participant_id=withdrawn.id,
                plan_date=yesterday,
                occurrence=1,
                status=PromptStatus.SENT,
            ),
            Prompt(
                activity_id=activity.id,
                participant_id=erasing.id,
                plan_date=today,
                occurrence=1,
                status=PromptStatus.ANSWERED,
            ),
            Prompt(
                activity_id=activity.id,
                participant_id=declined.id,
                plan_date=today,
                occurrence=1,
                status=PromptStatus.ANSWERED,
            ),
        ]
    )
    session.commit()

    response = client.get(_url(study), headers=bearer_headers(user))

    assert response.status_code == 200, response.text
    rows = {row["id"]: row for row in response.json()}

    active_today = next(
        item
        for item in rows[str(active.id)]["adherence_recent"]
        if item["date"] == today.isoformat()
    )
    assert active_today == {"date": today.isoformat(), "answered": 1, "sent": 2}
    withdrawn_yesterday = next(
        item
        for item in rows[str(withdrawn.id)]["adherence_recent"]
        if item["date"] == yesterday.isoformat()
    )
    assert withdrawn_yesterday == {"date": yesterday.isoformat(), "answered": 0, "sent": 1}
    assert rows[str(pending.id)]["adherence_recent"] == []
    assert rows[str(declined.id)]["adherence_recent"] == []
    assert rows[str(erasing.id)]["adherence_recent"] == []


def test_list_with_100_participants_runs_bounded_queries(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Keep query count bounded for 100 participants so listing never regresses to N+1."""
    study = make_study()
    study.starts_on = date.today() - timedelta(days=3)
    study.ends_on = date.today() + timedelta(days=3)
    user = make_user()
    _add_member(session, study, user)

    activity = Activity(
        study_id=study.id,
        title="Check-in",
        entry_types=["text"],
        prompts_per_day=1,
        window_start=time(9, 0),
        window_end=time(21, 0),
        min_gap_minutes=60,
        expected_minutes=2,
    )
    session.add(activity)
    session.flush()

    # Yes, 100 participants takes a moment to seed, worth it to catch N+1 regressions.
    participants = [
        Participant(
            study_id=study.id,
            alias=f"P-{index:03d}",
            status=ParticipantStatus.ACTIVE,
            entered_at=datetime.now(UTC),
        )
        for index in range(1, 101)
    ]
    session.add_all(participants)
    session.flush()
    today = date.today()
    session.add_all(
        [
            Prompt(
                activity_id=activity.id,
                participant_id=participant.id,
                plan_date=today,
                occurrence=1,
                status=PromptStatus.ANSWERED,
            )
            for participant in participants
        ]
    )
    session.commit()

    statements: list[str] = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)

    engine = session.get_bind()
    event.listen(engine, "before_cursor_execute", capture)
    try:
        response = client.get(_url(study), headers=bearer_headers(user))
    finally:
        event.remove(engine, "before_cursor_execute", capture)

    assert response.status_code == 200, response.text
    assert len(response.json()) == 100
    assert len(statements) <= 15, f"Expected bounded queries, got {len(statements)}"
