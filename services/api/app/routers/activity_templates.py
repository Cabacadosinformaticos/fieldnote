"""Endpoints for saving, listing and using activity templates."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.db import get_session
from app.errors import ApiError
from app.models import Activity, UserAccount
from app.models.enums import StudyRole
from app.schemas.activities import ActivityOut
from app.schemas.activity_templates import (
    ActivityTemplateOut,
    TemplateFromRequest,
    TemplateSaveRequest,
)
from app.security.deps import StudyAccess, current_user, require_study_role
from app.services import activities, activity_templates

router = APIRouter(tags=["activity-templates"])

SessionDep = Annotated[Session, Depends(get_session)]
UserDep = Annotated[UserAccount, Depends(current_user)]
AnyMember = Annotated[StudyAccess, Depends(require_study_role())]
Designer = Annotated[
    StudyAccess,
    Depends(require_study_role(StudyRole.PRINCIPAL_INVESTIGATOR, StudyRole.CO_INVESTIGATOR)),
]


@router.get("/activity-templates", response_model=list[ActivityTemplateOut])
def list_activity_templates(user: UserDep, session: SessionDep) -> list[ActivityTemplateOut]:
    """List activity templates owned by the signed-in researcher."""
    return activity_templates.list_templates(session, user)


@router.post(
    "/studies/{study_id}/activities/{activity_id}/save-as-template",
    response_model=ActivityTemplateOut,
    status_code=201,
)
def save_activity_as_template(
    study_id: uuid.UUID,
    activity_id: uuid.UUID,
    payload: TemplateSaveRequest,
    access: AnyMember,
    session: SessionDep,
) -> ActivityTemplateOut:
    """Snapshot an existing study activity into the researcher's personal template library."""
    # os templates são pessoais do utilizador, um admin fora da equipa não pode usá-los aqui
    if access.is_admin:
        raise ApiError(403, "forbidden", "You do not have access to this study.")
    activity = session.get(Activity, activity_id)
    if activity is None or activity.study_id != study_id:
        raise ApiError(404, "activity_not_found", "The activity does not exist.")
    template = activity_templates.save_as_template(
        session, access.user, activity, payload.name
    )
    return ActivityTemplateOut(
        id=template.id,
        name=template.name,
        created_at=template.created_at,
        title=str(template.payload["title"]),
        entry_types=template.payload["entry_types"],
        prompts_per_day=template.payload["prompts_per_day"],
        expected_minutes=template.payload["expected_minutes"],
        track_route=template.payload["track_route"],
        capture_location=template.payload["capture_location"],
    )


@router.post(
    "/studies/{study_id}/activities/from-template",
    response_model=ActivityOut,
    status_code=201,
)
def create_activity_from_template(
    study_id: uuid.UUID,
    payload: TemplateFromRequest,
    access: Designer,
    session: SessionDep,
) -> ActivityOut:
    """Instantiate a study activity from one of the researcher's saved templates."""
    if access.is_admin:
        raise ApiError(403, "forbidden", "You do not have access to this study.")
    validated = activity_templates.activity_payload_from_template(
        session, access.user, payload.template_id, payload.title
    )
    created = activities.create_activity(session, access.user, study_id, validated)
    activity_templates.record_created_from_template(
        session, access.user, created, payload.template_id
    )
    return created


@router.delete("/activity-templates/{template_id}", status_code=204)
def delete_activity_template(
    template_id: uuid.UUID, user: UserDep, session: SessionDep
) -> Response:
    """Delete one of the researcher's own activity templates."""
    activity_templates.delete_template(session, user, template_id)
    return Response(status_code=204)
