"""Per-IP database rate limit on invite code lookups and acceptances (BK-006, BK-007)."""

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import settings
from app.db import SessionLocal
from app.main import app
from app.models import InviteAttempt, InviteCode, Study
from app.models.enums import InviteCodeKind, StudyStatus
from app.security import codes
from app.services import participation as participation_service

LOOKUP = "/api/v1/participation/invitations/lookup"
ACCEPT = "/api/v1/participation/invitations/accept"


def _study_code(
    session: Session,
    study: Study,
    *,
    active: bool = True,
    expired: bool = False,
) -> str:
    """Create a study invite code in active, expired, or switched-off state."""
    raw = codes.generate_study_code()
    session.add(
        InviteCode(
            study_id=study.id,
            kind=InviteCodeKind.STUDY,
            code_value=raw,
            name="Poster",
            uses=0,
            expires_at=datetime.now(UTC) + (-timedelta(days=1) if expired else timedelta(days=7)),
            active=active,
            requires_approval=False,
            requires_account=False,
        )
    )
    session.commit()
    return raw


def test_twenty_failures_trigger_429_and_another_ip_is_unaffected(
    client: TestClient, session: Session, make_study
) -> None:
    """After invite_attempt_limit bad guesses, even valid codes return 429 for that hashed IP only."""
    study = make_study()
    valid_code = _study_code(session, study)
    expired_code = _study_code(session, study, expired=True)
    off_code = _study_code(session, study, active=False)

    ip_a = {"X-Forwarded-For": "198.51.100.10"}
    ip_b = {"X-Forwarded-For": "198.51.100.20"}

    # Mix invalid, expired and switched-off codes across both lookup and accept.
    for index in range(settings.invite_attempt_limit):
        if index % 3 == 0:
            response = client.post(LOOKUP, json={"code": "BAD-CODE"}, headers=ip_a)
        elif index % 3 == 1:
            response = client.post(LOOKUP, json={"code": expired_code}, headers=ip_a)
        else:
            response = client.post(
                ACCEPT,
                json={"code": off_code, "consent_version": "1.0", "locale": "pt"},
                headers=ip_a,
            )
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "invalid_code"

    # Once at the limit, even a valid code is refused with 429 on both routes.
    blocked_lookup = client.post(LOOKUP, json={"code": valid_code}, headers=ip_a)
    assert blocked_lookup.status_code == 429
    assert blocked_lookup.json()["error"]["code"] == "too_many_attempts"

    blocked_accept = client.post(
        ACCEPT,
        json={"code": valid_code, "consent_version": "1.0", "locale": "pt"},
        headers=ip_a,
    )
    assert blocked_accept.status_code == 429
    assert blocked_accept.json()["error"]["code"] == "too_many_attempts"

    # Raw IP addresses are never stored in the database.
    rows = list(session.scalars(select(InviteAttempt)))
    assert len(rows) == settings.invite_attempt_limit
    expected_hash = participation_service.invite_attempt_ip_hash("198.51.100.10")
    assert all(row.ip_hash == expected_hash for row in rows)
    assert all("198.51.100.10" not in row.ip_hash for row in rows)

    # A different client IP behind the same proxy is not blocked.
    other = client.post(LOOKUP, json={"code": valid_code}, headers=ip_b)
    assert other.status_code == 200


def test_window_expiry_and_pruning_allow_new_attempts(
    client: TestClient, session: Session, make_study
) -> None:
    """Old InviteAttempt rows outside the sliding window don't block and get pruned on the next miss."""
    study = make_study()
    valid_code = _study_code(session, study)
    client_ip = "198.51.100.30"
    ip_hash = participation_service.invite_attempt_ip_hash(client_ip)
    now = datetime.now(UTC)

    # Seed rows outside the sliding window and older than one hour so prune deletes them.
    old_time = now - timedelta(hours=2)
    session.add_all(
        [
            InviteAttempt(ip_hash=ip_hash, created_at=old_time)
            for _ in range(settings.invite_attempt_limit)
        ]
    )
    session.commit()

    # Window expired: valid lookup works.
    allowed = client.post(
        LOOKUP, json={"code": valid_code}, headers={"X-Forwarded-For": client_ip}
    )
    assert allowed.status_code == 200

    # One new failure prunes the >1h rows and leaves only the fresh failure row.
    failed = client.post(
        LOOKUP, json={"code": "NO-SUCH-CODE"}, headers={"X-Forwarded-For": client_ip}
    )
    assert failed.status_code == 404
    remaining = list(
        session.scalars(select(InviteAttempt).where(InviteAttempt.ip_hash == ip_hash))
    )
    assert len(remaining) == 1
    assert remaining[0].created_at > now - timedelta(minutes=1)


