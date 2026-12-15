"""The plan of one study day: prompts, their state and availability."""

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.db import get_session
from app.models.enums import StudyKind
from app.schemas.plan import StudyPlanOut
from app.security.deps import StudyAccess, require_study_role
from app.services import plan
from app.services.studies import ensure_kind, get_study

router = APIRouter(prefix="/studies/{study_id}", tags=["plan"])

# Any member of the study can read the plan. Writing is not possible here: the plan is made by
# the scheduler and stored in the database.
study_member = require_study_role()


@router.get("/plan", response_model=StudyPlanOut)
def get_study_plan(
    study_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    _access: Annotated[StudyAccess, Depends(study_member)],
    plan_date: Annotated[date, Query(alias="date")],
) -> dict[str, object]:
    """Return the scheduler's planned/unplanned prompts and availability for a study date."""
    # The date is a query parameter named "date" because the page shows one day at a time.
    ensure_kind(get_study(session, study_id), StudyKind.PARTICIPANTS)
    return plan.study_plan(session, study_id, plan_date)
