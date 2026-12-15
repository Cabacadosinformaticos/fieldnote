"""Studies, their team, study questions and tags."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db import get_session
from app.models import UserAccount
from app.models.enums import StudyRole
from app.schemas.studies import (
    ResearcherQuestionOut,
    StudyAdherenceOut,
    StudyConsentOut,
    StudyCreate,
    StudyListItemOut,
    StudyMemberCreate,
    StudyMemberOut,
    StudyMemberUpdate,
    StudyOut,
    StudyQuestionCreate,
    StudyQuestionOrder,
    StudyQuestionUpdate,
    StudyUpdate,
    TagCreate,
    TagOut,
)
from app.security.deps import StudyAccess, current_user, require_study_role
from app.services import studies

router = APIRouter(prefix="/studies", tags=["studies"])

any_member = require_study_role()
principal_only = require_study_role(StudyRole.PRINCIPAL_INVESTIGATOR)

SessionDep = Annotated[Session, Depends(get_session)]
AnyMember = Annotated[StudyAccess, Depends(any_member)]
PrincipalOnly = Annotated[StudyAccess, Depends(principal_only)]
# Designing the study (activities, questions) is for the principal investigator and the
# co-investigator; members read and tag.
Designer = Annotated[
    StudyAccess,
    Depends(require_study_role(StudyRole.PRINCIPAL_INVESTIGATOR, StudyRole.CO_INVESTIGATOR)),
]


@router.post("", response_model=StudyOut, status_code=201)
def create_study(
    payload: StudyCreate,
    user: Annotated[UserAccount, Depends(current_user)],
    session: SessionDep,
) -> StudyOut:
    """Create a draft study with the caller as Principal Investigator."""
    return studies.create_study(session, user, payload)


@router.get("", response_model=list[StudyListItemOut])
def list_my_studies(
    user: Annotated[UserAccount, Depends(current_user)],
    session: SessionDep,
) -> list[StudyListItemOut]:
    """List studies the signed-in researcher belongs to, with today's and overall adherence."""
    return [
        StudyListItemOut(
            **StudyOut.model_validate(row.study).model_dump(),
            my_role=row.my_role,
            entry_count=row.entry_count,
            participant_count=row.participant_count,
            adherence_today=StudyAdherenceOut(**row.adherence_today),
            adherence_study=StudyAdherenceOut(**row.adherence_study),
        )
        for row in studies.list_studies(session, user)
    ]