def test_successful_accept_works_below_limit_and_does_not_reset_count(
    client: TestClient, session: Session, make_study
) -> None:
    """A valid accept below the threshold succeeds, but keeps earlier misses so attackers can't reset the bucket."""
    study = make_study()
    valid_code = _study_code(session, study)
    headers = {"X-Forwarded-For": "198.51.100.40"}

    for _ in range(settings.invite_attempt_limit - 1):
        assert client.post(LOOKUP, json={"code": "WRONG-CODE"}, headers=headers).status_code == 404

    accepted = client.post(
        ACCEPT,
        json={
            "code": valid_code,
            "android_id": "android-ok",
            "consent_version": "1.0",
            "locale": "pt",
        },
        headers=headers,
    )
    assert accepted.status_code == 200
    assert accepted.json()["outcome"] == "joined"

    # One more failure reaches the limit because the successful accept did not reset the counter.
    assert client.post(LOOKUP, json={"code": "WRONG-CODE"}, headers=headers).status_code == 404
    blocked = client.post(LOOKUP, json={"code": valid_code}, headers=headers)
    assert blocked.status_code == 429
    assert blocked.json()["error"]["code"] == "too_many_attempts"


def test_non_invalid_code_errors_do_not_count_as_guesses(
    client: TestClient, session: Session, make_study
) -> None:
    """Business errors like study_closed (409) must not consume invite guess quota."""
    study = make_study()
    code = _study_code(session, study)
    study.status = StudyStatus.CLOSED
    session.commit()

    headers = {"X-Forwarded-For": "198.51.100.50"}
    response = client.post(
        ACCEPT,
        json={"code": code, "consent_version": "1.0", "locale": "pt"},
        headers=headers,
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "study_closed"
    ip_hash = participation_service.invite_attempt_ip_hash("198.51.100.50")
    assert session.scalar(select(InviteAttempt).where(InviteAttempt.ip_hash == ip_hash)) is None


def test_forwarded_header_uses_rightmost_address_for_invite_limit(
    client: TestClient, session: Session, make_study
) -> None:
    """Spoofing left entries in X-Forwarded-For cannot evade the rate limit; Traefik's rightmost IP wins."""
    study = make_study()
    valid_code = _study_code(session, study)

    # Different spoofed prefixes before the same Traefik-appended IP share one counter.
    for index in range(settings.invite_attempt_limit):
        headers = {"X-Forwarded-For": f"203.0.113.{index + 1}, 198.51.100.60"}
        assert client.post(LOOKUP, json={"code": "NOPE"}, headers=headers).status_code == 404

    blocked = client.post(
        LOOKUP,
        json={"code": valid_code},
        headers={"X-Forwarded-For": "203.0.113.200, 198.51.100.60"},
    )
    assert blocked.status_code == 429


def test_failed_attempt_row_persists_outside_the_failed_request_session() -> None:
    """Prove the failure row is committed even when the route uses the real get_session."""
    client_ip = "198.51.100.77"
    ip_hash = participation_service.invite_attempt_ip_hash(client_ip)
    # Real get_session runs outside the test fixture transaction, so clean up manually in finally.
    try:
        with TestClient(app, base_url="https://testserver") as real_client:
            response = real_client.post(
                LOOKUP,
                json={"code": "PERSIST-CHECK"},
                headers={"X-Forwarded-For": client_ip},
            )
            assert response.status_code == 404

        with SessionLocal() as verify_session:
            stored = list(
                verify_session.scalars(
                    select(InviteAttempt).where(InviteAttempt.ip_hash == ip_hash)
                )
            )
            assert len(stored) == 1
    finally:
        with SessionLocal() as cleanup_session:
            cleanup_session.execute(
                delete(InviteAttempt).where(InviteAttempt.ip_hash == ip_hash)
            )
            cleanup_session.commit()
