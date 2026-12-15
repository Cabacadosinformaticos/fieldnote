"""Participant list, personal codes, removal, identity reads and entry approval."""

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db import get_session
from app.errors import ApiError
from app.models import Participant, Study
from app.models.enums import ParticipantStatus, StudyKind, StudyRole
from app.schemas.participants import (
    ApprovalOut,
    AvailabilityIntervalOut,
    AvailabilitySummaryOut,
    ParticipantAddedOut,
    ParticipantCreate,
    ParticipantIdentityOut,
    ParticipantOut,
    PersonalInviteCodeOut,
    RecentAdherenceDay,
)
from app.security.deps import StudyAccess, require_study_role
from app.services import participants as service
from app.services.push_notice import notify_participation_decided
from app.services.studies import ensure_kind

router = APIRouter(prefix="/studies/{study_id}", tags=["participants"])

_member = require_study_role()
_owner_or_admin = require_study_role(StudyRole.PRINCIPAL_INVESTIGATOR)

MemberAccess = Annotated[StudyAccess, Depends(_member)]
OwnerAccess = Annotated[StudyAccess, Depends(_owner_or_admin)]


def _study(session: Session, study_id: uuid.UUID) -> Study:
    study = session.get(Study, study_id)
    if study is None:
        raise ApiError(404, "study_not_found", "The study does not exist.")
    ensure_kind(study, StudyKind.PARTICIPANTS)
    return study


def _participant(session: Session, study_id: uuid.UUID, participant_id: uuid.UUID) -> Participant:
    return service.get_participant(session, study_id, participant_id)


def _out(
    session: Session,
    participant: Participant,
    routes: dict[uuid.UUID, str | None] | None = None,
    metadata: dict[uuid.UUID, service.ParticipantMetadata] | None = None,
    adherence: dict[uuid.UUID, list[dict[str, object]]] | None = None,
) -> ParticipantOut:
    """Serialize one participant, redacting activity/adherence fields when erasure is pending."""
    if routes is None:
        routes = service.entry_routes(session, [participant])
    if metadata is None:
        metadata = service.participant_metadata(session, [participant])
    # esconder datas e aderência enquanto o apagamento estiver agendado
    hidden = participant.status == ParticipantStatus.ERASURE_SCHEDULED
    details = metadata[participant.id]
    summary = None
    if not hidden:
        summary = AvailabilitySummaryOut(
            any_time=participant.availability_any_time,
            intervals=[
                AvailabilityIntervalOut(
                    start_time=row.start_time,
                    end_time=row.end_time,
                    weekdays=row.weekdays,
                )
                for row in details.availability
            ],
        )
    invite_state = None
    if (
        participant.status == ParticipantStatus.ACTIVE
        and details.consented_at is None
        and details.invite_expires_at is not None
    ):
        invite_state = "expired" if details.invite_expires_at <= datetime.now(UTC) else "unused"
    recent = [] if hidden or adherence is None else adherence.get(participant.id, [])
    return ParticipantOut(
        id=participant.id,
        alias=participant.alias,
        status=participant.status,
        entered_at=None if hidden else participant.entered_at,
        erasure_due_at=participant.erasure_due_at,
        entry_route=None if hidden else routes[participant.id],
        consented_at=None if hidden else details.consented_at,
        consent_version=None if hidden else details.consent_version,
        locale=None if hidden else participant.locale,
        availability_summary=summary,
        last_entry_at=None if hidden else details.last_entry_at,
        adherence_recent=[RecentAdherenceDay(**item) for item in recent],
        invite_state=invite_state,
    )


@router.post("/participants", status_code=201, response_model=ParticipantAddedOut)
def add_participant(
    study_id: uuid.UUID,
    payload: ParticipantCreate,
    session: Annotated[Session, Depends(get_session)],
    access: MemberAccess,
) -> ParticipantAddedOut:
    """Pre-register a participant and mint a one-time personal invite code."""
    study = _study(session, study_id)
    participant, code, raw = service.add_participant(
        session,
        study_id,
        access.user,
        alias=payload.alias,
        name=payload.name,
        email=payload.email,
    )
    adherence = service.recent_adherence(session, study, [participant])
    out = _out(session, participant, adherence=adherence)
    return ParticipantAddedOut(
        **out.model_dump(),
        invite_code=PersonalInviteCodeOut(code=raw, expires_at=code.expires_at),
    )


