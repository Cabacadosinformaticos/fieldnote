"""Pairing codes and paired phone credentials for team field diary studies."""

import hmac
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Study, StudyMember, TeamDevice, TeamPairing, UserAccount
from app.models.enums import StudyKind, StudyRole
from app.schemas.diary import (
    PairingOut,
    TeamDeviceOut,
    TeamMeOut,
    TeamPairOut,
    TeamStudySummaryOut,
    TeamUserSummaryOut,
)
from app.security import codes, tokens
from app.security.audit import record
from app.security.deps import StudyAccess
from app.services import diary as diary_service
from app.services import participation as participation_service
from app.services.studies import ensure_kind, ensure_writable, get_study

PAIRING_TTL = timedelta(minutes=10)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def create_pairing(
    session: Session,
    study_id: uuid.UUID,
    actor: UserAccount,
) -> PairingOut:
    """Issue a single-use 10-minute pairing code for a study member."""
    study = get_study(session, study_id)
    ensure_kind(study, StudyKind.TEAM)
    ensure_writable(study)

    # Admins without StudyMember membership cannot pair a phone (a phone belongs to a member).
    member = session.get(StudyMember, (study_id, actor.id))
    if member is None:
        raise ApiError(403, "forbidden", "Only study members can pair a phone.")

    now = datetime.now(UTC)
    code = codes.generate_personal_code()
    expires_at = now + PAIRING_TTL
    pairing = TeamPairing(
        study_id=study_id,
        user_id=actor.id,
        code_hash=codes.hash_code(code),
        expires_at=expires_at,
        created_at=now,
    )
    session.add(pairing)
    session.flush()
    record(
        session,
        actor,
        "team_pairing_created",
        target=str(pairing.id),
        details={"study_id": str(study_id)},
    )
    session.commit()
    return PairingOut(
        code=code,
        qr_payload=f"fieldnote-team:{code.replace('-', '')}",
        expires_at=expires_at,
    )


def list_devices(session: Session, study_id: uuid.UUID) -> list[TeamDeviceOut]:
    """List all paired phones (active and revoked) for a team study."""
    study = get_study(session, study_id)
    ensure_kind(study, StudyKind.TEAM)

    rows = session.execute(
        select(TeamDevice, UserAccount)
        .join(UserAccount, UserAccount.id == TeamDevice.user_id)
        .where(TeamDevice.study_id == study_id)
        .order_by(TeamDevice.created_at.desc(), TeamDevice.id.desc())
    ).all()
    return [
        TeamDeviceOut(
            id=device.id,
            user_id=device.user_id,
            user_name=diary_service.display_name(user),
            label=device.label,
            created_at=device.created_at,
            last_seen_at=device.last_seen_at,
            revoked_at=device.revoked_at,
        )
        for device, user in rows
    ]


def revoke_device_portal(
    session: Session,
    study_id: uuid.UUID,
    device_id: uuid.UUID,
    access: StudyAccess,
) -> None:
    """Revoke a paired phone from the portal (device owner, PI, or admin)."""
    study = get_study(session, study_id)
    ensure_kind(study, StudyKind.TEAM)

    device = session.get(TeamDevice, device_id)
    if device is None or device.study_id != study_id:
        raise ApiError(404, "team_device_not_found", "The paired device does not exist.")

    is_owner = device.user_id == access.user.id
    is_pi = access.is_admin or access.role == StudyRole.PRINCIPAL_INVESTIGATOR
    if not (is_owner or is_pi):
        raise ApiError(403, "forbidden", "You cannot revoke another researcher's device.")

    if device.revoked_at is None:
        device.revoked_at = datetime.now(UTC)
        record(
            session,
            access.user,
            "team_device_revoked",
            target=str(device.id),
            details={"study_id": str(study_id), "owner_user_id": str(device.user_id)},
        )
        session.commit()


def _pairing_invalid(session: Session, client_ip: str | None, now: datetime) -> ApiError:
    participation_service._record_failed_invite_attempt(session, client_ip, now)
    return ApiError(400, "pairing_invalid", "The pairing code is invalid or has expired.")


def pair_device(
    session: Session,
    *,
    raw_code: str,
    label: str,
    client_ip: str | None,
) -> TeamPairOut:
    """Redeem a single-use pairing code and issue an opaque ``Team`` device token."""
    now = datetime.now(UTC)
    participation_service._check_invite_rate_limit(session, client_ip, now)

    canonical = codes.normalize_code(raw_code)
    if canonical is None or not codes.is_personal_code(canonical):
        raise _pairing_invalid(session, client_ip, now)

    digest = codes.hash_code(canonical)
    pairing = session.scalar(
        select(TeamPairing).where(TeamPairing.code_hash == digest).with_for_update()
    )
    if (
        pairing is None
        or not hmac.compare_digest(pairing.code_hash, digest)
        or pairing.used_at is not None
        or _aware(pairing.expires_at) <= now
    ):
        raise _pairing_invalid(session, client_ip, now)

    study = session.get(Study, pairing.study_id)
    if study is None or study.kind != StudyKind.TEAM:
        raise _pairing_invalid(session, client_ip, now)
    ensure_writable(study)

    user = session.get(UserAccount, pairing.user_id)
    if user is None or (user.locked_until is not None and _aware(user.locked_until) > now):
        raise _pairing_invalid(session, client_ip, now)
    if session.get(StudyMember, (study.id, user.id)) is None:
        raise _pairing_invalid(session, client_ip, now)

    pairing.used_at = now
    raw_token = codes.generate_device_token()
    device = TeamDevice(
        study_id=study.id,
        user_id=user.id,
        label=label,
        token_hash=tokens.hash_token(raw_token),
        created_at=now,
    )
    session.add(device)
    session.flush()
    diary_service.ensure_default_tab(session, study.id, user.id)
    record(
        session,
        user,
        "team_device_paired",
        target=str(device.id),
        details={"study_id": str(study.id), "label": label},
    )
    session.commit()
    return TeamPairOut(
        device_token=raw_token,
        device_id=device.id,
        study=TeamStudySummaryOut(id=study.id, title=study.title, status=study.status),
        user=TeamUserSummaryOut(id=user.id, name=diary_service.display_name(user)),
    )


def get_team_me(session: Session, device: TeamDevice) -> TeamMeOut:
    """Return the paired phone's study/user summary and ensure its default tab exists."""
    study = get_study(session, device.study_id)
    ensure_kind(study, StudyKind.TEAM)
    user = session.get(UserAccount, device.user_id)
    if user is None:
        raise ApiError(401, "invalid_team_token", "The team device token is invalid.")

    diary_service.ensure_default_tab(session, study.id, user.id)
    session.commit()
    members = diary_service.study_members_list(session, study.id)
    return TeamMeOut(
        device_id=device.id,
        study=TeamStudySummaryOut(id=study.id, title=study.title, status=study.status),
        user=TeamUserSummaryOut(id=user.id, name=diary_service.display_name(user)),
        members=members,
    )


def unpair_device(session: Session, device: TeamDevice) -> None:
    """Revoke the authenticated phone's own device token."""
    study = get_study(session, device.study_id)
    ensure_kind(study, StudyKind.TEAM)
    user = session.get(UserAccount, device.user_id)
    if device.revoked_at is None:
        device.revoked_at = datetime.now(UTC)
        record(
            session,
            user,
            "team_device_revoked",
            target=str(device.id),
            details={"study_id": str(study.id), "self_unpair": True},
        )
        session.commit()
