"""Signed media uploads and entry submission.

An entry is created on the phone: the phone chooses its UUID and the SHA-256 of its content
before sending. The API therefore inserts with ``ON CONFLICT DO NOTHING`` and uses the hash to
tell a duplicate resend (200) from a UUID collision (409).
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Activity, Entry, MediaObject, Participant, Prompt, Study
from app.models.enums import EntryType, MediaStatus, ParticipantStatus, PromptStatus
from app.schemas.entries_upload import EntrySubmitRequest, MediaUploadRequest
from app.schemas.entry_context import route_to_json, weather_to_json
from app.security.audit import record
from app.services import outbox, storage

MIB = 1024 * 1024
MEDIA_LIMITS: dict[str, int] = {
    "image/gif": 25 * MIB,
    "image/heic": 25 * MIB,
    "image/heif": 25 * MIB,
    "image/jpeg": 25 * MIB,
    "image/png": 25 * MIB,
    "image/webp": 25 * MIB,
    "audio/3gpp": 100 * MIB,
    "audio/aac": 100 * MIB,
    "audio/amr": 100 * MIB,
    "audio/mp4": 100 * MIB,
    "audio/mpeg": 100 * MIB,
    "audio/ogg": 100 * MIB,
    "audio/wav": 100 * MIB,
    "audio/webm": 100 * MIB,
    "audio/x-wav": 100 * MIB,
    "video/3gpp": 500 * MIB,
    "video/mp4": 500 * MIB,
    "video/quicktime": 500 * MIB,
    "video/webm": 500 * MIB,
}
MIME_PREFIX_BY_ENTRY_TYPE = {
    EntryType.PHOTO: "image/",
    EntryType.AUDIO: "audio/",
    EntryType.VIDEO: "video/",
    EntryType.DRAWING: "image/",
}
SCALE_TYPES = frozenset({"numbers", "faces", "text", "slider"})
MAX_MEDIA_PER_ENTRY = 10
# A phone with the day's plan cached can fire a local notification right on time before the
# scheduler marks the prompt sent (D4), so a small clock-skew grace is allowed on planned prompts.
PLANNED_PROMPT_GRACE = timedelta(minutes=2)
MAX_RECORDED_AGE = timedelta(days=7)


@dataclass(frozen=True)
class UploadTicket:
    media: MediaObject
    upload_url: str
    expires_at: datetime


@dataclass(frozen=True)
class SubmissionResult:
    id: uuid.UUID
    duplicate: bool
    received_at: datetime


def request_upload_url(
    session: Session,
    participant: Participant,
    payload: MediaUploadRequest,
    *,
    endpoint: str | None = None,
) -> UploadTicket:
    """Validate media metadata/size, stage a ``PENDING`` row, and return a presigned PUT URL.

    ``endpoint`` is the gateway the request came through; without it the default one signs.
    """
    _require_active(participant, "upload media")
    mime_type = payload.mime_type.strip().lower()
    max_bytes = MEDIA_LIMITS.get(mime_type)
    if max_bytes is None:
        raise ApiError(
            422,
            "unsupported_media_type",
            "The file type must be an image, audio or video type the platform accepts.",
        )
    if payload.size_bytes > max_bytes:
        raise ApiError(422, "media_too_large", "The file is larger than the activity allows.")

    media_id = uuid.uuid4()
    object_key = storage.upload_object_key(participant.id, payload.entry_id, media_id)
    upload_url, expires_at = storage.presign_put(
        object_key, mime_type, payload.size_bytes, endpoint=endpoint
    )

    media = MediaObject(
        id=media_id,
        entry_id=None,
        object_key=object_key,
        mime_type=mime_type,
        size_bytes=payload.size_bytes,
        sha256=payload.sha256.lower(),
        status=MediaStatus.PENDING,
    )
    session.add(media)
    record(
        session,
        participant,
        "media_upload_url_issued",
        target=str(media_id),
        details={
            "entry_id": str(payload.entry_id),
            "object_key": object_key,
            "mime_type": mime_type,
            "size_bytes": payload.size_bytes,
        },
    )
    session.commit()
    return UploadTicket(media=media, upload_url=upload_url, expires_at=expires_at)


def submit_entry(
    session: Session, participant: Participant, payload: EntrySubmitRequest
) -> SubmissionResult:
    """Persist an entry idempotently, attach media, mark any prompt answered, and enqueue events."""
    _require_active(participant, "submit entries")

    # o cliente escolhe o UUID antes de enviar para isto ser idempotente
    content_sha256 = payload.content_sha256.lower()
    existing = session.get(Entry, payload.id)
    if existing is not None:
        return _resolve_existing(existing, participant, content_sha256)

    activity = _find_activity(session, participant, payload.activity_id)
    prompt = _find_prompt(session, participant, activity, payload.prompt_id)
    if prompt is not None:
        if prompt.status == PromptStatus.ANSWERED:
            # A concurrent resend of the same entry id may have committed while we waited
            # on the row lock.
            existing = session.get(Entry, payload.id)
            if existing is not None:
                return _resolve_existing(existing, participant, content_sha256)
            raise ApiError(
                409,
                "prompt_already_answered",
                "This prompt has already been answered.",
            )
        _ensure_prompt_open(prompt, datetime.now(UTC))
    _validate_fields(payload, activity)
    recorded_at = payload.recorded_at
    if prompt is None:
        # Serialise the free-entry count and insert for this participant: two submissions that
        # read the count together would both pass the cap. The lock lasts until this entry's
        # commit.
        session.execute(
            select(Participant.id)
            .where(Participant.id == participant.id)
            .with_for_update(key_share=True)
        )
        now = datetime.now(UTC)
        _check_free_entry(session, participant, activity, payload.recorded_at, now)
        # Future timestamps are clamped to now so a clock ahead cannot skip today's count.
        if payload.recorded_at > now:
            recorded_at = now
    media_objects = _validate_media(session, participant, payload)

    statement = (
        pg_insert(Entry)
        .values(
            id=payload.id,
            participant_id=participant.id,
            prompt_id=prompt.id if prompt is not None else None,
            activity_id=activity.id,
            entry_type=payload.entry_type,
            content_sha256=content_sha256,
            recorded_at=recorded_at,
            body=payload.body,
            value=payload.value,
            scale_shown=payload.scale_shown,
            choice=payload.choice,
            latitude=payload.latitude,
            longitude=payload.longitude,
            weather=weather_to_json(payload.weather) if payload.weather is not None else None,
            from_gallery=payload.from_gallery,
            captured_at=payload.captured_at,
            **({"route": route_to_json(payload.route)} if payload.route is not None else {}),
        )
        .on_conflict_do_nothing(index_elements=[Entry.id])
        .returning(Entry.id, Entry.received_at)
    )
    inserted = session.execute(statement).one_or_none()
    if inserted is None:
        # Another replica won the race for this UUID; treat it like a resend.
        existing = session.get(Entry, payload.id)
        if existing is None:
            raise ApiError(409, "entry_conflict", "The entry id is already in use.")
        return _resolve_existing(existing, participant, content_sha256)

    received_at = inserted.received_at
    if media_objects:
        session.execute(
            update(MediaObject)
            .where(MediaObject.id.in_([media.id for media in media_objects]))
            .values(entry_id=payload.id, status=MediaStatus.UPLOADED)
        )
    if prompt is not None:
        prompt.status = PromptStatus.ANSWERED

    for media in media_objects:
        outbox.enqueue_media_process(session, media)
    outbox.enqueue_entry_created(
        session,
        entry_id=payload.id,
        participant_id=participant.id,
        study_id=participant.study_id,
        entry_type=payload.entry_type.value,
        recorded_at=recorded_at,
        received_at=received_at,
    )
    record(
        session,
        participant,
        "entry_created",
        target=str(payload.id),
        details={
            "entry_type": payload.entry_type.value,
            "prompt_id": str(prompt.id) if prompt is not None else None,
        },
    )
    session.commit()
    return SubmissionResult(id=payload.id, duplicate=False, received_at=received_at)


def _resolve_existing(
    existing: Entry, participant: Participant, content_sha256: str
) -> SubmissionResult:
    """Treat matching participant + content hash as an idempotent retry; reject anything else."""
    if (
        existing.participant_id == participant.id
        and existing.content_sha256.lower() == content_sha256
    ):
        return SubmissionResult(id=existing.id, duplicate=True, received_at=existing.received_at)
    raise ApiError(
        409,
        "entry_conflict",
        "An entry with this id already exists with different content.",
    )


def _require_active(participant: Participant, action: str) -> None:
    if participant.status != ParticipantStatus.ACTIVE:
        raise ApiError(
            403,
            "participant_not_active",
            f"Only an active participant can {action}.",
        )


def _find_activity(session: Session, participant: Participant, activity_id: uuid.UUID) -> Activity:
    activity = session.get(Activity, activity_id)
    if activity is None or activity.study_id != participant.study_id:
        raise ApiError(404, "activity_not_found", "The activity does not exist in this study.")
    return activity


def _find_prompt(
    session: Session,
    participant: Participant,
    activity: Activity,
    prompt_id: uuid.UUID | None,
) -> Prompt | None:
    if prompt_id is None:
        return None
    # Lock the prompt row until commit so two entries with different UUIDs cannot both answer it.
    prompt = session.scalar(select(Prompt).where(Prompt.id == prompt_id).with_for_update())
    if prompt is None or prompt.participant_id != participant.id:
        raise ApiError(404, "prompt_not_found", "The prompt does not exist for this participant.")
    if prompt.activity_id != activity.id:
        raise ApiError(422, "prompt_activity_mismatch", "The prompt belongs to another activity.")
    return prompt


def _ensure_prompt_open(prompt: Prompt, now: datetime) -> None:
    """Allow sent, expired and due planned prompts; refuse unplanned or far-future ones."""
    if prompt.status in (PromptStatus.SENT, PromptStatus.EXPIRED):
        return
    if prompt.status == PromptStatus.PLANNED and prompt.scheduled_at is not None:
        scheduled = (
            prompt.scheduled_at
            if prompt.scheduled_at.tzinfo is not None
            else prompt.scheduled_at.replace(tzinfo=UTC)
        )
        if scheduled <= now + PLANNED_PROMPT_GRACE:
            return
    raise ApiError(409, "prompt_not_open", "This prompt is not open for responses yet.")


def _validate_fields(payload: EntrySubmitRequest, activity: Activity) -> None:
    """Check entry payload fields against the activity's configured type and options."""
    entry_type = payload.entry_type
    if entry_type.value not in set(activity.entry_types):
        raise ApiError(422, "entry_type_not_allowed", "The activity does not accept this type.")

    if payload.scale_shown is not None and entry_type != EntryType.SCALE:
        raise ApiError(422, "scale_shown_unexpected", "Only scale entries carry scale_shown.")
    if payload.choice is not None and entry_type != EntryType.CHOICE:
        raise ApiError(422, "choice_unexpected", "Only choice entries carry a choice.")
    if payload.value is not None and entry_type != EntryType.SCALE:
        raise ApiError(422, "value_unexpected", "Only scale entries carry a value.")

    media_prefix = MIME_PREFIX_BY_ENTRY_TYPE.get(entry_type)
    if media_prefix is None and payload.media_object_ids:
        raise ApiError(422, "media_not_allowed", "This entry type does not carry media files.")
    if media_prefix is not None and not payload.media_object_ids:
        raise ApiError(422, "media_required", "This entry type needs at least one media file.")

    if entry_type == EntryType.TEXT and (payload.body is None or not payload.body.strip()):
        raise ApiError(422, "body_required", "A text entry needs a body.")
    if entry_type == EntryType.SCALE:
        _validate_scale(payload, activity)
    if entry_type == EntryType.CHOICE:
        _validate_choice(payload, activity)

    _validate_location(payload, activity)
    _validate_route(payload, activity)
    _validate_entry_context(payload)