@router.get("/participants", response_model=list[ParticipantOut])
def list_participants(
    study_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    _access: MemberAccess,
) -> list[ParticipantOut]:
    """List study participants with pre-batched routes, metadata and recent adherence."""
    study = _study(session, study_id)
    participants = service.list_participants(session, study_id)
    routes = service.entry_routes(session, participants)
    metadata = service.participant_metadata(session, participants)
    adherence = service.recent_adherence(session, study, participants)
    return [
        _out(session, participant, routes, metadata, adherence) for participant in participants
    ]


@router.get("/participants/{participant_id}", response_model=ParticipantOut)
def get_participant(
    study_id: uuid.UUID,
    participant_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    _access: MemberAccess,
) -> ParticipantOut:
    """Fetch a single participant summary within the study."""
    study = _study(session, study_id)
    participant = _participant(session, study_id, participant_id)
    adherence = service.recent_adherence(session, study, [participant])
    return _out(session, participant, adherence=adherence)


@router.post(
    "/participants/{participant_id}/invite-code",
    status_code=201,
    response_model=PersonalInviteCodeOut,
)
def issue_personal_code(
    study_id: uuid.UUID,
    participant_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    access: MemberAccess,
) -> PersonalInviteCodeOut:
    """Re-issue a fresh personal invite code for an unconsented participant."""
    _study(session, study_id)
    participant = _participant(session, study_id, participant_id)
    code, raw = service.issue_personal_code(session, participant, access.user)
    session.commit()
    return PersonalInviteCodeOut(code=raw, expires_at=code.expires_at)


@router.post("/participants/{participant_id}/remove", status_code=204)
def remove_participant(
    study_id: uuid.UUID,
    participant_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    access: MemberAccess,
) -> None:
    """Remove an active or pending participant from the study."""
    _study(session, study_id)
    participant = _participant(session, study_id, participant_id)
    service.remove_participant(session, participant, access.user)


@router.get("/participants/{participant_id}/identity", response_model=ParticipantIdentityOut)
def read_participant_identity(
    study_id: uuid.UUID,
    participant_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    access: OwnerAccess,
) -> ParticipantIdentityOut:
    """Read a participant's optional name/email (PI or admin only; audited in service)."""
    _study(session, study_id)
    participant = _participant(session, study_id, participant_id)
    if participant.status == ParticipantStatus.ERASURE_SCHEDULED:
        raise ApiError(
            404, "participant_not_found", "The participant is hidden while an erasure is scheduled."
        )
    identity = service.read_identity(session, participant, access.user)
    return ParticipantIdentityOut(
        name=identity.name if identity is not None else None,
        email=identity.email if identity is not None else None,
    )


@router.get("/approvals", response_model=list[ApprovalOut])
def list_waiting_entries(
    study_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    _access: MemberAccess,
) -> list[ApprovalOut]:
    """List participants waiting in the approval queue for a study invite code."""
    _study(session, study_id)
    return [
        ApprovalOut(
            order=order,
            participant_id=participant.id,
            entered_at=participant.entered_at,
            invite_code_id=code.id if code is not None else None,
            code=code.code_value if code is not None else None,
        )
        for order, participant, code in service.list_waiting(session, study_id)
    ]


@router.post("/approvals/{participant_id}/approve", response_model=ParticipantOut)
def approve_entry(
    study_id: uuid.UUID,
    participant_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    access: MemberAccess,
) -> ParticipantOut:
    """Approve a waiting participant and push-notify their device."""
    study = _study(session, study_id)
    participant = _participant(session, study_id, participant_id)
    # Grab the token before approve_participant commits so we don't rely on expired ORM state.
    push_token = participant.push_token
    service.approve_participant(session, participant, access.user)
    notify_participation_decided(push_token, str(study_id))
    adherence = service.recent_adherence(session, study, [participant])
    return _out(session, participant, adherence=adherence)


@router.post("/approvals/{participant_id}/decline", response_model=ParticipantOut)
def decline_entry(
    study_id: uuid.UUID,
    participant_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    access: MemberAccess,
) -> ParticipantOut:
    """Decline a waiting participant and notify their device."""
    _study(session, study_id)
    participant = _participant(session, study_id, participant_id)
    push_token = participant.push_token
    service.decline_participant(session, participant, access.user)
    notify_participation_decided(push_token, str(study_id))
    return _out(session, participant)
