"""Administrator screens: researcher accounts, every study, the audit log and erasures."""

import uuid
from datetime import date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import BeforeValidator, Strict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_session
from app.errors import ApiError
from app.models import UserAccount
from app.models.enums import AuditActorType
from app.schemas.admin import (
    AccountCreate,
    AccountCreatedOut,
    AccountLinkOut,
    AccountOut,
    AccountUpdate,
    AdminPoolConcelhoOut,
    AdminPoolFieldsOut,
    AdminPoolInvitationResultsOut,
    AdminPoolOverviewOut,
    AdminStudyOut,
    AuditEventOut,
    AuditLogPage,
    CompletedErasureOut,
    ErasureConfirmRequest,
    ErasureListOut,
    ErasureResultOut,
    ScheduledErasureOut,
    StudyResearcherOut,
)
from app.security import totp
from app.security.audit import record
from app.security.deps import require_admin
from app.services import admin as service
from app.services import erasure as erasure_service
from app.services import pool as pool_service

router = APIRouter(prefix="/admin", tags=["admin"])

SessionDep = Annotated[Session, Depends(get_session)]
AdminUser = Annotated[UserAccount, Depends(require_admin)]


def _account_out(summary: service.AccountSummary) -> AccountOut:
    """Project an internal AccountSummary into the admin account response schema."""
    user = summary.user
    return AccountOut(
        id=user.id,
        email=user.email,
        name=user.name,
        role=user.role,
        state=service.account_state(user),
        locked=service.is_locked(user),
        locked_until=user.locked_until,
        studies=summary.studies,
        last_session_at=summary.last_session_at,
        totp_enrolled=user.totp_confirmed_at is not None,
        created_at=user.created_at,
    )


@router.get("/accounts", response_model=list[AccountOut])
def list_accounts(session: SessionDep, _admin: AdminUser) -> list[AccountOut]:
    """FR-41: every researcher and administrator account."""
    return [_account_out(summary) for summary in service.list_accounts(session)]


@router.post("/accounts", response_model=AccountCreatedOut, status_code=201)
def create_account(
    payload: AccountCreate, session: SessionDep, admin: AdminUser
) -> AccountCreatedOut:
    """FR-41: create an account and mail it a link to choose its own password."""
    user, mail_sent = service.create_account(
        session, admin, payload.email, payload.role, payload.name
    )
    summary = service.account_summary(session, user)
    return AccountCreatedOut(**_account_out(summary).model_dump(), mail_sent=mail_sent)


@router.patch("/accounts/{user_id}", response_model=AccountOut)
def update_account(
    user_id: uuid.UUID,
    payload: AccountUpdate,
    session: SessionDep,
    admin: AdminUser,
) -> AccountOut:
    """FR-41: change an account's role, its name, or both."""
    user = service.update_account(
        session,
        admin,
        user_id,
        role=payload.role,
        name=payload.name,
        name_set="name" in payload.model_fields_set,
    )
    return _account_out(service.account_summary(session, user))


@router.post("/accounts/{user_id}/lock", response_model=AccountOut)
def lock_account(user_id: uuid.UUID, session: SessionDep, admin: AdminUser) -> AccountOut:
    """FR-41 and UC14: deactivate an account and revoke its refresh tokens."""
    user = service.lock_account(session, admin, user_id)
    return _account_out(service.account_summary(session, user))


@router.post("/accounts/{user_id}/unlock", response_model=AccountOut)
def unlock_account(user_id: uuid.UUID, session: SessionDep, admin: AdminUser) -> AccountOut:
    """FR-41: reactivate an account."""
    user = service.unlock_account(session, admin, user_id)
    return _account_out(service.account_summary(session, user))


@router.post("/accounts/{user_id}/send-link", response_model=AccountLinkOut)
def send_account_link(user_id: uuid.UUID, session: SessionDep, admin: AdminUser) -> AccountLinkOut:
    """FR-41: send a fresh single-use link for the person to choose a password."""
    return AccountLinkOut(mail_sent=service.send_account_link(session, admin, user_id))


@router.post("/accounts/{user_id}/reset-totp", response_model=AccountOut)
def reset_account_totp(user_id: uuid.UUID, session: SessionDep, admin: AdminUser) -> AccountOut:
    """Clear TOTP enrolment and revoke refresh tokens for another administrator."""
    user = service.reset_totp(session, admin, user_id)
    return _account_out(service.account_summary(session, user))


@router.get("/studies", response_model=list[AdminStudyOut])
def list_all_studies(session: SessionDep, _admin: AdminUser) -> list[AdminStudyOut]:
    """FR-42 and UC15: every study with its team, owner and counts."""
    return [
        AdminStudyOut(
            id=overview.study.id,
            title=overview.study.title,
            status=overview.study.status,
            schedule_style=overview.study.schedule_style,
            starts_on=overview.study.starts_on,
            ends_on=overview.study.ends_on,
            owner_email=overview.owner_email,
            team=[
                StudyResearcherOut(
                    user_id=member.user_id,
                    email=account.email,
                    name=account.name,
                    role=member.role,
                )
                for member, account in overview.team
            ],
            participants=overview.participants,
            active_participants=overview.active_participants,
            entries=overview.entries,
            adherence_percentage=overview.adherence_percentage,
            adherence_period=overview.adherence_period,
        )
        for overview in service.study_overview(session)
    ]


