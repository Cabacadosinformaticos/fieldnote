"""Owner-scoped field notebook operations and media lifecycle.

Called by the field_notes router for a researcher's own notes; reuses the MediaObject table and
outbox pipeline from entry uploads so thumbnails and processing work the same way.
"""

import logging
import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import FieldNote, FieldNoteMedia, MediaObject, UserAccount
from app.models.enums import MediaStatus
from app.schemas.field_notes import (
    FieldNoteCreate,
    FieldNoteListResponse,
    FieldNoteMediaOut,
    FieldNoteOut,
    FieldNoteUpdate,
    FieldNoteUploadRequest,
    FieldNoteUploadResponse,
)
from app.security.audit import record
from app.services import entries_upload, outbox, storage

logger = logging.getLogger(__name__)
MAX_MEDIA_PER_NOTE = 10
MEDIA_ERROR_MESSAGE = (
    "The file type must be an image, audio or video type the platform accepts."
)
MEDIA_TOO_LARGE_MESSAGE = "The file is larger than the activity allows."


def list_notes(
    session: Session,
    owner: UserAccount,
    *,
    q: str | None,
    date_from: date | None,
    date_to: date | None,
    limit: int,
    offset: int,
    endpoint: str | None = None,
) -> FieldNoteListResponse:
    """Return one owner's notes, newest first, with optional text and UTC-day filters."""
    conditions = [FieldNote.owner_user_id == owner.id]
    if q:
        # Escape LIKE wildcards so a literal "%" or "_" in the search box matches itself.
        escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        conditions.append(
            FieldNote.title.ilike(pattern, escape="\\")
            | FieldNote.body.ilike(pattern, escape="\\")
        )
    if date_from is not None:
        conditions.append(
            FieldNote.taken_at >= datetime.combine(date_from, time.min, tzinfo=UTC)
        )
    if date_to is not None:
        # Upper bound is exclusive at next-day 00:00 UTC so the whole date_to day is included.
        conditions.append(
            FieldNote.taken_at < datetime.combine(date_to + timedelta(days=1), time.min, tzinfo=UTC)
        )

    total = session.scalar(select(func.count()).select_from(FieldNote).where(*conditions)) or 0
    notes = session.scalars(
        select(FieldNote)
        .where(*conditions)
        .order_by(FieldNote.taken_at.desc(), FieldNote.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return FieldNoteListResponse(
        items=[_note_out(session, note, endpoint) for note in notes], total=total
    )


def get_note(
    session: Session, owner: UserAccount, note_id: uuid.UUID, endpoint: str | None = None
) -> FieldNoteOut:
    """Fetch a note only when it belongs to the authenticated user."""
    return _note_out(session, _owned_note(session, owner, note_id), endpoint)


def create_note(
    session: Session,
    owner: UserAccount,
    payload: FieldNoteCreate,
    endpoint: str | None = None,
) -> tuple[FieldNoteOut, bool]:
    """Create a note and attach its already-uploaded media in the same transaction."""
    # Client picks the UUID offline/upfront so retries with the same payload stay idempotent.
    existing = session.get(FieldNote, payload.id)
    if existing is not None:
        if existing.owner_user_id != owner.id:
            raise _conflict()
        return _note_out(session, existing, endpoint), False

    media_rows = _validate_media(session, owner, payload.id, payload.media_object_ids)
    inserted_id = session.execute(
        pg_insert(FieldNote)
        .values(
            id=payload.id,
            owner_user_id=owner.id,
            title=payload.title,
            body=payload.body,
            taken_at=payload.taken_at,
            latitude=payload.latitude,
            longitude=payload.longitude,
        )
        .on_conflict_do_nothing(index_elements=[FieldNote.id])
        .returning(FieldNote.id)
    ).scalar_one_or_none()
    if inserted_id is None:
        # Two simultaneous creates with the same id raced; drop cached state and read the winner.
        session.expire_all()
        existing = session.get(FieldNote, payload.id)
        if existing is None or existing.owner_user_id != owner.id:
            raise _conflict()
        return _note_out(session, existing, endpoint), False

    note = session.get(FieldNote, payload.id)
    if note is None:
        raise RuntimeError("The inserted field note could not be loaded.")
    _replace_media(session, note, media_rows, enqueue_all=True)
    record(
        session,
        owner,
        "field_note_created",
        target=str(note.id),
        details={"media_count": len(media_rows), "has_location": note.latitude is not None},
    )
    session.commit()
    return _note_out(session, note, endpoint), True


def update_note(
    session: Session,
    owner: UserAccount,
    note_id: uuid.UUID,
    payload: FieldNoteUpdate,
    endpoint: str | None = None,
) -> FieldNoteOut:
    """Apply provided fields and replace the ordered media list when included."""
    note = _owned_note(session, owner, note_id)
    changes = payload.model_dump(exclude_unset=True)
    if changes.get("id") is not None and changes["id"] != note_id:
        raise ApiError(422, "field_note_id_mismatch", "The note id cannot be changed.")
    changes.pop("id", None)
    if ("latitude" in changes) != ("longitude" in changes):
        raise ApiError(422, "location_incomplete", "Both coordinates must be sent together.")

    # Distinguish "omitted" (keep current media) from "explicit []" (clear) and "null" (error).
    media_ids = changes.pop("media_object_ids", None)
    if "media_object_ids" in payload.model_fields_set:
        if media_ids is None:
            raise ApiError(422, "media_list_required", "The media list must be an array.")
        media_rows = _validate_media(session, owner, note.id, media_ids)
        _replace_media(session, note, media_rows)

    for field in ("title", "body", "taken_at"):
        if field in changes and changes[field] is None:
            raise ApiError(422, "field_note_value_required", f"The {field} cannot be empty.")
    # Coordinates are the only nullable fields in a PATCH: sending both as null clears the pin.
    if (
        "latitude" in changes
        and "longitude" in changes
        and changes["latitude"] is None
        and changes["longitude"] is None
    ):
        note.latitude = None
        note.longitude = None
    for field in ("title", "body", "taken_at", "latitude", "longitude"):
        value = changes.get(field)
        if field in changes and value is not None:
            setattr(note, field, value)
    note.updated_at = datetime.now(UTC)
    record(
        session,
        owner,
        "field_note_updated",
        target=str(note.id),
        details={
            "changed_fields": sorted(changes.keys())
            + (["media_object_ids"] if "media_object_ids" in payload.model_fields_set else [])
        },
    )
    session.commit()
    return _note_out(session, note, endpoint)


def delete_note(session: Session, owner: UserAccount, note_id: uuid.UUID) -> None:
    """Delete the note and database media rows even if an object-store delete fails."""
    note = _owned_note(session, owner, note_id)
    links = session.scalars(
        select(FieldNoteMedia).where(FieldNoteMedia.field_note_id == note.id)
    ).all()
    media_rows = [
        media
        for link in links
        if (media := session.get(MediaObject, link.media_object_id)) is not None
    ]
    for media in media_rows:
        try:
            # se falhar no S3 seguimos na mesma para não deixar a nota presa na BD
            storage.delete_object(media.object_key)
        except Exception:
            logger.exception(
                "cannot delete field note media object %s; deleting its database row anyway",
                media.id,
            )
    record(
        session,
        owner,
        "field_note_deleted",
        target=str(note.id),
        details={"media_count": len(media_rows)},
    )
    session.execute(delete(FieldNoteMedia).where(FieldNoteMedia.field_note_id == note.id))
    for media in media_rows:
        session.delete(media)
    session.delete(note)
    session.commit()


def stage_media_upload(
    session: Session,
    *,
    object_key_builder: Callable[[uuid.UUID], str],
    mime_type: str,
    size_bytes: int,
    sha256: str,
    endpoint: str,
    allow_video: bool,
) -> tuple[MediaObject, str, datetime]:
    """Validate MIME/size limits, stage a PENDING MediaObject row, and return a presigned PUT."""
    normalized_mime = mime_type.strip().lower()
    max_bytes = entries_upload.MEDIA_LIMITS.get(normalized_mime)
    prefixes = ("image/", "audio/", "video/") if allow_video else ("image/", "audio/")
    if max_bytes is None or not normalized_mime.startswith(prefixes):
        raise ApiError(422, "unsupported_media_type", MEDIA_ERROR_MESSAGE)
    if size_bytes > max_bytes:
        raise ApiError(422, "media_too_large", MEDIA_TOO_LARGE_MESSAGE)

    media_id = uuid.uuid4()
    key = object_key_builder(media_id)
    upload_url, expires_at = storage.presign_put(
        key, normalized_mime, size_bytes, endpoint=endpoint
    )
    media = MediaObject(
        id=media_id,
        entry_id=None,
        object_key=key,
        mime_type=normalized_mime,
        size_bytes=size_bytes,
        sha256=sha256.lower(),
        status=MediaStatus.PENDING,
    )
    session.add(media)
    return media, upload_url, expires_at


def delete_removed_media_objects(session: Session, removed_ids: set[uuid.UUID]) -> None:
    """Delete unlinked MediaObject rows and best-effort remove their objects from S3."""
    for media_id in removed_ids:
        media = session.get(MediaObject, media_id)
        if media is not None:
            try:
                storage.delete_object(media.object_key)
            except Exception:
                logger.exception(
                    "cannot delete removed field note media object %s; removing its database row",
                    media.id,
                )
            session.delete(media)


def mark_media_uploaded_and_enqueue(session: Session, media: MediaObject) -> None:
    """Flip a pending media row to UPLOADED and enqueue media worker processing."""
    session.execute(
        update(MediaObject)
        .where(MediaObject.id == media.id)
        .values(status=MediaStatus.UPLOADED)
    )
    media.status = MediaStatus.UPLOADED
    outbox.enqueue_media_process(session, media)


def presign_media_urls(
    media: MediaObject, endpoint: str | None = None
) -> tuple[str | None, datetime | None, str | None]:
    """Return presigned GET and thumbnail URLs once the media worker finishes processing."""
    if media.status != MediaStatus.PROCESSED:
        return None, None, None
    url, expires_at = storage.presign_get(media.object_key, endpoint=endpoint)
    thumbnail_url, _ = storage.presign_get(
        media.object_key + storage.THUMBNAIL_SUFFIX, endpoint=endpoint
    )
    return url, expires_at, thumbnail_url


def request_upload(
    session: Session,
    owner: UserAccount,
    payload: FieldNoteUploadRequest,
    endpoint: str | None = None,
) -> FieldNoteUploadResponse:
    """Create a pending media row and sign its upload against the dashboard gateway.

    ``endpoint`` is the dashboard gateway the request came through; None means the default one.
    """
    media, upload_url, expires_at = stage_media_upload(
        session,
        object_key_builder=lambda media_id: storage.field_note_object_key(
            owner.id, payload.note_id, media_id
        ),
        mime_type=payload.mime_type,
        size_bytes=payload.size_bytes,
        sha256=payload.sha256,
        endpoint=endpoint or storage.dashboard_endpoint(),
        # Field notes only take images and audio, even though the shared error text mentions video.
        allow_video=False,
    )
    session.commit()
    return FieldNoteUploadResponse(
        media_object_id=media.id,
        upload_url=upload_url,
        method="PUT",
        headers={"Content-Type": media.mime_type, "Content-Length": str(media.size_bytes)},
        expires_at=expires_at,
    )


def _owned_note(session: Session, owner: UserAccount, note_id: uuid.UUID) -> FieldNote:
    # Return 404 for another user's note too so callers cannot probe note UUIDs.
    note = session.get(FieldNote, note_id)
    if note is None or note.owner_user_id != owner.id:
        raise ApiError(404, "field_note_not_found", "The field note does not exist.")
    return note


def _conflict() -> ApiError:
    return ApiError(409, "field_note_conflict", "A field note with this id already exists.")


def _validate_media(
    session: Session,
    owner: UserAccount,
    note_id: uuid.UUID,
    media_ids: list[uuid.UUID],
) -> list[MediaObject]:
    """Verify every media id belongs to this owner/note and has actually landed in S3."""
    if len(media_ids) > MAX_MEDIA_PER_NOTE:
        raise ApiError(422, "too_many_media", "A field note can have at most 10 media files.")
    if len(set(media_ids)) != len(media_ids):
        raise ApiError(422, "duplicate_media_object", "A media file was sent twice.")
    rows = session.scalars(select(MediaObject).where(MediaObject.id.in_(media_ids))).all()
    by_id = {media.id: media for media in rows}
    if len(by_id) != len(media_ids):
        raise ApiError(409, "media_object_not_found", "A media object does not exist.")

    prefix = storage.field_note_object_prefix(owner.id, note_id)
    # Catch media already attached to another note (e.g. forged reuse of an older upload id).
    linked_elsewhere = set(
        session.scalars(
            select(FieldNoteMedia.media_object_id).where(
                FieldNoteMedia.media_object_id.in_(media_ids),
                FieldNoteMedia.field_note_id != note_id,
            )
        )
    )
    result: list[MediaObject] = []
    for media_id in media_ids:
        media = by_id[media_id]
        if not media.object_key.startswith(prefix) or media.entry_id is not None:
            raise ApiError(409, "media_object_not_found", "A media object does not belong here.")
        if media_id in linked_elsewhere:
            raise ApiError(409, "media_object_attached", "A media object belongs to another note.")
        if not media.mime_type.startswith(("image/", "audio/")):
            raise ApiError(422, "unsupported_media_type", MEDIA_ERROR_MESSAGE)
        if media.status == MediaStatus.FAILED:
            raise ApiError(409, "media_processing_failed", "The media file could not be processed.")
        if not storage.object_exists(media.object_key):
            raise ApiError(409, "media_not_uploaded", "The media file has not been uploaded.")
        result.append(media)
    return result


def _replace_media(
    session: Session,
    note: FieldNote,
    media_rows: list[MediaObject],
    *,
    enqueue_all: bool = False,
) -> None:
    """Keep the supplied order and remove omitted links, media rows and stored objects."""
    requested_ids = [media.id for media in media_rows]
    existing_links = session.scalars(
        select(FieldNoteMedia).where(FieldNoteMedia.field_note_id == note.id)
    ).all()
    existing_ids = {link.media_object_id for link in existing_links}
    removed_ids = existing_ids - set(requested_ids)
    delete_removed_media_objects(session, removed_ids)
    session.execute(delete(FieldNoteMedia).where(FieldNoteMedia.field_note_id == note.id))
    for position, media in enumerate(media_rows):
        session.add(
            FieldNoteMedia(field_note_id=note.id, media_object_id=media.id, position=position)
        )
        # On updates we only re-enqueue newly attached media so untouched files are not reprocessed.
        if enqueue_all or media.id not in existing_ids:
            mark_media_uploaded_and_enqueue(session, media)


def _note_out(session: Session, note: FieldNote, endpoint: str | None = None) -> FieldNoteOut:
    """Serialize a field note with its media ordered by position."""
    links = session.scalars(
        select(FieldNoteMedia)
        .where(FieldNoteMedia.field_note_id == note.id)
        .order_by(FieldNoteMedia.position)
    ).all()
    return FieldNoteOut(
        id=note.id,
        owner_user_id=note.owner_user_id,
        title=note.title,
        body=note.body,
        taken_at=note.taken_at,
        latitude=note.latitude,
        longitude=note.longitude,
        media=[
            _media_out(media, endpoint)
            for link in links
            if (media := session.get(MediaObject, link.media_object_id)) is not None
        ],
        created_at=note.created_at,
        updated_at=note.updated_at,
    )


def _media_out(media: MediaObject, endpoint: str | None = None) -> FieldNoteMediaOut:
    """Expose presigned read URLs only after the media worker finishes processing."""
    url, expires_at, thumbnail_url = presign_media_urls(media, endpoint=endpoint)
    return FieldNoteMediaOut(
        id=media.id,
        mime_type=media.mime_type,
        size_bytes=media.size_bytes,
        status=media.status,
        url=url,
        url_expires_at=expires_at,
        thumbnail_url=thumbnail_url,
    )