def _validate_entry_context(payload: EntrySubmitRequest) -> None:
    """Validate weather-location pairing, freshness window, and gallery capture metadata."""
    if payload.weather is not None:
        if payload.latitude is None or payload.longitude is None:
            raise ApiError(
                422,
                "weather_requires_location",
                "Weather data requires a location in the same entry.",
            )
        if abs(payload.weather.fetched_at - payload.recorded_at) > timedelta(minutes=15):
            raise ApiError(
                422,
                "weather_out_of_window",
                "Weather data must be within 15 minutes of the recorded time.",
            )

    if payload.from_gallery and payload.entry_type not in (EntryType.PHOTO, EntryType.VIDEO):
        raise ApiError(
            422,
            "gallery_not_allowed",
            "Gallery media is only allowed for photo and video entries.",
        )
    if payload.captured_at is not None and (
        not payload.from_gallery or payload.captured_at > payload.recorded_at + timedelta(minutes=5)
    ):
        raise ApiError(
            422,
            "captured_at_invalid",
            "The capture time is only valid for gallery media and cannot be in the future.",
        )


def _validate_route(payload: EntrySubmitRequest, activity: Activity) -> None:
    """Ensure route tracking was enabled and GPS breadcrumbs stay near ``recorded_at``."""
    if payload.route is None:
        return
    if not activity.track_route:
        raise ApiError(422, "route_not_requested", "The activity does not request a route.")

    recorded_at = payload.recorded_at
    earliest = recorded_at - timedelta(hours=6)
    latest = recorded_at + timedelta(minutes=2)
    if any(point.t < earliest or point.t > latest for point in payload.route):
        raise ApiError(
            422,
            "route_out_of_window",
            "Route points must be within six hours before or two minutes after recording.",
        )


