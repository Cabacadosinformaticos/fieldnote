"""Read models for the researcher views: entries, timeline and adherence.

Every query that serves a researcher filters on ``participant.status``. A participant waiting for
approval, declined or with an erasure scheduled has no data in any researcher view, and the
participant with an erasure scheduled disappears at once (data model, design notes).
"""

import base64
import uuid
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import (
    Activity,
    Entry,
    EntryTag,
    MediaObject,
    Participant,
    ParticipantIdentity,
    Prompt,
    Study,
    StudyAnswer,
    StudyQuestion,
    Tag,
    UserAccount,
)
from app.models.enums import EntryType, MediaStatus, ParticipantStatus, PromptStatus
from app.security.audit import record
from app.services import outbox, storage

RESEARCHER_VISIBLE_STATUSES = (
    ParticipantStatus.ACTIVE,
    ParticipantStatus.WITHDRAWN,
    ParticipantStatus.REMOVED,
)

DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 200
# Same threshold as the dashboard's ``isLate`` (apps/dashboard/src/components/entries/entryMeta.ts).
LATE_THRESHOLD = timedelta(minutes=15)

ADHERENCE_STATES = ("answered", "expired", "sent_pending", "not_sent")

_SCALE_LABEL_KEYS = {
    "start": ("label_start", "start_label"),
    "middle": ("label_middle", "middle_label"),
    "end": ("label_end", "end_label"),
}


# ---------------------------------------------------------------------------------------------
# Cursors


def encode_cursor(recorded_at: datetime, entry_id: uuid.UUID) -> str:
    """Encode the (recorded_at, id) keyset pair for entries pagination."""
    raw = f"{recorded_at.isoformat()}|{entry_id}"
    return base64.urlsafe_b64encode(raw.encode("utf-8")).decode("ascii").rstrip("=")


