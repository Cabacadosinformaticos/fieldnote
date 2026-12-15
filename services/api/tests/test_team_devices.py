"""Tests for team diary QR pairing, device tokens, rate limits and revocation."""

import re
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import (
    AuditLog,
    DiaryTab,
    InviteAttempt,
    Study,
    StudyMember,
    TeamDevice,
    TeamPairing,
    UserAccount,
)
from app.models.enums import StudyKind, StudyRole, StudyStatus, UserRole
from app.security import codes
from app.services import team_devices

STUDIES = "/api/v1/studies"
TEAM = "/api/v1/team"
CROCKFORD_PAIRING_RE = re.compile(
    rf"^[{codes.ALPHABET}]{{4}}-[{codes.ALPHABET}]{{4}}-[{codes.ALPHABET}]{{4}}$"
)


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
    assert CROCKFORD_PAIRING_RE.match(code), code
    assert pairing_body["qr_payload"] == f"fieldnote-team:{code.replace('-', '')}"
    expires_at = datetime.fromisoformat(pairing_body["expires_at"])
    assert timedelta(minutes=9) < expires_at - datetime.now(UTC) <= timedelta(minutes=10, seconds=5)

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


def test_pairing_guards_non_member_researcher_closed_and_participants_study(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Non-member researchers get 403, participants studies 409 study_kind_mismatch, and closed studies 409 study_closed."""
    pi = make_user(email="pi-guard@example.org")
    outsider = make_user(email="outsider-guard@example.org")
    team_study = make_study(title="Team Guard", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    part_study = make_study(title="Part Guard")
    _add_member(session, team_study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, part_study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)

    assert (
        client.post(
            f"{STUDIES}/{team_study.id}/diary/pairings",
            headers=bearer_headers(outsider),
            json={},
        ).status_code
        == 403
    )

    mismatch = client.post(
        f"{STUDIES}/{part_study.id}/diary/pairings",
        headers=bearer_headers(pi),
        json={},
    )
    assert mismatch.status_code == 409
    assert mismatch.json()["error"]["code"] == "study_kind_mismatch"

    minted = client.post(
        f"{STUDIES}/{team_study.id}/diary/pairings",
        headers=bearer_headers(pi),
        json={},
    )
    assert minted.status_code == 201
    code = minted.json()["code"]

    team_study.status = StudyStatus.CLOSED
    session.commit()

    closed_mint = client.post(
        f"{STUDIES}/{team_study.id}/diary/pairings",
        headers=bearer_headers(pi),
        json={},
    )
    assert closed_mint.status_code == 409
    assert closed_mint.json()["error"]["code"] == "study_closed"

    closed_pair = client.post(f"{TEAM}/pair", json={"code": code, "label": "Late phone"})
    assert closed_pair.status_code == 409
    assert closed_pair.json()["error"]["code"] == "study_closed"


def test_pairing_rate_limit_persists_per_ip_in_db_and_resets(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Failed /team/pair attempts use DB InviteAttempt per IP, allow other IPs, and reset when cleared."""
    pi = make_user(email="pi-rl@example.org")
    study = make_study(title="RL Team", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    code = client.post(
        f"{STUDIES}/{study.id}/diary/pairings",
        headers=bearer_headers(pi),
        json={},
    ).json()["code"]

    monkeypatch.setattr(settings, "invite_attempt_limit", 2)
    ip_a = {"X-Forwarded-For": "198.51.100.10"}
    ip_b = {"X-Forwarded-For": "198.51.100.20"}

    for wrong in ("0000-0000-0001", "ABCD-EFGH"):  # 8-char study code also rejected as pairing_invalid
        res = client.post(f"{TEAM}/pair", json={"code": wrong, "label": "Phone"}, headers=ip_a)
        assert res.status_code == 400
        assert res.json()["error"]["code"] == "pairing_invalid"

    assert session.scalar(select(func.count()).select_from(InviteAttempt)) == 2

    blocked = client.post(f"{TEAM}/pair", json={"code": code, "label": "Phone"}, headers=ip_a)
    assert blocked.status_code == 429
    assert blocked.json()["error"]["code"] == "too_many_attempts"

    # A different IP is unaffected and can pair with the valid code.
    other_ip_res = client.post(f"{TEAM}/pair", json={"code": code, "label": "Phone B"}, headers=ip_b)
    assert other_ip_res.status_code == 201

    # Clearing stored InviteAttempt rows (or window expiry) resets the limit for ip_a.
    session.execute(delete(InviteAttempt))
    session.commit()
    second_code = client.post(
        f"{STUDIES}/{study.id}/diary/pairings",
        headers=bearer_headers(pi),
        json={},
    ).json()["code"]
    after_reset = client.post(
        f"{TEAM}/pair", json={"code": second_code, "label": "Phone A"}, headers=ip_a
    )
    assert after_reset.status_code == 201


def test_device_owner_can_revoke_own_device_and_invalid_team_auth_fails_401(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Device owner can revoke their own phone from the portal; missing/unknown Team auth returns 401."""
    pi = make_user(email="pi-own@example.org")
    member = make_user(email="member-own@example.org")
    study = make_study(title="Owner Revoke", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)

    pairing = client.post(
        f"{STUDIES}/{study.id}/diary/pairings",
        headers=bearer_headers(member),
        json={},
    )
    paired = client.post(f"{TEAM}/pair", json={"code": pairing.json()["code"], "label": "My Phone"})
    assert paired.status_code == 201
    token = paired.json()["device_token"]
    device_id = paired.json()["device_id"]

    assert client.get(f"{TEAM}/me").status_code == 401
    assert client.get(f"{TEAM}/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401
    unknown = client.get(f"{TEAM}/me", headers=_team_headers("not-a-valid-team-token"))
    assert unknown.status_code == 401
    assert unknown.json()["error"]["code"] == "invalid_team_token"

    revoked = client.delete(
        f"{STUDIES}/{study.id}/diary/devices/{device_id}",
        headers=bearer_headers(member),
    )
    assert revoked.status_code == 204
    after = client.get(f"{TEAM}/me", headers=_team_headers(token))
    assert after.status_code == 401
    assert after.json()["error"]["code"] == "invalid_team_token"


def test_default_tab_notas_created_once_across_pairing_team_me_and_portal_get(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Pairing, repeated /team/me calls, and portal GET /diary never duplicate the member's 'Notas' tab."""
    member = make_user(email="member-tab@example.org")
    study = make_study(title="Default Tab", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, member, StudyRole.MEMBER)

    pairing = client.post(
        f"{STUDIES}/{study.id}/diary/pairings",
        headers=bearer_headers(member),
        json={},
    )
    paired = client.post(f"{TEAM}/pair", json={"code": pairing.json()["code"], "label": "Phone"})
    assert paired.status_code == 201
    token = paired.json()["device_token"]

    tabs_after_pair = list(
        session.scalars(
            select(DiaryTab).where(DiaryTab.study_id == study.id, DiaryTab.owner_user_id == member.id)
        ).all()
    )
    assert [tab.name for tab in tabs_after_pair] == ["Notas"]

    assert client.get(f"{TEAM}/me", headers=_team_headers(token)).status_code == 200
    assert client.get(f"{TEAM}/me", headers=_team_headers(token)).status_code == 200
    portal = client.get(f"{STUDIES}/{study.id}/diary", headers=bearer_headers(member))
    assert portal.status_code == 200
    assert [tab["name"] for tab in portal.json()["tabs"]] == ["Notas"]

    tabs_count = session.scalar(
        select(func.count())
        .select_from(DiaryTab)
        .where(DiaryTab.study_id == study.id, DiaryTab.owner_user_id == member.id)
    )
    assert tabs_count == 1
