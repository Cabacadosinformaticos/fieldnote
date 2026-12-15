"""Tests for team diary QR pairing, device tokens, rate limits and revocation."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import AuditLog, Study, StudyMember, TeamDevice, TeamPairing, UserAccount
from app.models.enums import StudyKind, StudyRole, StudyStatus, UserRole
from app.services import team_devices

STUDIES = "/api/v1/studies"
TEAM = "/api/v1/team"


def _add_member(session: Session, study: Study, user: UserAccount, role: StudyRole) -> None:
    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _team_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Team {token}"}


def test_pairing_code_requires_membership_and_pairs_case_insensitively(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Members can mint a 10-min QR pairing code and redeem it ignoring dashes/case; non-member admins get 403."""
    pi = make_user(email="pi@example.org")
    pi.name = "Inês Marques"
    admin = make_user(email="admin@example.org", role=UserRole.ADMIN)
    study = make_study(title="Field Team", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)

    admin_res = client.post(
        f"{STUDIES}/{study.id}/diary/pairings",
        headers=bearer_headers(admin),
        json={},
    )
    assert admin_res.status_code == 403

    created = client.post(
        f"{STUDIES}/{study.id}/diary/pairings",
        headers=bearer_headers(pi),
        json={},
    )
    assert created.status_code == 201, created.text
    pairing_body = created.json()
    code = pairing_body["code"]
    assert len(code.replace("-", "")) == 12
    assert pairing_body["qr_payload"] == f"fieldnote-team:{code.replace('-', '')}"

    raw_input = code.replace("-", "").lower()
    paired = client.post(
        f"{TEAM}/pair",
        json={"code": f"  {raw_input[:6]}-{raw_input[6:]}  ", "label": "Pixel 7"},
    )
    assert paired.status_code == 201, paired.text
    pair_body = paired.json()
    assert pair_body["device_token"]
    assert pair_body["study"] == {
        "id": str(study.id),
        "title": "Field Team",
        "status": "running",
    }
    assert pair_body["user"] == {"id": str(pi.id), "name": "Inês Marques"}

    # Single-use: reusing the same code fails with 400 pairing_invalid.
    reused = client.post(f"{TEAM}/pair", json={"code": code, "label": "Second phone"})
    assert reused.status_code == 400
    assert reused.json()["error"]["code"] == "pairing_invalid"

    # Pairing audit rows record team origin on /api/v1/team.
    paired_audit = session.scalar(select(AuditLog).where(AuditLog.action == "team_device_paired"))
    assert paired_audit is not None
    assert paired_audit.actor_id == pi.id
    assert paired_audit.origin_client == "app_android"


