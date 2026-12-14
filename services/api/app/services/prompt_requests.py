"""Business logic for immediate researcher-triggered prompt requests.

The API only enqueues pending PromptRequest rows here; the scheduler picks them up on its next
tick and creates the actual occurrence 1000+ prompts.
"""

import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Activity, Participant, Prompt, PromptRequest, UserAccount
from app.models.enums import ParticipantStatus, StudyStatus
from app.schemas.prompt_requests import PromptRequestCreate, PromptRequestOut
from app.security.audit import record
from app.services.studies import get_study


def _to_out(
    request: PromptRequest,
    *,
    participant_alias: str | None,
    scheduled_at: datetime | None = None,
    sent_at: datetime | None = None,
) -> PromptRequestOut:
    """Serialize one PromptRequest together with linked prompt timestamps when already scheduled."""
    # status, prompt_id, reason and processed_at are written only by the scheduler. The API
    # copies them as they are, so the dashboard sees exactly what the scheduler decided.
    return PromptRequestOut(
        id=request.id,
        study_id=request.study_id,
        activity_id=request.activity_id,
        participant_id=request.participant_id,
        participant_alias=participant_alias,
        requested_by=request.requested_by,
        requested_at=request.requested_at,
        status=request.status,  # type: ignore[arg-type]
        prompt_id=request.prompt_id,
        reason=request.reason,
        processed_at=request.processed_at,
        scheduled_at=scheduled_at,
        sent_at=sent_at,
    )


def create_prompt_requests(
    session: Session,
    actor: UserAccount,
    study_id: uuid.UUID,
    payload: PromptRequestCreate,
) -> list[PromptRequestOut]:
    """Queue immediate prompt requests for active participants in a running study."""
    # This function only validates and inserts rows with status "pending". It never plans
    # anything: the scheduler reads the pending rows on its next cycle (about 5 s) and closes
    # each one as "planned" or "unplanned". That is why the router answers 202, not 201.
    study = get_study(session, study_id)
    if study.status != StudyStatus.RUNNING:
        raise ApiError(
            422,
            "study_not_running",
            "Immediate prompts can only be requested for a running study.",
        )

    activity = session.get(Activity, payload.activity_id)
    if activity is None or activity.study_id != study_id:
        raise ApiError(
            422,
            "activity_not_in_study",
            "The activity does not belong to this study.",
        )

    # Check every target participant up front so we fail the whole batch cleanly on any invalid id.
    participants = list(
        session.scalars(
            select(Participant).where(Participant.id.in_(payload.participant_ids))
        )
    )
    by_id = {participant.id: participant for participant in participants}
    for participant_id in payload.participant_ids:
        participant = by_id.get(participant_id)
        if participant is None or participant.study_id != study_id:
            raise ApiError(
                422,
                "participant_not_in_study",
                "All participants must belong to this study.",
            )
        if participant.status != ParticipantStatus.ACTIVE:
            raise ApiError(
                422,
                "participant_not_active",
                "All participants must be active.",
            )

    # Reject duplicates while a request is still pending so double-clicks cannot stack prompts.
    existing_pending = session.scalar(
        select(PromptRequest.id)
        .where(
            PromptRequest.study_id == study_id,
            PromptRequest.activity_id == payload.activity_id,
            PromptRequest.participant_id.in_(payload.participant_ids),
            PromptRequest.status == "pending",
        )
        .limit(1)
    )
    if existing_pending is not None:
        raise ApiError(
            409,
            "prompt_request_pending",
            "A pending prompt request already exists for this participant and activity.",
        )

    # One row per participant, all with the same timestamp. The scheduler processes pending rows
    # from the oldest to the newest, so a batch keeps its order.
    requested_at = datetime.now(UTC)
    rows = [
        PromptRequest(
            study_id=study_id,
            activity_id=payload.activity_id,
            participant_id=participant_id,
            requested_by=actor.id,
            requested_at=requested_at,
            status="pending",
        )
        for participant_id in payload.participant_ids
    ]
    session.add_all(rows)
    # flush assigns the row ids, which the audit entry below lists.
    session.flush()
    record(
        session,
        actor,
        "prompt_requests_created",
        target=str(payload.activity_id),
        details={
            "study_id": str(study_id),
            "activity_id": str(payload.activity_id),
            "participant_ids": [str(pid) for pid in payload.participant_ids],
            "request_ids": [str(row.id) for row in rows],
            "count": len(rows),
        },
    )
    # Request rows and audit entry are committed together. After the commit the scheduler can
    # lock the pending rows (FOR UPDATE) and fill in status, prompt_id and reason.
    session.commit()
    # Nothing is planned yet, so the answer has no scheduled_at or sent_at.
    return [
        _to_out(row, participant_alias=by_id[row.participant_id].alias)
        for row in rows
    ]


def list_prompt_requests(
    session: Session,
    study_id: uuid.UUID,
    *,
    activity_id: uuid.UUID | None = None,
    limit: int = 100,
) -> list[PromptRequestOut]:
    """List recent prompt requests for a study, optionally filtered by activity."""
    # The dashboard polls this list every 5 s while any request is pending, so the query is
    # read only and cheap (newest first, capped by limit).
    get_study(session, study_id)
    # Left-join Prompt because pending or rejected requests do not have a generated prompt row yet.
    statement = (
        select(PromptRequest, Participant.alias, Prompt.scheduled_at, Prompt.sent_at)
        .outerjoin(Participant, Participant.id == PromptRequest.participant_id)
        .outerjoin(Prompt, Prompt.id == PromptRequest.prompt_id)
        .where(PromptRequest.study_id == study_id)
    )
    if activity_id is not None:
        statement = statement.where(PromptRequest.activity_id == activity_id)
    rows = session.execute(
        statement.order_by(PromptRequest.requested_at.desc(), PromptRequest.id.desc()).limit(limit)
    ).all()
    return [
        _to_out(
            request,
            participant_alias=participant_alias,
            scheduled_at=scheduled_at,
            sent_at=sent_at,
        )
        for request, participant_alias, scheduled_at, sent_at in rows
    ]