def decode_cursor(value: str) -> tuple[datetime, uuid.UUID]:
    """Parse a pagination cursor or return 400 on malformed input."""
    try:
        padded = value + "=" * (-len(value) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
        timestamp, _, entry_id = raw.partition("|")
        return (_as_utc(datetime.fromisoformat(timestamp)), uuid.UUID(entry_id))
    except (ValueError, UnicodeDecodeError) as exc:
        raise ApiError(400, "invalid_cursor", "The cursor is invalid.") from exc


def _as_utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


# ---------------------------------------------------------------------------------------------
# Entries


def _visible_participant_clause(study_id: uuid.UUID):
    """Gate every researcher query to statuses whose data may be shown."""
    return and_(
        Participant.study_id == study_id,
        Participant.status.in_(RESEARCHER_VISIBLE_STATUSES),
    )


def _entry_statement(study_id: uuid.UUID):
    return (
        select(Entry, Participant.alias, Activity.title)
        .join(Participant, Participant.id == Entry.participant_id)
        .outerjoin(Activity, Activity.id == Entry.activity_id)
        .where(_visible_participant_clause(study_id))
    )


def _tags_by_entry(
    session: Session, entry_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[dict[str, object]]]:
    if not entry_ids:
        return {}
    rows = session.execute(
        select(EntryTag.entry_id, Tag.id, Tag.name)
        .join(Tag, Tag.id == EntryTag.tag_id)
        .where(EntryTag.entry_id.in_(entry_ids))
        .order_by(Tag.name)
    ).all()
    grouped: dict[uuid.UUID, list[dict[str, object]]] = defaultdict(list)
    for entry_id, tag_id, name in rows:
        grouped[entry_id].append({"id": tag_id, "name": name})
    return grouped


def _media_by_entry(
    session: Session, entry_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[MediaObject]]:
    if not entry_ids:
        return {}
    rows = session.scalars(
        select(MediaObject)
        .where(MediaObject.entry_id.in_(entry_ids))
        .order_by(MediaObject.created_at, MediaObject.id)
    ).all()
    grouped: dict[uuid.UUID, list[MediaObject]] = defaultdict(list)
    for media in rows:
        if media.entry_id is not None:
            grouped[media.entry_id].append(media)
    return grouped


def _entry_dict(
    entry: Entry,
    alias: str | None,
    activity_title: str | None,
    tags: list[dict[str, object]],
    media: list[MediaObject],
    *,
    prompt: Prompt | None = None,
    include_route: bool = False,
    urls: dict[uuid.UUID, tuple[str, datetime]] | None = None,
    thumbnail_urls: dict[uuid.UUID, tuple[str, datetime]] | None = None,
) -> dict[str, object]:
    """Assemble the API representation of an entry; omits heavy route points on list views."""
    urls = urls or {}
    thumbnail_urls = thumbnail_urls or {}
    return {
        "id": entry.id,
        "participant_id": entry.participant_id,
        "participant_alias": alias,
        "activity_id": entry.activity_id,
        "activity_title": activity_title,
        "prompt_id": entry.prompt_id,
        "prompt_plan_date": prompt.plan_date if prompt is not None else None,
        "prompt_occurrence": prompt.occurrence if prompt is not None else None,
        "prompt_scheduled_at": prompt.scheduled_at if prompt is not None else None,
        "prompt_sent_at": prompt.sent_at if prompt is not None else None,
        "prompt_shown_at": prompt.shown_at if prompt is not None else None,
        "prompt_opened_at": prompt.opened_at if prompt is not None else None,
        "entry_type": entry.entry_type,
        "body": entry.body,
        "value": entry.value,
        "scale_shown": entry.scale_shown,
        "choice": entry.choice,
        "latitude": entry.latitude,
        "longitude": entry.longitude,
        "weather": entry.weather,
        "from_gallery": entry.from_gallery,
        "captured_at": entry.captured_at,
        "route_point_count": len(entry.route) if entry.route is not None else None,
        "route": entry.route if include_route else None,
        "recorded_at": entry.recorded_at,
        "received_at": entry.received_at,
        "tags": tags,
        "media": [
            {
                "id": item.id,
                "mime_type": item.mime_type,
                "size_bytes": item.size_bytes,
                "status": item.status,
                "url": urls[item.id][0] if item.id in urls else None,
                "url_expires_at": urls[item.id][1] if item.id in urls else None,
                "thumbnail_url": (
                    thumbnail_urls[item.id][0] if item.id in thumbnail_urls else None
                ),
                "thumbnail_url_expires_at": (
                    thumbnail_urls[item.id][1] if item.id in thumbnail_urls else None
                ),
            }
            for item in media
        ],
    }


def entry_conditions(
    study_id: uuid.UUID,
    *,
    participant_id: uuid.UUID | None = None,
    activity_id: uuid.UUID | None = None,
    entry_type: EntryType | None = None,
    tag_id: uuid.UUID | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    q: str | None = None,
    free_only: bool = False,
    late_only: bool = False,
) -> list:
    """The WHERE clauses of the entries list, shared with the export of the current filter."""
    conditions = [_visible_participant_clause(study_id)]
    if participant_id is not None:
        conditions.append(Entry.participant_id == participant_id)
    if activity_id is not None:
        conditions.append(Entry.activity_id == activity_id)
    if tag_id is not None:
        conditions.append(
            Entry.id.in_(
                select(EntryTag.entry_id)
                .join(Tag, Tag.id == EntryTag.tag_id)
                .where(Tag.study_id == study_id, Tag.id == tag_id)
            )
        )
    if date_from is not None:
        conditions.append(Entry.recorded_at >= _as_utc(date_from))
    if date_to is not None:
        conditions.append(Entry.recorded_at <= _as_utc(date_to))
    if q is not None and q.strip():
        conditions.append(Entry.body.ilike(f"%{q.strip()}%"))
    if free_only:
        conditions.append(Entry.prompt_id.is_(None))
    if late_only:
        conditions.append(Entry.received_at > Entry.recorded_at + LATE_THRESHOLD)
    if entry_type is not None:
        conditions.append(Entry.entry_type == entry_type)
    return conditions


def _list_thumbnail_urls(
    media_by_entry: dict[uuid.UUID, list[MediaObject]], endpoint: str | None = None
) -> dict[uuid.UUID, tuple[str, datetime]]:
    """Sign one thumbnail URL for the first processed image or video of each entry."""
    thumbnail_urls: dict[uuid.UUID, tuple[str, datetime]] = {}
    for items in media_by_entry.values():
        for item in items:
            if item.status == MediaStatus.PROCESSED and item.mime_type.startswith(
                ("image/", "video/")
            ):
                # Presigning is local; skip per-file HEAD checks since the worker writes the
                # thumbnail alongside the processed file.
                thumbnail_urls[item.id] = storage.presign_get(
                    f"{item.object_key}{storage.THUMBNAIL_SUFFIX}", endpoint=endpoint
                )
                break
    return thumbnail_urls


def list_entries(
    session: Session,
    study_id: uuid.UUID,
    *,
    user: UserAccount | None = None,
    participant_id: uuid.UUID | None = None,
    activity_id: uuid.UUID | None = None,
    entry_type: EntryType | None = None,
    tag_id: uuid.UUID | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    q: str | None = None,
    free_only: bool = False,
    late_only: bool = False,
    cursor: str | None = None,
    limit: int = DEFAULT_PAGE_SIZE,
    endpoint: str | None = None,
) -> dict[str, object]:
    """Return a keyset-paginated slice of entries along with faceted filter counts.

    ``endpoint`` is the gateway the thumbnail URLs are signed for (default gateway when None).
    """
    limit = max(1, min(limit, MAX_PAGE_SIZE))

    # The type chips show how many entries of each type match every other filter, so the type
    # itself is applied after this snapshot. ``total`` counts the full filtered set and ignores
    # both the cursor and the page.
    type_conditions = entry_conditions(
        study_id,
        participant_id=participant_id,
        activity_id=activity_id,
        tag_id=tag_id,
        date_from=date_from,
        date_to=date_to,
        q=q,
        free_only=free_only,
        late_only=late_only,
    )
    conditions = list(type_conditions)
    if entry_type is not None:
        conditions.append(Entry.entry_type == entry_type)

    total = (
        session.scalar(
            select(func.count())
            .select_from(Entry)
            .join(Participant, Participant.id == Entry.participant_id)
            .where(*conditions)
        )
        or 0
    )

    type_totals: dict[EntryType, int] = dict.fromkeys(EntryType, 0)
    for kind, count in session.execute(
        select(Entry.entry_type, func.count())
        .select_from(Entry)
        .join(Participant, Participant.id == Entry.participant_id)
        .where(*type_conditions)
        .group_by(Entry.entry_type)
    ):
        type_totals[kind] = count

    # Counting free and late separately so ticking one filter chip doesn't wipe the other badge.
    flag_base_conditions = entry_conditions(
        study_id,
        participant_id=participant_id,
        activity_id=activity_id,
        entry_type=entry_type,
        tag_id=tag_id,
        date_from=date_from,
        date_to=date_to,
        q=q,
    )
    is_free = Entry.prompt_id.is_(None)
    is_late = Entry.received_at > Entry.recorded_at + LATE_THRESHOLD
    free_filter = [is_free, is_late] if late_only else [is_free]
    late_filter = [is_late, is_free] if free_only else [is_late]
    free_total, late_total = session.execute(
        select(
            func.count().filter(*free_filter),
            func.count().filter(*late_filter),
        )
        .select_from(Entry)
        .join(Participant, Participant.id == Entry.participant_id)
        .where(*flag_base_conditions)
    ).one()

    tagged_total = (
        session.scalar(
            select(func.count(func.distinct(Entry.id)))
            .select_from(Entry)
            .join(Participant, Participant.id == Entry.participant_id)
            .join(EntryTag, EntryTag.entry_id == Entry.id)
            .where(*conditions)
        )
        or 0
    )

    tag_totals: dict[uuid.UUID, int] = {}
    for key, count in session.execute(
        select(EntryTag.tag_id, func.count(func.distinct(Entry.id)))
        .select_from(Entry)
        .join(Participant, Participant.id == Entry.participant_id)
        .join(EntryTag, EntryTag.entry_id == Entry.id)
        .where(*conditions)
        .group_by(EntryTag.tag_id)
    ):
        tag_totals[key] = count

    statement = _entry_statement(study_id).where(*conditions)
    if cursor is not None:
        cursor_at, cursor_id = decode_cursor(cursor)
        statement = statement.where(
            or_(
                Entry.recorded_at < cursor_at,
                and_(Entry.recorded_at == cursor_at, Entry.id < cursor_id),
            )
        )

    statement = statement.order_by(Entry.recorded_at.desc(), Entry.id.desc()).limit(limit + 1)
    rows = session.execute(statement).all()
    has_more = len(rows) > limit
    rows = rows[:limit]

    entry_ids = [row[0].id for row in rows]
    tags = _tags_by_entry(session, entry_ids)
    media = _media_by_entry(session, entry_ids)
    prompt_ids = [row[0].prompt_id for row in rows if row[0].prompt_id is not None]
    prompts = (
        {
            prompt.id: prompt
            for prompt in session.scalars(select(Prompt).where(Prompt.id.in_(prompt_ids)))
        }
        if prompt_ids
        else {}
    )
    thumbnail_urls = _list_thumbnail_urls(media, endpoint)

    items = [
        _entry_dict(
            entry,
            alias,
            activity_title,
            tags.get(entry.id, []),
            media.get(entry.id, []),
            prompt=prompts.get(entry.prompt_id),
            thumbnail_urls=thumbnail_urls,
        )
        for entry, alias, activity_title in rows
    ]
    if thumbnail_urls:
        # Yes, this logs one audit row per page load if thumbnails are present.
        record(
            session,
            user,
            "thumbnail_urls_issued",
            target=str(study_id),
            details={"count": len(thumbnail_urls)},
        )
        session.commit()
    next_cursor = None
    if has_more and rows:
        last = rows[-1][0]
        next_cursor = encode_cursor(last.recorded_at, last.id)
    return {
        "items": items,
        "next_cursor": next_cursor,
        "total": total,
        "type_totals": type_totals,
        "tag_totals": tag_totals,
        "tagged_total": tagged_total,
        "free_total": free_total or 0,
        "late_total": late_total or 0,
    }


def get_entry(
    session: Session,
    study_id: uuid.UUID,
    entry_id: uuid.UUID,
    user: UserAccount,
    *,
    endpoint: str | None = None,
) -> dict[str, object]:
    """Fetch a single entry with presigned media URLs and audit sensitive accesses."""
    row = session.execute(_entry_statement(study_id).where(Entry.id == entry_id)).one_or_none()
    if row is None:
        raise ApiError(404, "not_found", "The entry was not found.")

    entry, alias, activity_title = row
    prompt = session.get(Prompt, entry.prompt_id) if entry.prompt_id is not None else None
    tags = _tags_by_entry(session, [entry.id])
    media = _media_by_entry(session, [entry.id])

    urls: dict[uuid.UUID, tuple[str, datetime]] = {}
    thumbnail_urls: dict[uuid.UUID, tuple[str, datetime]] = {}
    for item in media.get(entry.id, []):
        if item.status != MediaStatus.PROCESSED:
            # Until processing succeeds the original is not offered for download or export
            # (security.md, Media files).
            continue
        url, expires_at = storage.presign_get(item.object_key, endpoint=endpoint)
        urls[item.id] = (url, expires_at)
        thumbnail_key = f"{item.object_key}{storage.THUMBNAIL_SUFFIX}"
        # Presigning is local; processed thumbnails are written alongside the original.
        thumbnail_urls[item.id] = storage.presign_get(thumbnail_key, endpoint=endpoint)

    audited = False
    if urls:
        # One audit row per detail request instead of spamming one row per file.
        record(
            session,
            user,
            "media_urls_issued",
            target=str(entry.id),
            details={"study_id": str(study_id), "count": len(urls)},
        )
        audited = True
    if entry.latitude is not None and entry.longitude is not None:
        record(
            session,
            user,
            "entry_location_read",
            target=str(entry.id),
            details={"study_id": str(study_id)},
        )
        audited = True
    if entry.route:
        record(
            session,
            user,
            "entry_route_read",
            target=str(entry.id),
            details={"study_id": str(study_id)},
        )
        audited = True
    if audited:
        session.commit()

    return _entry_dict(
        entry,
        alias,
        activity_title,
        tags.get(entry.id, []),
        media.get(entry.id, []),
        prompt=prompt,
        include_route=True,
        urls=urls,
        thumbnail_urls=thumbnail_urls,
    )


def retry_media(
    session: Session,
    study_id: uuid.UUID,
    entry_id: uuid.UUID,
    user: UserAccount,
) -> dict[str, object]:
    """Re-publish the processing event of the failed media of one entry (FR-42 retry)."""
    row = session.execute(_entry_statement(study_id).where(Entry.id == entry_id)).one_or_none()
    if row is None:
        raise ApiError(404, "not_found", "The entry was not found.")
    entry = row[0]
    failed = [
        item
        for item in _media_by_entry(session, [entry.id]).get(entry.id, [])
        if item.status == MediaStatus.FAILED
    ]
    for item in failed:
        item.status = MediaStatus.UPLOADED
        outbox.enqueue_media_process(session, item)
    record(
        session,
        user,
        "media_retry_requested",
        target=str(entry.id),
        details={
            "study_id": str(study_id),
            "media_object_ids": [str(item.id) for item in failed],
        },
    )
    session.commit()
    return {"entry_id": entry.id, "media_ids": [item.id for item in failed]}


def set_entry_tags(
    session: Session,
    study_id: uuid.UUID,
    entry_id: uuid.UUID,
    tag_ids: list[uuid.UUID],
    user: UserAccount,
) -> dict[str, object]:
    """Replace the tags of one entry, as FR-37 allows attaching and detaching."""
    row = session.execute(_entry_statement(study_id).where(Entry.id == entry_id)).one_or_none()
    if row is None:
        raise ApiError(404, "not_found", "The entry was not found.")
    entry = row[0]

    unique_ids = list(dict.fromkeys(tag_ids))
    tags = (
        list(
            session.scalars(
                select(Tag).where(Tag.study_id == study_id, Tag.id.in_(unique_ids))
            ).all()
        )
        if unique_ids
        else []
    )
    if len(tags) != len(unique_ids):
        raise ApiError(404, "tag_not_found", "A tag does not exist in this study.")

    session.execute(delete(EntryTag).where(EntryTag.entry_id == entry.id))
    session.add_all(EntryTag(entry_id=entry.id, tag_id=tag.id) for tag in tags)
    record(
        session,
        user,
        "entry_tags_changed",
        target=str(entry.id),
        details={
            "study_id": str(study_id),
            "tag_ids": sorted(str(tag.id) for tag in tags),
        },
    )
    session.commit()

    ordered = sorted(tags, key=lambda tag: (tag.name, str(tag.id)))
    return {
        "entry_id": entry.id,
        "tags": [{"id": tag.id, "name": tag.name} for tag in ordered],
    }


# ---------------------------------------------------------------------------------------------
# Timeline


def _timeline_entry(entry: Entry, tag_ids: list[uuid.UUID], media_count: int) -> dict[str, object]:
    return {
        "id": entry.id,
        "participant_id": entry.participant_id,
        "activity_id": entry.activity_id,
        "prompt_id": entry.prompt_id,
        "entry_type": entry.entry_type,
        "recorded_at": entry.recorded_at,
        "tag_ids": tag_ids,
        "media_count": media_count,
    }


def timeline(
    session: Session,
    study_id: uuid.UUID,
    *,
    participant_id: uuid.UUID | None = None,
    activity_id: uuid.UUID | None = None,
    entry_type: EntryType | None = None,
    tag_id: uuid.UUID | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
    zoom: str = "day",
) -> dict[str, object]:
    """Build per-participant lanes of entries and expired-prompt markers over a time window."""
    end = _as_utc(end) if end is not None else datetime.now(UTC)
    start = _as_utc(start) if start is not None else end - timedelta(days=7)
    if start >= end:
        raise ApiError(400, "invalid_range", "The start of the timeline must be before the end.")

    participant_statement = (
        select(Participant)
        .where(_visible_participant_clause(study_id))
        .order_by(Participant.alias, Participant.id)
    )
    if participant_id is not None:
        participant_statement = participant_statement.where(Participant.id == participant_id)
    participants = session.scalars(participant_statement).all()
    lanes = {
        item.id: {"participant_id": item.id, "alias": item.alias, "entries": [], "markers": []}
        for item in participants
    }

    entry_statement = _entry_statement(study_id).where(
        Entry.recorded_at >= start, Entry.recorded_at <= end
    )
    if participant_id is not None:
        entry_statement = entry_statement.where(Entry.participant_id == participant_id)
    if activity_id is not None:
        entry_statement = entry_statement.where(Entry.activity_id == activity_id)
    if entry_type is not None:
        entry_statement = entry_statement.where(Entry.entry_type == entry_type)
    if tag_id is not None:
        entry_statement = entry_statement.where(
            Entry.id.in_(
                select(EntryTag.entry_id)
                .join(Tag, Tag.id == EntryTag.tag_id)
                .where(Tag.study_id == study_id, Tag.id == tag_id)
            )
        )
    entry_rows = session.execute(entry_statement.order_by(Entry.recorded_at, Entry.id)).all()

    entry_ids = [row[0].id for row in entry_rows]
    tag_rows = _tags_by_entry(session, entry_ids)
    media_rows = _media_by_entry(session, entry_ids)
    for entry, _alias, _title in entry_rows:
        lane = lanes.get(entry.participant_id)
        if lane is None:
            continue
        lane["entries"].append(
            _timeline_entry(
                entry,
                [tag["id"] for tag in tag_rows.get(entry.id, [])],
                len(media_rows.get(entry.id, [])),
            )
        )

    # A request missed or expired is a hollow marker in the lane of its participant (FR-113).
    prompt_statement = select(Prompt).where(
        Prompt.participant_id.in_(list(lanes)),
        Prompt.status == PromptStatus.EXPIRED,
    )
    if participant_id is not None:
        prompt_statement = prompt_statement.where(Prompt.participant_id == participant_id)
    if activity_id is not None:
        prompt_statement = prompt_statement.where(Prompt.activity_id == activity_id)
    for prompt in session.scalars(prompt_statement.order_by(Prompt.plan_date, Prompt.occurrence)):
        lane = lanes.get(prompt.participant_id)
        if lane is None:
            continue
        placed_at = prompt.scheduled_at or prompt.sent_at
        if placed_at is not None and not (start <= _as_utc(placed_at) <= end):
            continue
        lane["markers"].append(
            {
                "prompt_id": prompt.id,
                "activity_id": prompt.activity_id,
                "status": prompt.status,
                "scheduled_at": prompt.scheduled_at,
                "sent_at": prompt.sent_at,
                "hollow": True,
            }
        )

    return {
        "zoom": zoom,
        "start": start,
        "end": end,
        "lanes": list(lanes.values()),
    }


# ---------------------------------------------------------------------------------------------
# Adherence


def _study_days(study: Study, prompts: list[Prompt]) -> list[date]:
    """Return the inclusive date axis for the adherence grid, falling back to prompt dates."""
    if study.starts_on is not None and study.ends_on is not None:
        days = []
        current = study.starts_on
        while current <= study.ends_on:
            days.append(current)
            current += timedelta(days=1)
        return days
    dates = sorted({prompt.plan_date for prompt in prompts})
    if dates:
        days = []
        current = dates[0]
        while current <= dates[-1]:
            days.append(current)
            current += timedelta(days=1)
        return days
    return []


def _cell_state(prompts: list[Prompt]) -> str:
    """Pick the highest-priority status when multiple prompts share a (day, occurrence) cell."""
    statuses = {prompt.status for prompt in prompts}
    if PromptStatus.ANSWERED in statuses:
        return "answered"
    if PromptStatus.SENT in statuses:
        return "sent_pending"
    if PromptStatus.EXPIRED in statuses:
        return "expired"
    return "not_sent"


def adherence(
    session: Session, study_id: uuid.UUID, participant_id: uuid.UUID
) -> dict[str, object]:
    """Compute the day-by-occurrence adherence matrix and summary rate for one participant."""
    participant = session.get(Participant, participant_id)
    if (
        participant is None
        or participant.study_id != study_id
        or participant.status not in RESEARCHER_VISIBLE_STATUSES
    ):
        raise ApiError(404, "not_found", "The participant was not found.")

    study = session.get(Study, study_id)
    prompts = list(
        session.scalars(
            select(Prompt)
            .where(
                Prompt.participant_id == participant_id,
                Prompt.status != PromptStatus.UNPLANNED,
            )
            .order_by(Prompt.plan_date, Prompt.occurrence)
        ).all()
    )
    days = _study_days(study, prompts)
    slots = sorted({prompt.occurrence for prompt in prompts})

    entries = session.scalars(
        select(Entry).where(
            Entry.participant_id == participant_id,
            Entry.prompt_id.is_(None),
        )
    ).all()
    try:
        timezone = ZoneInfo(study.timezone)
    except ZoneInfoNotFoundError:
        timezone = UTC
    free_by_day: dict[date, int] = defaultdict(int)
    for entry in entries:
        free_by_day[_as_utc(entry.recorded_at).astimezone(timezone).date()] += 1

    by_day_slot: dict[tuple[date, int], list[Prompt]] = defaultdict(list)
    for prompt in prompts:
        by_day_slot[(prompt.plan_date, prompt.occurrence)].append(prompt)

    day_rows = []
    for day in days:
        cells = []
        for slot in slots:
            cell_prompts = by_day_slot.get((day, slot), [])
            if not cell_prompts:
                continue
            cells.append(
                {
                    "occurrence": slot,
                    "state": _cell_state(cell_prompts),
                    "prompts": [
                        {
                            "prompt_id": prompt.id,
                            "activity_id": prompt.activity_id,
                            "status": prompt.status,
                            "scheduled_at": prompt.scheduled_at,
                            "sent_at": prompt.sent_at,
                            "shown_at": prompt.shown_at,
                            "opened_at": prompt.opened_at,
                        }
                        for prompt in cell_prompts
                    ],
                }
            )
        day_rows.append({"date": day, "cells": cells, "free_entries": free_by_day.get(day, 0)})

    answered = sum(1 for prompt in prompts if prompt.status == PromptStatus.ANSWERED)
    expired = sum(1 for prompt in prompts if prompt.status == PromptStatus.EXPIRED)
    sent_pending = sum(1 for prompt in prompts if prompt.status == PromptStatus.SENT)
    not_sent = sum(1 for prompt in prompts if prompt.status == PromptStatus.PLANNED)
    # Exclude still-planned future prompts from the denominator so adherence isn't artificially low.
    denominator = answered + expired + sent_pending
    percentage = round(answered * 100 / denominator, 1) if denominator else 0.0

    return {
        "participant": {"id": participant.id, "alias": participant.alias},
        "days": day_rows,
        "slots": slots,
        "states": list(ADHERENCE_STATES),
        "summary": {
            "answered": answered,
            "expired": expired,
            "sent_pending": sent_pending,
            "not_sent": not_sent,
            "denominator": denominator,
            "percentage": percentage,
        },
    }


# ---------------------------------------------------------------------------------------------
# Export helpers shared with services/export.py


def scale_labels(scale_shown: dict[str, object] | None) -> dict[str, str]:
    """Return the label texts of a stored scale copy, tolerating the key spellings in use."""
    if not scale_shown:
        return {"start": "", "middle": "", "end": ""}
    labels = scale_shown.get("labels")
    if isinstance(labels, list):
        texts = [str(item) for item in labels]
        return {
            "start": texts[0] if texts else "",
            "middle": texts[1] if len(texts) > 2 else "",
            "end": texts[-1] if len(texts) > 1 else "",
        }
    return {
        name: next(
            (str(scale_shown[key]) for key in keys if scale_shown.get(key) is not None),
            "",
        )
        for name, keys in _SCALE_LABEL_KEYS.items()
    }


def identity_rows(
    session: Session, participant_ids: list[uuid.UUID]
) -> dict[uuid.UUID, dict[str, str]]:
    if not participant_ids:
        return {}
    rows = session.scalars(
        select(ParticipantIdentity).where(ParticipantIdentity.participant_id.in_(participant_ids))
    ).all()
    return {row.participant_id: {"name": row.name or "", "email": row.email or ""} for row in rows}


def study_answer_rows(
    session: Session, study_id: uuid.UUID
) -> list[tuple[StudyAnswer, str | None, StudyQuestion | None]]:
    rows = session.execute(
        select(StudyAnswer, Participant.alias, StudyQuestion)
        .join(Participant, Participant.id == StudyAnswer.participant_id)
        .outerjoin(StudyQuestion, StudyQuestion.id == StudyAnswer.question_id)
        .where(_visible_participant_clause(study_id))
        .order_by(Participant.alias, StudyAnswer.answered_at, StudyAnswer.id)
    ).all()
    return [(answer, alias, question) for answer, alias, question in rows]
