"""Business logic for researcher-owned reusable activity templates."""

import uuid

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Activity, ActivityTemplate, UserAccount
from app.schemas.activities import ActivityCreate
from app.schemas.activity_templates import ActivityTemplateOut
from app.security.audit import record

TEMPLATE_LIMIT = 50
TEMPLATE_NAME_CONSTRAINT = "uq_activity_template_owner_name"
ACTIVITY_TEMPLATE_FIELDS = (
    "title",
    "instructions",
    "entry_types",
    "options",
    "prompts_per_day",
    "window_start",
    "window_end",
    "min_gap_minutes",
    "capture_location",
    "track_route",
    "allow_free_entries",
    "max_free_entries_per_day",
    "expected_minutes",
)


def _activity_payload(activity: Activity) -> dict[str, object]:
    """Snapshot an Activity row into a JSON-safe dict for template storage."""
    payload = {
        field: (
            getattr(activity, field, False)
            if field == "track_route"
            else getattr(activity, field)
        )
        for field in ACTIVITY_TEMPLATE_FIELDS
    }
    serialized = ActivityCreate.model_validate(payload).model_dump(mode="json")
    # Keep options straight from the JSONB column so ActivityCreate doesn't strip extra keys.
    serialized["options"] = activity.options
    return serialized


def save_as_template(
    session: Session,
    owner: UserAccount,
    activity: Activity,
    name: str,
) -> ActivityTemplate:
    """Save an existing activity as a named personal template under the 50-template cap."""
    # Locking the owner row makes the count-and-insert limit safe across concurrent saves.
    session.scalar(select(UserAccount).where(UserAccount.id == owner.id).with_for_update())
    count = session.scalar(
        select(func.count()).select_from(ActivityTemplate).where(
            ActivityTemplate.owner_user_id == owner.id
        )
    )
    if count is not None and count >= TEMPLATE_LIMIT:
        raise ApiError(
            409,
            "template_limit_reached",
            "You have reached the activity template limit.",
        )

    template = ActivityTemplate(
        owner_user_id=owner.id,
        name=name,
        payload=_activity_payload(activity),
    )
    try:
        # Savepoint keeps the outer transaction alive if we hit the unique name constraint.
        with session.begin_nested():
            session.add(template)
            session.flush()
    except IntegrityError as exc:
        constraint_name = getattr(getattr(exc.orig, "diag", None), "constraint_name", None)
        if constraint_name == TEMPLATE_NAME_CONSTRAINT:
            raise ApiError(
                409, "template_name_taken", "An activity template already uses this name."
            ) from exc
        raise

    record(
        session,
        owner,
        "activity_template_saved",
        target=str(template.id),
        details={"name": name},
    )
    session.commit()
    return template


def list_templates(session: Session, owner: UserAccount) -> list[ActivityTemplateOut]:
    """List the researcher's templates newest first."""
    statement = (
        select(ActivityTemplate)
        .where(ActivityTemplate.owner_user_id == owner.id)
        .order_by(ActivityTemplate.created_at.desc())
    )
    templates = session.scalars(statement).all()
    return [
        ActivityTemplateOut(
            id=template.id,
            name=template.name,
            created_at=template.created_at,
            title=str(template.payload.get("title", "")),
            entry_types=template.payload.get("entry_types", []),
            prompts_per_day=template.payload.get("prompts_per_day", 0),
            expected_minutes=template.payload.get("expected_minutes", 0),
            track_route=template.payload.get("track_route", False),
            capture_location=template.payload.get("capture_location", False),
        )
        for template in templates
    ]


def activity_payload_from_template(
    session: Session,
    owner: UserAccount,
    template_id: uuid.UUID,
    title: str | None,
) -> ActivityCreate:
    """Load an owner-scoped template and validate it into an ``ActivityCreate`` payload."""
    template = session.scalar(
        select(ActivityTemplate).where(
            ActivityTemplate.id == template_id,
            ActivityTemplate.owner_user_id == owner.id,
        )
    )
    if template is None:
        raise ApiError(404, "template_not_found", "The activity template does not exist.")

    payload = dict(template.payload)
    if title is not None:
        payload["title"] = title
    try:
        return ActivityCreate.model_validate(payload)
    except ValidationError as exc:
        raise ApiError(
            422, "template_invalid", "The activity template is no longer valid."
        ) from exc


def record_created_from_template(
    session: Session,
    actor: UserAccount,
    activity: Activity,
    template_id: uuid.UUID,
) -> None:
    """Audit when a new activity is instantiated from a template."""
    record(
        session,
        actor,
        "activity_created_from_template",
        target=str(activity.id),
        details={"template_id": str(template_id)},
    )
    session.commit()


def delete_template(
    session: Session, owner: UserAccount, template_id: uuid.UUID
) -> None:
    """Delete a template owned by the current researcher."""
    template = session.scalar(
        select(ActivityTemplate).where(
            ActivityTemplate.id == template_id,
            ActivityTemplate.owner_user_id == owner.id,
        )
    )
    if template is None:
        raise ApiError(404, "template_not_found", "The activity template does not exist.")

    session.delete(template)
    record(session, owner, "activity_template_deleted", target=str(template.id))
    session.commit()
