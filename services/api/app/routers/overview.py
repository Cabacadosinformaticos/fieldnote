"""Study overview: participant states, entry counts, adherence and alerts."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db import get_session
from app.models.enums import StudyKind
from app.schemas.overview import StudyOverviewOut
from app.security.deps import StudyAccess, require_study_role
from app.services import overview
from app.services.studies import ensure_kind, get_study

router = APIRouter(prefix="/studies/{study_id}", tags=["overview"])

study_member = require_study_role()


@router.get("/overview", response_model=StudyOverviewOut)
def get_study_overview(
    study_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    _access: Annotated[StudyAccess, Depends(study_member)],
) -> dict[str, object]:
    """Return aggregate participant counts, entry counts, adherence and alerts for a study."""
    ensure_kind(get_study(session, study_id), StudyKind.PARTICIPANTS)
    return overview.study_overview(session, study_id)
