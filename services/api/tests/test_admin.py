"""Admin endpoints tests: account provisioning, locking, TOTP reset, study overview, and audit log."""

import uuid
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    AccountParticipation,
    Activity,
    AuditLog,
    Entry,
    ParticipantAccount,
    PasswordResetToken,
    Prompt,
    RefreshToken,
    StudyMember,
    UserAccount,
)
from app.models.enums import (
    AuditActorType,
    EntryType,
    ParticipantStatus,
    PromptStatus,
    StudyRole,
    StudyStatus,
    UserRole,
)
from app.routers import admin as admin_router
from app.security import origin, tokens, totp
from app.security.audit import record
from app.security.passwords import verify_password
from app.security.tokens import hash_token
from app.services import mail
from app.services.erasure import ErasureResult

API = "/api/v1"
ADMIN = f"{API}/admin"
LOGIN = f"{API}/auth/login"
PASSWORD = "correct horse battery staple"


@pytest.fixture
def admin(make_user) -> UserAccount:
    """Admin user fixture for /admin requests."""
    return make_user(email="admin@example.org", role=UserRole.ADMIN)


@pytest.fixture
def researcher(make_user) -> UserAccount:
    """Standard researcher fixture used both as target and unauthorized caller."""
    return make_user(email="researcher@example.org")


