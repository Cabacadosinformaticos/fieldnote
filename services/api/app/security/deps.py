"""FastAPI dependencies for researchers, administrators and participants."""

import hmac
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Depends, Header
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_session
from app.errors import ApiError
from app.models import Participant, Study, StudyMember, TeamDevice, UserAccount
from app.models.enums import StudyRole, UserRole
from app.security import tokens

_bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class StudyAccess:
    """The authenticated user and their role in the study, if they are a researcher."""

    user: UserAccount
    role: StudyRole | None
    is_admin: bool


def _resolve_user(
    credentials: HTTPAuthorizationCredentials | None, session: Session
) -> UserAccount:
    """Decode the Bearer JWT, load the user row and reject locked/deactivated accounts."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise ApiError(401, "not_authenticated", "Authentication is required.")
    try:
        claims = tokens.decode_access_token(credentials.credentials)
    except tokens.ExpiredTokenError as exc:
        raise ApiError(
            401, "token_expired", "The access token has expired.", {"WWW-Authenticate": "Bearer"}
        ) from exc
    except tokens.TokenError as exc:
        raise ApiError(
            401, "invalid_token", "The access token is invalid.", {"WWW-Authenticate": "Bearer"}
        ) from exc

    user = session.get(UserAccount, claims.user_id)
    if user is None:
        raise ApiError(
            401, "invalid_token", "The access token is invalid.", {"WWW-Authenticate": "Bearer"}
        )
    # Check lock state on every request so locking an account cuts off even valid JWTs.
    if user.locked_until is not None and user.locked_until > datetime.now(UTC):
        raise ApiError(403, "account_locked", "This account is locked.")
    return user


def current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer_scheme)],
    session: Annotated[Session, Depends(get_session)],
) -> UserAccount:
    """FastAPI dependency returning the authenticated portal user."""
    return _resolve_user(credentials, session)


def require_admin(
    user: Annotated[UserAccount, Depends(current_user)],
) -> UserAccount:
    """Restrict an endpoint to global administrators."""
    if user.role != UserRole.ADMIN:
        raise ApiError(403, "forbidden", "Administrator access is required.")
    return user


def require_study_role(*roles: StudyRole):
    """Allow administrators and study members whose role is in ``roles``.

    With no roles every member of the study is accepted.
    """
    allowed = frozenset(roles)

    def dependency(
        study_id: uuid.UUID,
        user: Annotated[UserAccount, Depends(current_user)],
        session: Annotated[Session, Depends(get_session)],
    ) -> StudyAccess:
        # Admin bypasses StudyMember on purpose; keep this check before the membership lookup.
        if user.role == UserRole.ADMIN:
            return StudyAccess(user=user, role=None, is_admin=True)
        member = session.get(StudyMember, (study_id, user.id))
        if member is None:
            raise ApiError(403, "forbidden", "You do not have access to this study.")
        if allowed and member.role not in allowed:
            raise ApiError(403, "forbidden", "Your role does not allow this action.")
        return StudyAccess(user=user, role=member.role, is_admin=False)

    return dependency


def current_participant(
    session: Annotated[Session, Depends(get_session)],
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
) -> Participant:
    """Authenticate a mobile participant via ``Authorization: Device <token>``."""
    scheme, _, raw = (authorization or "").partition(" ")
    token = raw.strip()
    if scheme.lower() != "device" or not token:
        raise ApiError(401, "not_authenticated", "A device token is required.")

    digest = tokens.hash_token(token)
    participant = session.scalar(select(Participant).where(Participant.device_token_hash == digest))
    if participant is None or participant.device_token_hash is None:
        raise ApiError(401, "invalid_device_token", "The device token is invalid.")
    # Compare digest in constant time as defence in depth alongside the DB equality lookup.
    if not hmac.compare_digest(participant.device_token_hash, digest):
        raise ApiError(401, "invalid_device_token", "The device token is invalid.")
    return participant


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def current_team_device(
    session: Annotated[Session, Depends(get_session)],
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
) -> TeamDevice:
    """Authenticate a researcher phone via ``Authorization: Team <token>``."""
    scheme, _, raw = (authorization or "").partition(" ")
    token = raw.strip()
    if scheme.lower() != "team" or not token:
        raise ApiError(401, "not_authenticated", "A team device token is required.")

    digest = tokens.hash_token(token)
    device = session.scalar(select(TeamDevice).where(TeamDevice.token_hash == digest))
    if (
        device is None
        or not hmac.compare_digest(device.token_hash, digest)
        or device.revoked_at is not None
    ):
        raise ApiError(401, "invalid_team_token", "The team device token is invalid.")

    now = datetime.now(UTC)
    user = session.get(UserAccount, device.user_id)
    if user is None or (user.locked_until is not None and _aware(user.locked_until) > now):
        raise ApiError(401, "invalid_team_token", "The team device token is invalid.")
    if session.get(StudyMember, (device.study_id, device.user_id)) is None:
        raise ApiError(401, "invalid_team_token", "The team device token is invalid.")
    if session.get(Study, device.study_id) is None:
        raise ApiError(401, "invalid_team_token", "The team device token is invalid.")

    if device.last_seen_at is None or (now - _aware(device.last_seen_at)) >= timedelta(minutes=1):
        device.last_seen_at = now
        session.commit()
    return device