@router.get("/{study_id}", response_model=StudyOut)
def get_study(
    study_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> StudyOut:
    return studies.get_study(session, study_id)


@router.patch("/{study_id}", response_model=StudyOut)
def update_study(
    study_id: uuid.UUID,
    payload: StudyUpdate,
    access: PrincipalOnly,
    session: SessionDep,
) -> StudyOut:
    return studies.update_study(session, access.user, study_id, payload)


@router.post("/{study_id}/start", response_model=StudyOut)
def start_study(
    study_id: uuid.UUID,
    access: PrincipalOnly,
    session: SessionDep,
) -> StudyOut:
    """Transition a draft study to running (PI only)."""
    # Only the PI gets to flip study lifecycle states or manage team roles.
    return studies.start_study(session, access.user, study_id)


@router.post("/{study_id}/close", response_model=StudyOut)
def close_study(
    study_id: uuid.UUID,
    access: PrincipalOnly,
    session: SessionDep,
) -> StudyOut:
    """Close a running study so no new prompts or entries are accepted (PI only)."""
    return studies.close_study(session, access.user, study_id)


@router.get("/{study_id}/members", response_model=list[StudyMemberOut])
def list_members(
    study_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> list[StudyMemberOut]:
    return [
        StudyMemberOut(
            user_id=member.user_id, email=account.email, name=account.name, role=member.role
        )
        for member, account in studies.list_members(session, study_id)
    ]


@router.post("/{study_id}/members", response_model=StudyMemberOut, status_code=201)
def add_member(
    study_id: uuid.UUID,
    payload: StudyMemberCreate,
    access: PrincipalOnly,
    session: SessionDep,
) -> StudyMemberOut:
    """Invite an existing researcher account onto the study team (PI only)."""
    member, account = studies.add_member(
        session, access.user, study_id, payload.email, payload.role
    )
    return StudyMemberOut(
        user_id=member.user_id, email=account.email, name=account.name, role=member.role
    )


@router.patch("/{study_id}/members/{user_id}", response_model=StudyMemberOut)
def change_member_role(
    study_id: uuid.UUID,
    user_id: uuid.UUID,
    payload: StudyMemberUpdate,
    access: PrincipalOnly,
    session: SessionDep,
) -> StudyMemberOut:
    member = studies.change_member_role(session, access.user, study_id, user_id, payload.role)
    account = session.get(UserAccount, user_id)
    return StudyMemberOut(
        user_id=member.user_id, email=account.email, name=account.name, role=member.role
    )


@router.delete("/{study_id}/members/{user_id}", status_code=204)
def remove_member(
    study_id: uuid.UUID,
    user_id: uuid.UUID,
    access: PrincipalOnly,
    session: SessionDep,
) -> None:
    studies.remove_member(session, access.user, study_id, user_id)


@router.get("/{study_id}/questions", response_model=list[ResearcherQuestionOut])
def list_questions(
    study_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> list[ResearcherQuestionOut]:
    return studies.list_questions(session, study_id)


@router.post("/{study_id}/questions", response_model=ResearcherQuestionOut, status_code=201)
def create_question(
    study_id: uuid.UUID,
    payload: StudyQuestionCreate,
    access: Designer,
    session: SessionDep,
) -> ResearcherQuestionOut:
    return studies.create_question(session, access.user, study_id, payload)


@router.put("/{study_id}/questions/order", response_model=list[ResearcherQuestionOut])
def reorder_questions(
    study_id: uuid.UUID,
    payload: StudyQuestionOrder,
    access: Designer,
    session: SessionDep,
) -> list[ResearcherQuestionOut]:
    """Persist a new display order for all onboarding questions in the study."""
    return studies.reorder_questions(session, access.user, study_id, payload.question_ids)


@router.patch("/{study_id}/questions/{question_id}", response_model=ResearcherQuestionOut)
def update_question(
    study_id: uuid.UUID,
    question_id: uuid.UUID,
    payload: StudyQuestionUpdate,
    access: Designer,
    session: SessionDep,
) -> ResearcherQuestionOut:
    return studies.update_question(session, access.user, study_id, question_id, payload)


@router.delete("/{study_id}/questions/{question_id}", status_code=204)
def delete_question(
    study_id: uuid.UUID,
    question_id: uuid.UUID,
    access: Designer,
    session: SessionDep,
) -> None:
    studies.delete_question(session, access.user, study_id, question_id)


@router.get("/{study_id}/consent", response_model=StudyConsentOut)
def read_consent_summary(
    study_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> StudyConsentOut:
    """Return the current consent version, text and acceptance counts for the study."""
    return StudyConsentOut(**studies.consent_summary(session, study_id))


@router.get("/{study_id}/tags", response_model=list[TagOut])
def list_tags(
    study_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> list[TagOut]:
    return studies.list_tags(session, study_id)


@router.post("/{study_id}/tags", response_model=TagOut, status_code=201)
def create_tag(
    study_id: uuid.UUID,
    payload: TagCreate,
    access: AnyMember,
    session: SessionDep,
) -> TagOut:
    return studies.create_tag(session, access.user, study_id, payload.name)


@router.delete("/{study_id}/tags/{tag_id}", status_code=204)
def delete_tag(
    study_id: uuid.UUID,
    tag_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> None:
    studies.delete_tag(session, access.user, study_id, tag_id)