def _validate_scale(payload: EntrySubmitRequest, activity: Activity) -> None:
    """Verify the scale shown on the phone matches the activity and its value is in range."""
    if payload.value is None:
        raise ApiError(422, "value_required", "A scale entry needs the chosen value.")
    if payload.scale_shown is None:
        raise ApiError(422, "scale_shown_required", "A scale entry needs the scale as shown.")

    options = activity.options or {}
    if options.get("scale_type") is None:
        raise ApiError(409, "scale_not_configured", "The activity has no response scale.")
    invalid = ApiError(422, "scale_invalid", "The scale as shown does not match the activity.")
    if options["scale_type"] != payload.scale_shown.get("scale_type"):
        raise invalid
    scale_type = payload.scale_shown.get("scale_type")
    if scale_type not in SCALE_TYPES:
        raise invalid

    value = payload.value
    if scale_type == "slider":
        if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= 100:
            raise ApiError(422, "scale_value_out_of_range", "The slider value must be 0 to 100.")
        return

    points = payload.scale_shown.get("points")
    if not isinstance(points, int) or isinstance(points, bool) or not 2 <= points <= 11:
        raise invalid
    if options.get("points") is not None and points != options["points"]:
        raise invalid
    # 11-point numbers scale is 0..10 while everything else starts at 1, because surveys are weird.
    lowest = 0 if scale_type == "numbers" and points == 11 else 1
    highest = 10 if scale_type == "numbers" and points == 11 else points
    if not lowest <= value <= highest:
        raise ApiError(
            422,
            "scale_value_out_of_range",
            f"The value must be between {lowest} and {highest}.",
        )