@pytest.fixture
def sent_links(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    """Capture outbound account-setup links instead of hitting SMTP."""
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(mail, "send_account_link", lambda to, token: sent.append((to, token)))
    return sent


def _add_event(
    session: Session,
    action: str,
    *,
    at: datetime,
    actor_type: AuditActorType = AuditActorType.USER,
    actor_id: uuid.UUID | None = None,
    target: str | None = None,
    details: dict[str, object] | None = None,
) -> AuditLog:
    """Seed an AuditLog row with a controlled timestamp for filtering and pagination tests."""
    event = AuditLog(
        actor_type=actor_type,
        actor_id=actor_id,
        action=action,
        target=target,
        details=details,
        at=at,
    )
    session.add(event)
    session.commit()
    return event


def test_accounts_are_admin_only(
    client: TestClient, admin: UserAccount, researcher: UserAccount, bearer_headers
) -> None:
    """Reject unauthenticated (401) and researcher (403) callers on /admin/accounts."""
    assert client.get(f"{ADMIN}/accounts").status_code == 401
    assert client.get(f"{ADMIN}/accounts", headers=bearer_headers(researcher)).status_code == 403
    assert (
        client.post(
            f"{ADMIN}/accounts",
            headers=bearer_headers(researcher),
            json={"email": "new@example.org"},
        ).status_code
        == 403
    )


def test_create_account_mails_a_link_and_stores_no_usable_password(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    bearer_headers,
    sent_links: list[tuple[str, str]],
) -> None:
    """Verify admin provisioning normalises email/name, emails a setup token, and leaves no guessable password."""
    response = client.post(
        f"{ADMIN}/accounts",
        headers=bearer_headers(admin),
        json={
            "email": "  New.Researcher@Example.ORG ",
            "name": "  Sofia Antunes ",
            "role": "researcher",
        },
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["email"] == "new.researcher@example.org"
    assert body["name"] == "Sofia Antunes"
    assert body["role"] == "researcher"
    assert body["state"] == "active"
    assert body["locked"] is False
    assert body["studies"] == 0
    assert body["last_session_at"] is None
    assert body["totp_enrolled"] is False
    assert body["mail_sent"] is True
    # No temporary passwords in responses, ever.
    assert "temporary_password" not in body

    stored = session.scalar(
        select(UserAccount).where(UserAccount.email == "new.researcher@example.org")
    )
    assert stored is not None
    assert str(stored.id) == body["id"]
    assert stored.name == "Sofia Antunes"
    assert not verify_password(stored.password_hash, "")
    assert not verify_password(stored.password_hash, "correct horse battery staple")

    token_row = session.scalar(
        select(PasswordResetToken).where(PasswordResetToken.user_id == stored.id)
    )
    assert token_row is not None
    assert len(sent_links) == 1
    assert sent_links[0][0] == "new.researcher@example.org"
    assert token_row.token_hash == hash_token(sent_links[0][1])

    for action in ("account_created", "account_link_sent"):
        audit = session.scalar(
            select(AuditLog).where(AuditLog.action == action, AuditLog.target == str(stored.id))
        )
        assert audit is not None
        assert audit.actor_id == admin.id
        assert audit.actor_type == AuditActorType.USER

    login = client.post(LOGIN, json={"email": "new.researcher@example.org", "password": "anything"})
    assert login.status_code == 401


def test_create_account_reports_mail_failure_but_keeps_the_account(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When SMTP fails on creation, keep the account (201, mail_sent=False), drop the orphan token, and audit it."""
    def fail(to: str, token: str) -> None:
        raise mail.MailUnavailable("down")

    monkeypatch.setattr(mail, "send_account_link", fail)

    response = client.post(
        f"{ADMIN}/accounts",
        headers=bearer_headers(admin),
        json={"email": "no.mail@example.org"},
    )

    assert response.status_code == 201, response.text
    assert response.json()["mail_sent"] is False
    stored = session.scalar(select(UserAccount).where(UserAccount.email == "no.mail@example.org"))
    assert stored is not None
    assert (
        session.scalar(select(PasswordResetToken).where(PasswordResetToken.user_id == stored.id))
        is None
    )
    failed = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "account_link_failed", AuditLog.target == str(stored.id)
        )
    )
    assert failed is not None


def test_create_account_refuses_a_duplicate_email_ignoring_case(
    client: TestClient,
    admin: UserAccount,
    bearer_headers,
    sent_links: list[tuple[str, str]],
) -> None:
    """Reject duplicate emails regardless of casing with 409 email_in_use."""
    headers = bearer_headers(admin)
    first = client.post(f"{ADMIN}/accounts", headers=headers, json={"email": "ana@example.org"})
    second = client.post(f"{ADMIN}/accounts", headers=headers, json={"email": "ANA@example.org"})

    assert first.status_code == 201
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "email_in_use"


def test_list_accounts_shows_role_state_studies_and_last_session(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    researcher: UserAccount,
    make_study,
    bearer_headers,
) -> None:
    """Verify /admin/accounts aggregates study count and last login timestamp per user."""
    study = make_study()
    researcher.name = "Inês Marques"
    session.add(StudyMember(study_id=study.id, user_id=researcher.id, role=StudyRole.MEMBER))
    seen_at = datetime(2026, 11, 4, 9, 30, tzinfo=UTC)
    session.add(
        AuditLog(
            actor_type=AuditActorType.USER,
            actor_id=researcher.id,
            action="login",
            target=str(researcher.id),
            details={"role": "researcher"},
            at=seen_at,
        )
    )
    session.commit()

    response = client.get(f"{ADMIN}/accounts", headers=bearer_headers(admin))

    assert response.status_code == 200
    rows = {row["email"]: row for row in response.json()}
    assert rows["admin@example.org"]["role"] == "admin"
    assert rows["admin@example.org"]["state"] == "active"
    assert rows["admin@example.org"]["studies"] == 0
    assert rows["admin@example.org"]["name"] is None
    assert rows["researcher@example.org"]["name"] == "Inês Marques"
    assert rows["researcher@example.org"]["role"] == "researcher"
    assert rows["researcher@example.org"]["state"] == "active"
    assert rows["researcher@example.org"]["locked"] is False
    assert rows["researcher@example.org"]["studies"] == 1
    assert rows["researcher@example.org"]["last_session_at"].startswith("2026-11-04T09:30:00")


def test_change_role_is_audited_and_a_user_cannot_change_their_own_role(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    researcher: UserAccount,
    bearer_headers,
) -> None:
    """Audit role changes and prevent an admin from demoting or editing their own role (409)."""
    headers = bearer_headers(admin)
    response = client.patch(
        f"{ADMIN}/accounts/{researcher.id}", headers=headers, json={"role": "admin"}
    )

    assert response.status_code == 200
    assert response.json()["role"] == "admin"
    session.expire_all()
    assert session.get(UserAccount, researcher.id).role == UserRole.ADMIN
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "account_role_changed", AuditLog.target == str(researcher.id)
        )
    )
    assert audit is not None
    assert audit.details == {"email": "researcher@example.org", "role": "admin"}

    own = client.patch(f"{ADMIN}/accounts/{admin.id}", headers=headers, json={"role": "researcher"})
    assert own.status_code == 409
    assert own.json()["error"]["code"] == "cannot_change_own_role"


def test_lock_revokes_refresh_tokens_and_blocks_sign_in_until_unlocked(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    researcher: UserAccount,
    bearer_headers,
) -> None:
    """Verify admin deactivation revokes refresh tokens, blocks login, and logs deactivation/reactivation."""
    _, refresh = tokens.create_refresh_token(session, researcher.id)
    session.commit()
    headers = bearer_headers(admin)

    locked = client.post(f"{ADMIN}/accounts/{researcher.id}/lock", headers=headers)

    assert locked.status_code == 200
    assert locked.json()["locked"] is True
    assert locked.json()["state"] == "deactivated"
    session.expire_all()
    assert session.get(RefreshToken, refresh.id).revoked_at is not None
    blocked = client.post(LOGIN, json={"email": researcher.email, "password": PASSWORD})
    assert blocked.status_code == 429
    assert blocked.json()["error"]["code"] == "account_locked"
    assert (
        session.scalar(
            select(AuditLog).where(
                AuditLog.action == "account_deactivated", AuditLog.target == str(researcher.id)
            )
        )
        is not None
    )

    unlocked = client.post(f"{ADMIN}/accounts/{researcher.id}/unlock", headers=headers)

    assert unlocked.status_code == 200
    assert unlocked.json()["locked"] is False
    assert unlocked.json()["state"] == "active"
    session.expire_all()
    assert session.get(UserAccount, researcher.id).locked_until is None
    login = client.post(LOGIN, json={"email": researcher.email, "password": PASSWORD})
    assert login.status_code == 200
    assert (
        session.scalar(
            select(AuditLog).where(
                AuditLog.action == "account_reactivated", AuditLog.target == str(researcher.id)
            )
        )
        is not None
    )


def test_unlock_after_temporary_lockout_records_account_unlocked(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    researcher: UserAccount,
    bearer_headers,
) -> None:
    """Unlocking a temporary brute-force lockout writes account_unlocked (distinct from admin reactivation)."""
    researcher.locked_until = datetime.now(UTC) + timedelta(minutes=15)
    researcher.failed_logins = 5
    session.commit()

    response = client.post(
        f"{ADMIN}/accounts/{researcher.id}/unlock",
        headers=bearer_headers(admin),
    )

    assert response.status_code == 200
    assert response.json()["state"] == "active"
    assert (
        session.scalar(
            select(AuditLog).where(
                AuditLog.action == "account_unlocked", AuditLog.target == str(researcher.id)
            )
        )
        is not None
    )


def test_reset_totp_clears_secret_revokes_tokens_and_forces_reenrolment(
    client: TestClient,
    session: Session,
    make_user,
    researcher: UserAccount,
    bearer_headers,
) -> None:
    """Verify TOTP reset wipes secret/confirmation/step, revokes sessions, and blocks self-reset."""
    actor = make_user(
        email="admin-one@example.org", role=UserRole.ADMIN, totp_secret=totp.generate_secret()
    )
    target = make_user(
        email="admin-two@example.org", role=UserRole.ADMIN, totp_secret=totp.generate_secret()
    )
    target.last_totp_step = 12345
    _, refresh = tokens.create_refresh_token(session, target.id)
    session.commit()

    forbidden = client.post(
        f"{ADMIN}/accounts/{target.id}/reset-totp", headers=bearer_headers(researcher)
    )
    assert forbidden.status_code == 403

    own = client.post(f"{ADMIN}/accounts/{actor.id}/reset-totp", headers=bearer_headers(actor))
    assert own.status_code == 409
    assert own.json()["error"]["code"] == "cannot_reset_own_totp"

    missing = client.post(
        f"{ADMIN}/accounts/{uuid.uuid4()}/reset-totp", headers=bearer_headers(actor)
    )
    assert missing.status_code == 404

    reset = client.post(f"{ADMIN}/accounts/{target.id}/reset-totp", headers=bearer_headers(actor))
    assert reset.status_code == 200, reset.text
    assert reset.json()["totp_enrolled"] is False

    session.expire_all()
    stored = session.get(UserAccount, target.id)
    assert stored is not None
    assert stored.totp_secret is None
    assert stored.totp_confirmed_at is None
    assert stored.last_totp_step is None
    assert session.get(RefreshToken, refresh.id).revoked_at is not None

    audit = session.scalar(
        select(AuditLog).where(AuditLog.action == "totp_reset", AuditLog.target == str(target.id))
    )
    assert audit is not None
    assert audit.actor_id == actor.id

    next_login = client.post(LOGIN, json={"email": target.email, "password": PASSWORD})
    assert next_login.status_code == 403
    assert next_login.json()["error"]["code"] == "totp_enrolment_required"


def test_lock_immediately_rejects_an_existing_access_token(
    client: TestClient,
    admin: UserAccount,
    researcher: UserAccount,
    bearer_headers,
) -> None:
    """Even a non-expired JWT must fail immediately once the account is locked (DB check in auth dep)."""
    signed_in = client.post(
        LOGIN, json={"email": researcher.email, "password": PASSWORD}
    )
    assert signed_in.status_code == 200
    old_token = signed_in.json()["access_token"]

    locked = client.post(f"{ADMIN}/accounts/{researcher.id}/lock", headers=bearer_headers(admin))
    assert locked.status_code == 200

    refused = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {old_token}"})

    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "account_locked"


def test_erasure_rejects_reuse_of_a_totp_step(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Immediate erasure requires a fresh TOTP code; replaying the same step fails with invalid_totp and audits it."""
    secret = totp.generate_secret()
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN, totp_secret=secret)
    participant = make_participant(make_study())
    erased: list[uuid.UUID] = []

    def fake_erase(_session: Session, _admin: UserAccount, participant_id: uuid.UUID):
        erased.append(participant_id)
        return ErasureResult(participant_id=participant_id, entries=0, files=0)

    monkeypatch.setattr(admin_router.erasure_service, "erase_participant_now", fake_erase)
    url = f"{ADMIN}/participants/{participant.id}/erasure"
    payload = {"totp_code": totp.generate_code(secret)}
    headers = bearer_headers(admin)

    accepted = client.post(url, headers=headers, json=payload)
    reused = client.post(url, headers=headers, json=payload)

    assert accepted.status_code == 200
    assert reused.status_code == 401
    assert reused.json()["error"]["code"] == "invalid_totp"
    assert erased == [participant.id]
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "erasure_failed",
            AuditLog.target == str(participant.id),
        )
    )
    assert audit is not None and audit.details == {"reason": "bad_totp"}