def test_pairing_rejects_expired_wrong_and_rate_limited_codes(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Reject wrong/expired codes with 400 pairing_invalid and enforce per-IP rate limits."""
    pi = make_user(email="pi@example.org")
    study = make_study(title="Team", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)

    wrong = client.post(f"{TEAM}/pair", json={"code": "0000-0000-0000", "label": "Phone"})
    assert wrong.status_code == 400
    assert wrong.json()["error"]["code"] == "pairing_invalid"

    created = client.post(
        f"{STUDIES}/{study.id}/diary/pairings",
        headers=bearer_headers(pi),
        json={},
    )
    code = created.json()["code"]
    future = datetime.now(UTC) + timedelta(minutes=11)

    class _FutureDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return future if tz is None else future.astimezone(tz)

    monkeypatch.setattr(team_devices, "datetime", _FutureDatetime)
    expired = client.post(f"{TEAM}/pair", json={"code": code, "label": "Phone"})
    assert expired.status_code == 400
    assert expired.json()["error"]["code"] == "pairing_invalid"
    monkeypatch.undo()

    monkeypatch.setattr(settings, "invite_attempt_limit", 4)
    # Two failed attempts already occurred above; two more reach 4, and the 5th returns 429.
    assert (
        client.post(f"{TEAM}/pair", json={"code": "0000-0000-0001", "label": "Phone"}).status_code
        == 400
    )
    assert (
        client.post(f"{TEAM}/pair", json={"code": "0000-0000-0002", "label": "Phone"}).status_code
        == 400
    )
    limited = client.post(f"{TEAM}/pair", json={"code": "0000-0000-0003", "label": "Phone"})
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "too_many_attempts"
    assert session.scalar(select(TeamPairing)) is not None


def test_unpair_portal_revoke_removed_member_and_locked_account_invalidate_token(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Revoked, unpaired, removed-member or locked-user tokens all fail with 401 invalid_team_token."""
    pi = make_user(email="pi@example.org")
    member = make_user(email="member@example.org")
    study = make_study(title="Team", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)

    def _pair_for(user: UserAccount, label: str) -> tuple[str, str]:
        p = client.post(
            f"{STUDIES}/{study.id}/diary/pairings",
            headers=bearer_headers(user),
            json={},
        )
        res = client.post(f"{TEAM}/pair", json={"code": p.json()["code"], "label": label})
        assert res.status_code == 201
        body = res.json()
        return body["device_token"], body["device_id"]

    member_token1, member_dev1 = _pair_for(member, "Member Phone 1")
    member_token2, member_dev2 = _pair_for(member, "Member Phone 2")
    pi_token, pi_dev = _pair_for(pi, "PI Phone")

    # Non-owner regular member cannot revoke the PI's device.
    forbidden = client.delete(
        f"{STUDIES}/{study.id}/diary/devices/{pi_dev}",
        headers=bearer_headers(member),
    )
    assert forbidden.status_code == 403

    # Self-unpair revokes only that token.
    assert client.post(f"{TEAM}/me/unpair", headers=_team_headers(member_token1)).status_code == 204
    res = client.get(f"{TEAM}/me", headers=_team_headers(member_token1))
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "invalid_team_token"

    # Portal listing shows both active and revoked devices.
    devices = client.get(
        f"{STUDIES}/{study.id}/diary/devices",
        headers=bearer_headers(pi),
    )
    assert devices.status_code == 200
    by_id = {row["id"]: row for row in devices.json()}
    assert by_id[member_dev1]["revoked_at"] is not None
    assert by_id[member_dev2]["revoked_at"] is None

    # PI revokes member_dev2 from the portal.
    revoked = client.delete(
        f"{STUDIES}/{study.id}/diary/devices/{member_dev2}",
        headers=bearer_headers(pi),
    )
    assert revoked.status_code == 204
    res2 = client.get(f"{TEAM}/me", headers=_team_headers(member_token2))
    assert res2.status_code == 401
    assert res2.json()["error"]["code"] == "invalid_team_token"

    # Removing a member immediately invalidates their active device token.
    member_token3, _ = _pair_for(member, "Member Phone 3")
    assert client.get(f"{TEAM}/me", headers=_team_headers(member_token3)).status_code == 200
    assert (
        client.delete(
            f"{STUDIES}/{study.id}/members/{member.id}",
            headers=bearer_headers(pi),
        ).status_code
        == 204
    )
    removed_res = client.get(f"{TEAM}/me", headers=_team_headers(member_token3))
    assert removed_res.status_code == 401
    assert removed_res.json()["error"]["code"] == "invalid_team_token"

    # Locking a user also invalidates their active device token.
    assert client.get(f"{TEAM}/me", headers=_team_headers(pi_token)).status_code == 200
    pi.locked_until = datetime.now(UTC) + timedelta(hours=1)
    session.commit()
    locked_res = client.get(f"{TEAM}/me", headers=_team_headers(pi_token))
    assert locked_res.status_code == 401
    assert locked_res.json()["error"]["code"] == "invalid_team_token"

    # last_seen_at throttles updates to at most once a minute.
    pi.locked_until = None
    session.commit()
    device = session.get(TeamDevice, uuid.UUID(pi_dev))
    assert device is not None
    first_seen = device.last_seen_at
    assert first_seen is not None
    assert client.get(f"{TEAM}/me", headers=_team_headers(pi_token)).status_code == 200
    session.refresh(device)
    assert device.last_seen_at == first_seen

    device.last_seen_at = datetime.now(UTC) - timedelta(minutes=2)
    session.commit()
    assert client.get(f"{TEAM}/me", headers=_team_headers(pi_token)).status_code == 200
    session.refresh(device)
    assert device.last_seen_at > first_seen
