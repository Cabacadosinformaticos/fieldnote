"""Immediate prompt requests for an activity in a running study."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.db import get_session
from app.models.enums import StudyKind, StudyRole
from app.schemas.prompt_requests import PromptRequestCreate, PromptRequestOut
from app.security.deps import StudyAccess, require_study_role
from app.services import prompt_requests
from app.services.studies import ensure_kind, get_study

router = APIRouter(prefix="/studies/{study_id}", tags=["prompt-requests"])

# This router is the portal side of the contract with the scheduler. The scheduler has no HTTP
# API: the rows of the prompt_request table are the interface. POST creates pending rows and
# GET reads them back after the scheduler has closed them.

# Any member of the study can read the requests.
SessionDep = Annotated[Session, Depends(get_session)]
AnyMember = Annotated[StudyAccess, Depends(require_study_role())]
# Only investigators can trigger a notification to participants.
Designer = Annotated[
    StudyAccess,
    Depends(require_study_role(StudyRole.PRINCIPAL_INVESTIGATOR, StudyRole.CO_INVESTIGATOR)),
]


@router.post("/prompt-requests", response_model=list[PromptRequestOut], status_code=202)
def create_prompt_requests(
    study_id: uuid.UUID,
    payload: PromptRequestCreate,
    access: Designer,
    session: SessionDep,
) -> list[PromptRequestOut]:
    """Queue immediate prompt requests (202 Accepted; scheduled asynchronously by the scheduler)."""
    # 202 and not 200: the work is not done when we answer. The portal polls the GET below.
    ensure_kind(get_study(session, study_id), StudyKind.PARTICIPANTS)
    return prompt_requests.create_prompt_requests(session, access.user, study_id, payload)


@router.get("/prompt-requests", response_model=list[PromptRequestOut])
def list_prompt_requests(
    study_id: uuid.UUID,
    _access: AnyMember,
    session: SessionDep,
    activity_id: uuid.UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> list[PromptRequestOut]:
    """List recent immediate prompt requests and their scheduling outcome for a study."""
    # The outcome (status and reason) comes from the scheduler, not from the API.
    ensure_kind(get_study(session, study_id), StudyKind.PARTICIPANTS)
    return prompt_requests.list_prompt_requests(
        session,
        study_id,
        activity_id=activity_id,
        limit=limit,
    )