def test_an_administrator_cannot_deactivate_their_own_account(
    client: TestClient, admin: UserAccount, bearer_headers
) -> None:
    """Prevent the last admin from locking themselves out via 409."""
    headers = bearer_headers(admin)

    assert client.post(f"{ADMIN}/accounts/{admin.id}/lock", headers=headers).status_code == 409


def test_send_link_mails_a_single_use_token(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    researcher: UserAccount,
    bearer_headers,
    sent_links: list[tuple[str, str]],
) -> None:
    """Check /send-link hashes the emailed token and lets the user confirm a new password exactly once."""
    response = client.post(
        f"{ADMIN}/accounts/{researcher.id}/send-link", headers=bearer_headers(admin)
    )

    assert response.status_code == 200
    assert response.json() == {"mail_sent": True}
    assert [to for to, _ in sent_links] == [researcher.email]
    raw = sent_links[0][1]
    row = session.scalar(
        select(PasswordResetToken).where(PasswordResetToken.user_id == researcher.id)
    )
    assert row is not None
    assert row.token_hash == hash_token(raw)
    assert row.token_hash != raw
    audit = session.scalar(
        select(AuditLog).where(
            AuditLog.action == "account_link_sent", AuditLog.target == str(researcher.id)
        )
    )
    assert audit is not None
    assert audit.actor_id == admin.id

    confirmed = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": raw, "new_password": "a brand new password"},
    )
    assert confirmed.status_code == 204
    replay = client.post(
        "/api/v1/auth/password-reset/confirm",
        json={"token": raw, "new_password": "another password"},
    )
    assert replay.status_code == 400