def _parse_audit_bound(value: object) -> object:
    """Parse ``since``/``until`` query strings as date or datetime without collapsing dates."""
    if not isinstance(value, str):
        return value
    raw = value.strip()
    # Keep calendar dates as date objects: Pydantic's datetime | date union otherwise parses
    # YYYY-MM-DD as naive midnight UTC and loses Europe/Lisbon day bounds.
    if len(raw) == 10 and raw[4] == "-" and raw[7] == "-":
        return date.fromisoformat(raw)
    return datetime.fromisoformat(raw)


AuditBound = Annotated[
    Annotated[datetime, Strict()] | Annotated[date, Strict()],
    BeforeValidator(_parse_audit_bound),
]


@router.get("/audit-log", response_model=AuditLogPage)
def list_audit_log(
    session: SessionDep,
    _admin: AdminUser,
    actor_type: AuditActorType | None = None,
    action: str | None = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    study_id: uuid.UUID | None = None,
    since: AuditBound | None = None,
    until: AuditBound | None = None,
    cursor: Annotated[int | None, Query(ge=1)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> AuditLogPage:
    """FR-43 and UC16: read-only audit log with filters and cursor pagination."""
    page = service.list_audit(
        session,
        actor_type=actor_type,
        action=action,
        q=q,
        study_id=study_id,
        since=since,
        until=until,
        cursor=cursor,
        limit=limit,
    )
    names = service.actor_names(session, page.events)
    titles = service.actor_study_titles(session, page.events)
    targets = service.target_labels(session, page.events)
    detail_studies = service.detail_study_titles(session, page.events)

    def _target_label(event) -> str | None:
        # Prefer the direct target label, then the participant's study, then details["study_id"].
        resolved = targets.get(event.target, (None, None))[1] if event.target else None
        if resolved is not None:
            return resolved
        if event.actor_id is not None and event.actor_type == AuditActorType.PARTICIPANT:
            actor_study = titles.get(event.actor_id)
            if actor_study is not None:
                return actor_study
        if isinstance(event.details, dict):
            raw_study = event.details.get("study_id")
            if isinstance(raw_study, str):
                return detail_studies.get(raw_study)
        return None

    return AuditLogPage(
        items=[
            AuditEventOut(
                id=event.id,
                actor_type=event.actor_type,
                actor_id=event.actor_id,
                actor_name=(
                    names.get((event.actor_type, event.actor_id))
                    if event.actor_id is not None
                    else None
                ),
                actor_study_title=(
                    titles.get(event.actor_id) if event.actor_id is not None else None
                ),
                action=event.action,
                target=event.target,
                target_kind=(targets.get(event.target, (None, None))[0] if event.target else None),
                target_name=(targets.get(event.target, (None, None))[1] if event.target else None),
                target_label=_target_label(event),
                details=event.details,
                origin_client=event.origin_client,
                origin_ip=event.origin_ip,
                origin_browser=event.origin_browser,
                at=event.at,
            )
            for event in page.events
        ],
        next_cursor=page.next_cursor,
        total=page.total,
        page_count=page.page_count,
    )


@router.get("/pool/overview", response_model=AdminPoolOverviewOut)
def pool_overview(session: SessionDep, _admin: AdminUser) -> AdminPoolOverviewOut:
    """Aggregates for the administrator pool screen; never a member profile."""
    overview = pool_service.admin_overview(session)
    raw_fields = overview["fields"]
    # Yes, admin_overview returns a plain dict; mypy needs the nudge on each field here.
    return AdminPoolOverviewOut(
        members_total=overview["members_total"],  # type: ignore[arg-type]
        members_paused=overview["members_paused"],  # type: ignore[arg-type]
        top_concelhos=overview["top_concelhos"],  # type: ignore[arg-type]
        invitations_sent=overview["invitations_sent"],  # type: ignore[arg-type]
        invitations_pending=overview["invitations_pending"],  # type: ignore[arg-type]
        invitations_accepted=overview["invitations_accepted"],  # type: ignore[arg-type]
        concelhos=[
            AdminPoolConcelhoOut(**row)
            for row in overview["concelhos"]  # type: ignore[arg-type]
        ],
        fields=(
            AdminPoolFieldsOut(**raw_fields)  # type: ignore[arg-type]
            if raw_fields is not None
            else None
        ),
        invitation_results=[
            AdminPoolInvitationResultsOut(**row)
            for row in overview["invitation_results"]  # type: ignore[arg-type]
        ],
    )


@router.get("/erasures", response_model=ErasureListOut)
def list_erasures(
    session: SessionDep,
    _admin: AdminUser,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> ErasureListOut:
    """FR-44, FR-85: erasures scheduled from the app (read only) and those already run."""
    listing = service.list_erasures(session, cursor=cursor, limit=limit)
    study_ids = {participant.study_id for participant in listing.scheduled}
    study_ids.update(item.study_id for item in listing.completed if item.study_id is not None)
    studies = service.study_metadata(session, study_ids)
    names = service.user_names(
        session,
        {
            item.actor_id
            for item in listing.completed
            if item.actor_id is not None and item.actor_type == AuditActorType.USER
        },
    )

    completed = [
        CompletedErasureOut(
            participant_id=item.participant_id,
            alias=item.alias,
            study_id=item.study_id,
            study_title=(
                studies[item.study_id][0] if item.study_id in studies else None
            ),
            actor_type=item.actor_type,
            actor_id=item.actor_id,
            actor_name=names.get(item.actor_id) if item.actor_id is not None else None,
            at=item.at,
            entries=item.entries,
            files=item.files,
        )
        for item in listing.completed
    ]

    return ErasureListOut(
        scheduled=[
            ScheduledErasureOut(
                participant_id=participant.id,
                study_id=participant.study_id,
                study_title=(
                    studies[participant.study_id][0]
                    if participant.study_id in studies
                    else None
                ),
                study_status=(
                    studies[participant.study_id][1]
                    if participant.study_id in studies
                    else None
                ),
                study_ends_on=(
                    studies[participant.study_id][2]
                    if participant.study_id in studies
                    else None
                ),
                alias=participant.alias,
                requested_at=participant.erasure_requested_at,
                due_at=participant.erasure_due_at,
            )
            for participant in listing.scheduled
        ],
        completed=completed,
        next_cursor=listing.next_cursor,
    )


TOTP_NOT_ENROLLED = "The administrator must enrol a TOTP authenticator first."
TOTP_REQUIRED = "A TOTP code is required."
TOTP_INVALID = "The TOTP code is not valid."
ACCOUNT_LOCKED = "Too many failed sign-in attempts. Try again later."


def _audit_erasure_failure(
    session: Session, admin: UserAccount, participant_id: uuid.UUID, reason: str
) -> None:
    """A refused erasure leaves a row, like a failed sign-in, and nothing else."""
    record(
        session,
        admin,
        "erasure_failed",
        target=str(participant_id),
        details={"reason": reason},
    )
    session.commit()


def _require_totp(
    session: Session, admin: UserAccount, participant_id: uuid.UUID, code: str | None
) -> None:
    """Re-lock the admin row and verify a fresh TOTP code before erasing a participant."""
    # populate_existing bypasses any stale UserAccount cached in the request session.
    admin = session.scalar(
        select(UserAccount)
        .where(UserAccount.id == admin.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if admin is None:
        raise ApiError(401, "not_authenticated", "Authentication is required.")
    # A wrong code follows the same path as a failed sign-in: counted, audited and locked after
    # the same number of attempts, so the six digits cannot be guessed by repeated tries.
    if service.is_locked(admin):
        _audit_erasure_failure(session, admin, participant_id, "locked")
        raise ApiError(429, "account_locked", ACCOUNT_LOCKED)
    if admin.locked_until is not None:
        # A lock that has expired starts a fresh count, as it does at sign-in.
        service.clear_failed_totp(admin)
    if admin.totp_secret is None or admin.totp_confirmed_at is None:
        _audit_erasure_failure(session, admin, participant_id, "totp_enrolment_required")
        raise ApiError(403, "totp_enrolment_required", TOTP_NOT_ENROLLED)
    if not code or not code.strip():
        # Missing TOTP is a challenge rather than a failed erasure attempt.
        raise ApiError(401, "totp_required", TOTP_REQUIRED)
    step = totp.verify_code(admin.totp_secret, code, last_step=admin.last_totp_step)
    if step is None:
        locked = service.register_failed_totp(admin)
        _audit_erasure_failure(session, admin, participant_id, "locked" if locked else "bad_totp")
        if locked:
            raise ApiError(429, "account_locked", ACCOUNT_LOCKED)
        raise ApiError(401, "invalid_totp", TOTP_INVALID)
    admin.last_totp_step = step
    service.clear_failed_totp(admin)
    session.commit()


@router.post("/participants/{participant_id}/erasure", response_model=ErasureResultOut)
def erase_participant(
    participant_id: uuid.UUID,
    session: SessionDep,
    admin: AdminUser,
    payload: ErasureConfirmRequest | None = None,
) -> ErasureResultOut:
    (
        "FR-44 and UC17: erase one participant from the live system, immediately.\n\n"
        "The administrator confirms with a fresh TOTP code, verified against the "
        "secret of the signed-in account with the same helper as the sign-in. "
        "A wrong code erases nothing and leaves an ``erasure_failed`` row in the "
        "audit log; a missing code only gets the 401 (first step of the form, "
        "no row)."
    )
    _require_totp(session, admin, participant_id, payload.totp_code if payload else None)
    # The erasure service also closes the team request of the participant, on every path.
    result = erasure_service.erase_participant_now(session, admin, participant_id)
    return ErasureResultOut(
        participant_id=result.participant_id,
        entries_deleted=result.entries,
        files_deleted=result.files,
    )