def _validate_choice(payload: EntrySubmitRequest, activity: Activity) -> None:
    choice = payload.choice.strip() if payload.choice is not None else ""
    if not choice:
        raise ApiError(422, "choice_required", "A choice entry needs the chosen option.")
    if len(choice) > 80:
        raise ApiError(422, "choice_invalid", "The chosen option is not part of the activity.")
    choices = (activity.options or {}).get("choices")
    if isinstance(choices, list) and choice not in choices:
        raise ApiError(422, "choice_invalid", "The chosen option is not part of the activity.")
    payload.choice = choice


def _validate_location(payload: EntrySubmitRequest, activity: Activity) -> None:
    if (payload.latitude is None) != (payload.longitude is None):
        raise ApiError(422, "location_incomplete", "Both coordinates must be sent together.")
    if payload.latitude is not None and not activity.capture_location:
        raise ApiError(422, "location_not_requested", "The activity does not request location.")


def _study_timezone(session: Session, participant: Participant) -> ZoneInfo:
    study = session.get(Study, participant.study_id)
    try:
        return ZoneInfo(study.timezone if study is not None else "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def _plausible_recorded_at(recorded_at: datetime, now: datetime) -> datetime:
    """Clamp ``recorded_at`` to [now - 7 days, now] for daily cap checks."""
    value = recorded_at if recorded_at.tzinfo is not None else recorded_at.replace(tzinfo=UTC)
    if value > now:
        return now
    earliest = now - MAX_RECORDED_AGE
    if value < earliest:
        return earliest
    return value


def free_entries_used_today(
    session: Session,
    participant: Participant,
    activity: Activity,
    at: datetime,
) -> int:
    """Free entries of this activity in the local day of ``at`` (FR-13)."""
    timezone = _study_timezone(session, participant)
    local_day: date = at.astimezone(timezone).date()
    day_start = datetime.combine(local_day, time.min, tzinfo=timezone)
    day_end = day_start + timedelta(days=1)
    used = session.scalar(
        select(func.count())
        .select_from(Entry)
        .where(
            Entry.participant_id == participant.id,
            Entry.activity_id == activity.id,
            Entry.prompt_id.is_(None),
            Entry.recorded_at >= day_start,
            Entry.recorded_at < day_end,
        )
    )
    return used or 0


def _check_free_entry(
    session: Session,
    participant: Participant,
    activity: Activity,
    recorded_at: datetime,
    now: datetime,
) -> None:
    """Enforce the per-local-day free-entry cap while allowing older offline submissions."""
    if not activity.allow_free_entries:
        raise ApiError(403, "free_entries_not_allowed", "The activity does not allow free entries.")
    if activity.max_free_entries_per_day is None:
        return
    timezone = _study_timezone(session, participant)
    today_local = now.astimezone(timezone).date()
    clamped = _plausible_recorded_at(recorded_at, now)
    if clamped.astimezone(timezone).date() < today_local:
        # Late arrival from an earlier local day is never rejected for exceeding the cap (FR-57).
        return
    used = free_entries_used_today(session, participant, activity, clamped)
    if used >= activity.max_free_entries_per_day:
        raise ApiError(409, "free_entry_limit_reached", "The daily limit of free entries is used.")


def _validate_media(
    session: Session, participant: Participant, payload: EntrySubmitRequest
) -> list[MediaObject]:
    """Verify ownership, MIME compatibility, S3 presence, and drawing file constraints."""
    ids = payload.media_object_ids
    if len(set(ids)) != len(ids):
        raise ApiError(422, "duplicate_media_object", "A media file was sent twice.")
    if len(ids) > MAX_MEDIA_PER_ENTRY:
        raise ApiError(422, "too_many_media", "An entry carries too many media files.")

    rows = session.scalars(select(MediaObject).where(MediaObject.id.in_(ids))).all()
    by_id = {media.id: media for media in rows}
    if len(by_id) != len(ids):
        raise ApiError(409, "media_object_not_found", "A media object does not exist.")

    prefix = storage.upload_object_prefix(participant.id, payload.id)
    expected_prefix = MIME_PREFIX_BY_ENTRY_TYPE.get(payload.entry_type)
    for media_id in ids:
        media = by_id[media_id]
        if not media.object_key.startswith(prefix):
            raise ApiError(409, "media_object_not_found", "A media object does not belong here.")
        if media.entry_id is not None and media.entry_id != payload.id:
            raise ApiError(409, "media_object_attached", "A media object belongs to another entry.")
        if media.status == MediaStatus.FAILED:
            raise ApiError(409, "media_processing_failed", "The media file could not be processed.")
        if expected_prefix is None or (
            payload.entry_type != EntryType.DRAWING
            and not media.mime_type.startswith(expected_prefix)
        ):
            raise ApiError(
                422, "media_type_mismatch", "A media file does not match the entry type."
            )
        if not storage.object_exists(media.object_key):
            raise ApiError(409, "media_not_uploaded", "The media file has not been uploaded.")

    if payload.entry_type == EntryType.DRAWING:
        # Drawings carry a PNG plus an optional background photo, never two PNGs.
        mime_types = [by_id[media_id].mime_type.lower() for media_id in ids]
        if (
            len(mime_types) not in (1, 2)
            or mime_types.count("image/png") != 1
            or any(not mime_type.startswith("image/") for mime_type in mime_types)
        ):
            raise ApiError(
                422,
                "drawing_media_invalid",
                "A drawing needs one PNG and may include one additional image.",
            )
    return [by_id[media_id] for media_id in ids]