def test_send_link_reports_mail_failure_and_stores_no_token(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    researcher: UserAccount,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """If /send-link fails to send mail, leave no dangling reset token in DB and audit account_link_failed."""
    def fail(to: str, token: str) -> None:
        raise mail.MailUnavailable("down")

    monkeypatch.setattr(mail, "send_account_link", fail)

    response = client.post(
        f"{ADMIN}/accounts/{researcher.id}/send-link", headers=bearer_headers(admin)
    )

    assert response.status_code == 200
    assert response.json() == {"mail_sent": False}
    assert (
        session.scalar(
            select(PasswordResetToken).where(PasswordResetToken.user_id == researcher.id)
        )
        is None
    )
    assert (
        session.scalar(
            select(AuditLog).where(
                AuditLog.action == "account_link_failed",
                AuditLog.target == str(researcher.id),
            )
        )
        is not None
    )


def test_send_link_is_limited_to_three_per_hour(
    client: TestClient,
    admin: UserAccount,
    researcher: UserAccount,
    bearer_headers,
    sent_links: list[tuple[str, str]],
) -> None:
    """Cap /send-link at 3 requests per hour per target account (4th returns 429 link_limit_reached)."""
    headers = bearer_headers(admin)
    # 3 per hour should be plenty unless someone loses their inbox mid-demo.
    responses = [
        client.post(f"{ADMIN}/accounts/{researcher.id}/send-link", headers=headers)
        for _ in range(4)
    ]

    assert [response.status_code for response in responses] == [200, 200, 200, 429]
    assert responses[-1].json()["error"]["code"] == "link_limit_reached"
    assert len(sent_links) == 3


def test_send_link_refuses_a_deactivated_account(
    client: TestClient,
    admin: UserAccount,
    researcher: UserAccount,
    bearer_headers,
    sent_links: list[tuple[str, str]],
) -> None:
    """Do not email setup/reset links to deactivated accounts (409 account_deactivated)."""
    headers = bearer_headers(admin)
    assert client.post(f"{ADMIN}/accounts/{researcher.id}/lock", headers=headers).status_code == 200

    response = client.post(f"{ADMIN}/accounts/{researcher.id}/send-link", headers=headers)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "account_deactivated"
    assert sent_links == []


def test_send_link_to_an_unknown_account_returns_not_found(
    client: TestClient, admin: UserAccount, bearer_headers
) -> None:
    """Return 404 account_not_found when sending a link to a nonexistent user UUID."""
    response = client.post(
        f"{ADMIN}/accounts/{uuid.uuid4()}/send-link", headers=bearer_headers(admin)
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "account_not_found"


def test_study_overview_lists_every_study_with_team_owner_and_counts(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Verify /admin/studies returns owner, team members, participant/entry totals, and None adherence for drafts."""
    study = make_study(title="Alpha")
    other = make_study(title="Beta")
    owner = make_user(email="owner@example.org")
    owner.name = "Inês Marques"
    member = make_user(email="member@example.org")
    member.name = "Duarte Lopes"
    session.add_all(
        [
            StudyMember(study_id=study.id, user_id=owner.id, role=StudyRole.PRINCIPAL_INVESTIGATOR),
            StudyMember(study_id=study.id, user_id=member.id, role=StudyRole.MEMBER),
        ]
    )
    session.commit()
    participant = make_participant(study, alias="P-01")
    make_participant(other, alias="P-02")
    session.add(
        Entry(
            participant_id=participant.id,
            entry_type=EntryType.TEXT,
            content_sha256="a" * 64,
            recorded_at=datetime.now(UTC),
            body="one",
        )
    )
    session.commit()

    response = client.get(f"{ADMIN}/studies", headers=bearer_headers(admin))

    assert response.status_code == 200
    rows = {row["title"]: row for row in response.json()}
    alpha = rows["Alpha"]
    assert alpha["status"] == "draft"
    assert alpha["owner_email"] == "owner@example.org"
    assert {(row["name"], row["email"]) for row in alpha["team"]} == {
        ("Inês Marques", "owner@example.org"),
        ("Duarte Lopes", "member@example.org"),
    }
    assert alpha["schedule_style"] == "balanced"
    assert alpha["participants"] == 1
    assert alpha["active_participants"] == 1
    assert alpha["entries"] == 1
    assert alpha["adherence_percentage"] is None
    assert alpha["adherence_period"] is None
    assert rows["Beta"]["participants"] == 1
    assert rows["Beta"]["entries"] == 0
    assert rows["Beta"]["owner_email"] is None


def test_study_overview_excludes_hidden_participants_and_their_entries(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Ensure erasure-scheduled, pending-approval, and declined participants don't inflate admin study counts."""
    study = make_study(title="Visibility")
    statuses = (
        ParticipantStatus.ACTIVE,
        ParticipantStatus.WITHDRAWN,
        ParticipantStatus.REMOVED,
        ParticipantStatus.ERASURE_SCHEDULED,
        ParticipantStatus.PENDING_APPROVAL,
        ParticipantStatus.DECLINED,
    )
    for index, status in enumerate(statuses):
        participant = make_participant(study, alias=f"P-{index:02d}")
        participant.status = status
        session.add(
            Entry(
                participant_id=participant.id,
                entry_type=EntryType.TEXT,
                content_sha256=f"{index:064x}",
                recorded_at=datetime.now(UTC),
                body=f"entry-{status.value}",
            )
        )
    session.commit()

    response = client.get(f"{ADMIN}/studies", headers=bearer_headers(admin))

    assert response.status_code == 200, response.text
    row = next(item for item in response.json() if item["title"] == "Visibility")
    assert row["participants"] == 3
    assert row["active_participants"] == 1
    assert row["entries"] == 3


def test_study_overview_is_admin_only(
    client: TestClient, researcher: UserAccount, bearer_headers
) -> None:
    """Reject non-admin access to /admin/studies with 403."""
    assert client.get(f"{ADMIN}/studies", headers=bearer_headers(researcher)).status_code == 403


def test_admin_studies_list_shows_adherence_and_active_participants(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Verify running studies compute today's adherence percentage in Lisbon local time (1/3 = 33.3%)."""
    study = make_study(title="Adherence")
    study.status = StudyStatus.RUNNING
    session.commit()
    participant = make_participant(study, alias="P-01")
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
    today = datetime.now(UTC).astimezone(ZoneInfo("Europe/Lisbon")).date()
    for occurrence, status in enumerate(
        (PromptStatus.ANSWERED, PromptStatus.SENT, PromptStatus.EXPIRED), start=1
    ):
        session.add(
            Prompt(
                participant_id=participant.id,
                activity_id=activity.id,
                plan_date=today,
                occurrence=occurrence,
                status=status,
            )
        )
    session.commit()

    response = client.get(f"{ADMIN}/studies", headers=bearer_headers(admin))

    assert response.status_code == 200
    row = next(item for item in response.json() if item["title"] == "Adherence")
    assert row["status"] == "running"
    assert row["schedule_style"] == "balanced"
    assert row["participants"] == 1
    assert row["active_participants"] == 1
    assert row["adherence_percentage"] == 33.3
    assert row["adherence_period"] == "today"


def test_audit_log_filters_by_actor_action_study_and_date(
    client: TestClient, session: Session, admin: UserAccount, make_study, bearer_headers
) -> None:
    """Check query filters on /admin/audit-log: actor_type, action, study_id, and ISO since/until window."""
    study = make_study()
    other_study = make_study(title="Other")
    base = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    _add_event(
        session,
        "participant_added",
        at=base,
        target=str(study.id),
        details={"study_id": str(study.id)},
    )
    _add_event(
        session,
        "study_updated",
        at=base + timedelta(hours=1),
        target=str(other_study.id),
        details={"study_id": str(other_study.id)},
    )
    _add_event(
        session,
        "participant_erased",
        at=base + timedelta(hours=2),
        actor_type=AuditActorType.SYSTEM,
        details={"study_id": str(study.id)},
    )
    headers = bearer_headers(admin)

    by_actor = client.get(f"{ADMIN}/audit-log?actor_type=system", headers=headers)
    by_action = client.get(f"{ADMIN}/audit-log?action=participant_added", headers=headers)
    by_study = client.get(f"{ADMIN}/audit-log?study_id={study.id}", headers=headers)
    by_date = client.get(
        f"{ADMIN}/audit-log?since=2026-10-01T09:30:00Z&until=2026-10-01T10:30:00Z",
        headers=headers,
    )

    assert by_actor.status_code == 200
    assert [row["action"] for row in by_actor.json()["items"]] == ["participant_erased"]
    assert [row["action"] for row in by_action.json()["items"]] == ["participant_added"]
    assert {row["action"] for row in by_study.json()["items"]} == {
        "participant_added",
        "participant_erased",
    }
    assert [row["action"] for row in by_date.json()["items"]] == ["study_updated"]


def test_audit_log_shows_the_alias_and_the_study_of_a_participant_actor(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Verify participant-actor rows resolve actor_name to the participant alias and attach actor_study_title."""
    study = make_study(title="Pequenos-almoços em casa")
    participant = make_participant(study, alias="P-14")
    _add_event(
        session,
        "erasure_requested",
        at=datetime(2026, 10, 1, 9, 0, tzinfo=UTC),
        actor_type=AuditActorType.PARTICIPANT,
        actor_id=participant.id,
    )

    response = client.get(
        f"{ADMIN}/audit-log?action=erasure_requested", headers=bearer_headers(admin)
    )

    assert response.status_code == 200
    row = response.json()["items"][0]
    assert row["actor_name"] == "P-14"
    assert row["actor_study_title"] == "Pequenos-almoços em casa"


def test_audit_log_resolves_the_target_of_each_kind(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Confirm target_kind/target_name resolution for accounts, studies, live/erased participants, and dangling UUIDs."""
    study = make_study(title="Viver o Jardim da Estrela")
    account = make_user(email="carla@example.org")
    account.name = "Carla Nunes"
    participant = make_participant(study, alias="P-07")
    erased_id = uuid.uuid4()
    session.commit()
    base = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    _add_event(session, "login", at=base, target=str(account.id))
    _add_event(session, "study_updated", at=base + timedelta(minutes=1), target=str(study.id))
    _add_event(
        session,
        "participant_identity_read",
        at=base + timedelta(minutes=2),
        target=str(participant.id),
    )
    _add_event(
        session,
        "participant_erased",
        at=base + timedelta(minutes=3),
        target=str(erased_id),
        details={"alias": "P-02"},
    )
    _add_event(session, "logout", at=base + timedelta(minutes=4), target=str(uuid.uuid4()))

    response = client.get(f"{ADMIN}/audit-log", headers=bearer_headers(admin))

    assert response.status_code == 200, response.text
    rows = {row["action"]: row for row in response.json()["items"]}
    assert (rows["login"]["target_kind"], rows["login"]["target_name"]) == (
        "account",
        "Carla Nunes",
    )
    assert (rows["study_updated"]["target_kind"], rows["study_updated"]["target_name"]) == (
        "study",
        "Viver o Jardim da Estrela",
    )
    assert (
        rows["participant_identity_read"]["target_kind"],
        rows["participant_identity_read"]["target_name"],
    ) == ("participant", "P-07")
    assert (
        rows["participant_erased"]["target_kind"],
        rows["participant_erased"]["target_name"],
    ) == ("participant", "P-02")
    # Nothing resolves this id, so the screen keeps the raw value.
    assert rows["logout"]["target_kind"] is None
    assert rows["logout"]["target_name"] is None


def test_audit_log_one_filter_option_covers_two_action_codes(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    bearer_headers,
) -> None:
    """Verify comma-separated action filters match any listed code (used when one UI filter groups two codes)."""
    base = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    _add_event(session, "media_failed", at=base)
    _add_event(session, "media_processing_failed", at=base + timedelta(minutes=1))
    _add_event(session, "login", at=base + timedelta(minutes=2))

    response = client.get(
        f"{ADMIN}/audit-log",
        params={"action": "media_failed,media_processing_failed"},
        headers=bearer_headers(admin),
    )

    assert response.status_code == 200, response.text
    assert {row["action"] for row in response.json()["items"]} == {
        "media_failed",
        "media_processing_failed",
    }


def test_audit_log_paginates_with_a_cursor(
    client: TestClient, session: Session, admin: UserAccount, bearer_headers
) -> None:
    """Verify reverse-chronological keyset cursor pagination plus total and page_count metadata."""
    base = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    # atenção: isto vem ordenado do mais recente para o mais antigo
    events = [
        _add_event(session, "login", at=base + timedelta(minutes=index)) for index in range(5)
    ]
    headers = bearer_headers(admin)

    first = client.get(f"{ADMIN}/audit-log?limit=2", headers=headers).json()
    assert [row["id"] for row in first["items"]] == [events[4].id, events[3].id]
    assert first["next_cursor"] == events[3].id
    assert first["total"] == 5
    assert first["page_count"] == 3

    second = client.get(
        f"{ADMIN}/audit-log?limit=2&cursor={first['next_cursor']}", headers=headers
    ).json()
    assert [row["id"] for row in second["items"]] == [events[2].id, events[1].id]
    assert second["next_cursor"] == events[1].id
    assert second["total"] == 5
    assert second["page_count"] == 3

    last = client.get(
        f"{ADMIN}/audit-log?limit=2&cursor={second['next_cursor']}", headers=headers
    ).json()
    assert [row["id"] for row in last["items"]] == [events[0].id]
    assert last["next_cursor"] is None
    assert last["total"] == 5
    assert last["page_count"] == 3


def test_audit_log_searches_by_person_pseudonym_and_study(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Check free-text search `q` matches user names, emails, participant aliases, and study titles accurately."""
    study = make_study(title="Pequenos-almoços em casa")
    owner = make_user(email="owner@example.org")
    owner.name = "Inês Marques"
    participant = make_participant(study, alias="P-14")
    session.commit()
    base = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    _add_event(
        session,
        "study_updated",
        at=base,
        target=str(study.id),
        details={"study_id": str(study.id)},
    )
    _add_event(session, "login", at=base + timedelta(minutes=1), actor_id=owner.id)
    _add_event(
        session,
        "erasure_requested",
        at=base + timedelta(minutes=2),
        actor_type=AuditActorType.PARTICIPANT,
        actor_id=participant.id,
    )
    _add_event(
        session,
        "login_failed",
        at=base + timedelta(minutes=3),
        details={"email": "unknown@example.org"},
    )
    headers = bearer_headers(admin)

    def search(term: str) -> list[str]:
        response = client.get(f"{ADMIN}/audit-log", params={"q": term}, headers=headers)
        assert response.status_code == 200, response.text
        return [row["action"] for row in response.json()["items"]]

    assert search("Inês") == ["login"]
    assert search("owner@example.org") == ["login"]
    assert search("unknown@example.org") == ["login_failed"]
    assert search("P-14") == ["erasure_requested"]
    # A study title matches the rows that name the study, never the rows of its participants.
    assert search("Pequenos") == ["study_updated"]
    assert search("nothing-matches") == []


def test_audit_search_does_not_link_one_account_across_studies(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Privacy guard: searching a participant alias in Study A must never surface events from their alias in Study B."""
    study = make_study(title="Estudo do sono")
    other_study = make_study(title="Estudo da luz")
    first = make_participant(study, alias="P-14")
    second = make_participant(other_study, alias="Q-77")
    account = ParticipantAccount(recovery_lookup="lookup-shared-account")
    session.add(account)
    session.flush()
    session.add_all(
        [
            AccountParticipation(participant_id=first.id, account_id=account.id, study_id=study.id),
            AccountParticipation(
                participant_id=second.id, account_id=account.id, study_id=other_study.id
            ),
        ]
    )
    session.commit()
    base = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    _add_event(
        session,
        "entry_created",
        at=base,
        actor_type=AuditActorType.PARTICIPANT,
        actor_id=first.id,
    )
    _add_event(
        session,
        "entry_created",
        at=base + timedelta(minutes=1),
        actor_type=AuditActorType.PARTICIPANT,
        actor_id=second.id,
    )
    # An account row carries the account id, not a participant id, as the app records it.
    _add_event(
        session,
        "account_signed_in",
        at=base + timedelta(minutes=2),
        actor_type=AuditActorType.PARTICIPANT,
        actor_id=account.id,
    )
    _add_event(
        session,
        "study_updated",
        at=base + timedelta(minutes=3),
        target=str(other_study.id),
        details={"study_id": str(other_study.id)},
    )
    headers = bearer_headers(admin)

    def search(term: str) -> list[dict[str, object]]:
        response = client.get(f"{ADMIN}/audit-log", params={"q": term}, headers=headers)
        assert response.status_code == 200, response.text
        return response.json()["items"]

    by_alias = search("P-14")
    assert [(row["action"], row["actor_id"]) for row in by_alias] == [
        ("entry_created", str(first.id))
    ]

    by_study = search("Estudo da luz")
    assert [row["action"] for row in by_study] == ["study_updated"]

    assert search("Q-77")[0]["actor_id"] == str(second.id)
    assert [row["action"] for row in search("Q-77")] == ["entry_created"]


def test_audit_search_is_capped_at_100_characters(
    client: TestClient, admin: UserAccount, bearer_headers
) -> None:
    """Reject overly long search strings (>100 chars) with 422 validation_error."""
    response = client.get(
        f"{ADMIN}/audit-log", params={"q": "a" * 101}, headers=bearer_headers(admin)
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_team_request_stores_the_address_and_browser_and_the_actor_name(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    bearer_headers,
    sent_links: list[tuple[str, str]],
) -> None:
    """Verify portal requests record origin_client=portal, rightmost forwarded IP, and parsed browser name."""
    admin.name = "Carla Nunes"
    session.commit()
    # Two IPs in X-Forwarded-For: the proxy appends the real client IP on the right.
    headers = {
        **bearer_headers(admin),
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "X-Forwarded-For": "203.0.113.41, 10.0.0.9",
    }

    created = client.post(f"{ADMIN}/accounts", headers=headers, json={"email": "new@example.org"})
    assert created.status_code == 201, created.text

    event = session.scalar(
        select(AuditLog).where(AuditLog.action == "account_created").order_by(AuditLog.id.desc())
    )
    assert event is not None
    assert event.origin_client == "portal"
    assert event.origin_ip == "10.0.0.9"
    assert event.origin_browser == "Chrome"

    page = client.get(
        f"{ADMIN}/audit-log?action=account_created", headers=bearer_headers(admin)
    ).json()
    row = page["items"][0]
    assert row["actor_name"] == "Carla Nunes"
    assert row["origin_client"] == "portal"
    assert row["origin_ip"] == "10.0.0.9"
    assert row["origin_browser"] == "Chrome"


def test_failed_portal_sign_in_keeps_the_address_and_browser(
    client: TestClient, session: Session
) -> None:
    """Ensure failed portal logins still capture origin IP and browser even when actor_id is None."""
    response = client.post(
        LOGIN,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0"
            ),
            "X-Forwarded-For": "192.0.2.88",
        },
        json={"email": "nobody@example.org", "password": "wrong"},
    )

    assert response.status_code == 401
    event = session.scalar(
        select(AuditLog).where(AuditLog.action == "login_failed").order_by(AuditLog.id.desc())
    )
    assert event is not None
    assert event.actor_id is None
    assert event.actor_type == AuditActorType.USER
    assert event.origin_client == "portal"
    assert event.origin_ip == "192.0.2.88"
    assert event.origin_browser == "Firefox"


def test_participant_request_keeps_no_address_or_browser(
    client: TestClient, session: Session, make_study, make_participant
) -> None:
    """Data-minimisation check: mobile participant audit rows keep origin_client but strip IP and User-Agent."""
    study = make_study()
    make_participant(study, device_token="device-token", alias="P-14")

    response = client.post(
        f"{API}/participation/me/erasure",
        headers={
            "Authorization": "Device device-token",
            "User-Agent": (
                "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 "
                "(KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
            ),
            "X-Forwarded-For": "198.51.100.84",
        },
        json={"confirmation": "APAGAR"},
    )

    assert response.status_code == 200, response.text
    event = session.scalar(
        select(AuditLog).where(AuditLog.action == "erasure_requested").order_by(AuditLog.id.desc())
    )
    assert event is not None
    assert event.origin_client == "app_android"
    assert event.origin_ip is None
    assert event.origin_browser is None


def test_system_row_outside_a_request_uses_the_process_origin(session: Session) -> None:
    """Background jobs outside HTTP requests inherit origin_client from the ContextVar process tag."""
    token = origin.set_process_client(origin.SCHEDULED_TASK)
    try:
        event = record(session, None, "plan_completed")
        session.commit()
    finally:
        origin.reset_process_client(token)

    assert event.origin_client == "scheduled_task"
    assert event.origin_ip is None
    assert event.origin_browser is None


def test_audit_log_is_admin_only_and_read_only(
    client: TestClient, researcher: UserAccount, bearer_headers
) -> None:
    """Confirm /admin/audit-log forbids researchers (403), unauthenticated (401), and DELETE (405)."""
    headers = bearer_headers(researcher)

    assert client.get(f"{ADMIN}/audit-log", headers=headers).status_code == 403
    assert client.get(f"{ADMIN}/audit-log").status_code == 401
    assert client.delete(f"{ADMIN}/audit-log").status_code == 405


def test_audit_log_target_label_resolves_study_and_participant(
    client: TestClient,
    session: Session,
    admin: UserAccount,
    make_study,
    make_participant,
    bearer_headers,
) -> None:
    """Verify target_label resolves human-readable labels for studies, participants, erased aliases, and pool batches."""
    study = make_study(title="Mobilidade urbana")
    participant = make_participant(study, alias="P-21")
    erased_id = uuid.uuid4()
    base = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    _add_event(session, "study_updated", at=base, target=str(study.id))
    _add_event(
        session,
        "participant_identity_read",
        at=base + timedelta(minutes=1),
        target=str(participant.id),
    )
    _add_event(
        session,
        "participant_erased",
        at=base + timedelta(minutes=2),
        target=str(erased_id),
        details={"alias": "P-99", "study_id": str(study.id)},
    )
    _add_event(
        session,
        "pool_invitations_sent",
        at=base + timedelta(minutes=3),
        details={"study_id": str(study.id)},
    )
    _add_event(session, "logout", at=base + timedelta(minutes=4), target=str(uuid.uuid4()))

    response = client.get(f"{ADMIN}/audit-log", headers=bearer_headers(admin))

    assert response.status_code == 200, response.text
    rows = {row["action"]: row for row in response.json()["items"]}
    assert rows["study_updated"]["target_label"] == "Mobilidade urbana"
    assert rows["participant_identity_read"]["target_label"] == "P-21"
    assert rows["participant_erased"]["target_label"] == "P-99"
    assert rows["pool_invitations_sent"]["target_label"] == "Mobilidade urbana"
    assert rows["logout"]["target_label"] is None


def test_audit_log_filters_by_lisbon_day_across_dst_offset(
    client: TestClient, session: Session, admin: UserAccount, bearer_headers
) -> None:
    """Date-only since/until filters must convert Lisbon local midnight to UTC using the date's DST offset."""
    # Summer in Lisbon is UTC+1, so 2026-06-30 23:30 UTC is already 2026-07-01 00:30 in Lisbon.
    # Careful: Lisbon changes offset in March and October, so hardcoding +00:00 breaks half the year.
    _add_event(session, "login", at=datetime(2026, 6, 30, 22, 30, tzinfo=UTC))
    _add_event(session, "study_started", at=datetime(2026, 6, 30, 23, 30, tzinfo=UTC))
    _add_event(session, "study_closed", at=datetime(2026, 7, 1, 22, 30, tzinfo=UTC))
    _add_event(session, "logout", at=datetime(2026, 7, 1, 23, 30, tzinfo=UTC))

    response = client.get(
        f"{ADMIN}/audit-log",
        params={"since": "2026-07-01", "until": "2026-07-01"},
        headers=bearer_headers(admin),
    )

    assert response.status_code == 200, response.text
    assert [row["action"] for row in response.json()["items"]] == [
        "study_closed",
        "study_started",
    ]
