"""Shared team diary service: default tabs, CRUD with optimistic concurrency, sync and export."""

import csv
import io
import json
import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import (
    DiaryNote,
    DiaryNoteMedia,
    DiaryTab,
    MediaObject,
    Study,
    StudyMember,
    UserAccount,
)
from app.models.enums import MediaStatus, StudyKind, StudyRole
from app.schemas.diary import (
    DiaryChangesOut,
    DiaryExportNoteOut,
    DiaryExportOut,
    DiaryMark,
    DiaryMediaOut,
    DiaryMemberOut,
    DiaryNoteOut,
    DiaryNoteWrite,
    DiaryOut,
    DiaryTabOut,
    DiaryTabWrite,
    DiaryUploadRequest,
    DiaryUploadResponse,
)
from app.security.audit import record
from app.services import entries_upload, field_notes, storage
from app.services.studies import ensure_kind, ensure_writable, get_study

DEFAULT_TAB_NAME = "Notas"
MAX_MEDIA_PER_DIARY_NOTE = 20
SYNC_CURSOR_OVERLAP = timedelta(seconds=120)
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


class DiaryConflictError(ApiError):
    """Optimistic concurrency 409 carrying the current server row in ``error.details``."""

    def __init__(self, current: DiaryTabOut | DiaryNoteOut) -> None:
        super().__init__(409, "diary_conflict", "The diary item was modified concurrently.")
        self.details = {"current": current.model_dump(mode="json")}


def display_name(user: UserAccount) -> str:
    """Resolve a stable non-empty display name for a researcher account."""
    cleaned = (user.name or "").strip()
    return cleaned or user.email


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _user_names(session: Session, user_ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not user_ids:
        return {}
    rows = session.execute(
        select(UserAccount.id, UserAccount.name, UserAccount.email).where(
            UserAccount.id.in_(user_ids)
        )
    ).all()
    return {
        user_id: ((name or "").strip() or email) for user_id, name, email in rows
    }


def study_members_list(session: Session, study_id: uuid.UUID) -> list[DiaryMemberOut]:
    """Return all researchers currently belonging to the study, sorted by display name."""
    rows = session.execute(
        select(UserAccount)
        .join(StudyMember, StudyMember.user_id == UserAccount.id)
        .where(StudyMember.study_id == study_id)
    ).scalars().all()
    members = [DiaryMemberOut(user_id=user.id, name=display_name(user)) for user in rows]
    members.sort(key=lambda item: (item.name.lower(), str(item.user_id)))
    return members


def ensure_default_tab(session: Session, study_id: uuid.UUID, user_id: uuid.UUID) -> DiaryTab | None:
    """Create the default 'Notas' tab idempotently when a study member has no live tab."""
    # Lock the StudyMember row so two concurrent calls for the same member cannot both insert "Notas".
    member = session.scalar(
        select(StudyMember)
        .where(StudyMember.study_id == study_id, StudyMember.user_id == user_id)
        .with_for_update()
    )
    if member is None:
        return None
    live_tab = session.scalar(
        select(DiaryTab)
        .where(
            DiaryTab.study_id == study_id,
            DiaryTab.owner_user_id == user_id,
            DiaryTab.deleted_at.is_(None),
        )
        .order_by(DiaryTab.position.asc(), DiaryTab.created_at.asc(), DiaryTab.id.asc())
        .limit(1)
    )
    if live_tab is not None:
        return live_tab

    now = datetime.now(UTC)
    tab = DiaryTab(
        id=uuid.uuid4(),
        study_id=study_id,
        owner_user_id=user_id,
        name=DEFAULT_TAB_NAME,
        position=0,
        version=1,
        created_at=now,
        updated_at=now,
    )
    session.add(tab)
    session.flush()
    return tab


def _tab_out(tab: DiaryTab, names: dict[uuid.UUID, str]) -> DiaryTabOut:
    owner_name = names.get(tab.owner_user_id) if tab.owner_user_id is not None else None
    return DiaryTabOut(
        id=tab.id,
        study_id=tab.study_id,
        owner_user_id=tab.owner_user_id,
        owner_name=owner_name,
        name=tab.name,
        position=tab.position,
        version=tab.version,
        created_at=tab.created_at,
        updated_at=tab.updated_at,
        deleted_at=tab.deleted_at,
    )


def _media_links_by_note(
    session: Session, note_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[tuple[int, MediaObject]]]:
    if not note_ids:
        return {}
    rows = session.execute(
        select(DiaryNoteMedia.note_id, DiaryNoteMedia.position, MediaObject)
        .join(MediaObject, MediaObject.id == DiaryNoteMedia.media_object_id)
        .where(DiaryNoteMedia.note_id.in_(note_ids))
        .order_by(DiaryNoteMedia.note_id, DiaryNoteMedia.position)
    ).all()
    grouped: dict[uuid.UUID, list[tuple[int, MediaObject]]] = defaultdict(list)
    for note_id, position, media in rows:
        grouped[note_id].append((position, media))
    return grouped


def _media_out(media: MediaObject, position: int, endpoint: str | None = None) -> DiaryMediaOut:
    url, expires_at, thumbnail_url = field_notes.presign_media_urls(media, endpoint=endpoint)
    return DiaryMediaOut(
        id=media.id,
        mime_type=media.mime_type,
        size_bytes=media.size_bytes,
        status=media.status,
        url=url,
        url_expires_at=expires_at,
        thumbnail_url=thumbnail_url,
        position=position,
    )


def _note_out(
    note: DiaryNote,
    names: dict[uuid.UUID, str],
    media_items: list[tuple[int, MediaObject]],
    endpoint: str | None = None,
) -> DiaryNoteOut:
    author_name = names.get(note.author_user_id) if note.author_user_id is not None else None
    updated_by_name = (
        names.get(note.updated_by_user_id) if note.updated_by_user_id is not None else None
    )
    return DiaryNoteOut(
        id=note.id,
        study_id=note.study_id,
        tab_id=note.tab_id,
        author_user_id=note.author_user_id,
        author_name=author_name,
        kind=note.kind,  # type: ignore[arg-type]
        title=note.title,
        body=note.body,
        taken_at=note.taken_at,
        latitude=note.latitude,
        longitude=note.longitude,
        accuracy_m=note.accuracy_m,
        weather=note.weather,
        marks=[DiaryMark.model_validate(item) for item in (note.marks or [])],
        media=[_media_out(media, position, endpoint) for position, media in media_items],
        version=note.version,
        created_at=note.created_at,
        updated_at=note.updated_at,
        updated_by_user_id=note.updated_by_user_id,
        updated_by_name=updated_by_name,
        deleted_at=note.deleted_at,
    )


def _notes_out(
    session: Session, notes: list[DiaryNote], endpoint: str | None = None
) -> list[DiaryNoteOut]:
    if not notes:
        return []
    user_ids: set[uuid.UUID] = set()
    for note in notes:
        if note.author_user_id is not None:
            user_ids.add(note.author_user_id)
        if note.updated_by_user_id is not None:
            user_ids.add(note.updated_by_user_id)
    names = _user_names(session, user_ids)
    media_by_note = _media_links_by_note(session, [note.id for note in notes])
    return [
        _note_out(note, names, media_by_note.get(note.id, []), endpoint) for note in notes
    ]


def _tabs_out(session: Session, tabs: list[DiaryTab]) -> list[DiaryTabOut]:
    if not tabs:
        return []
    user_ids = {tab.owner_user_id for tab in tabs if tab.owner_user_id is not None}
    names = _user_names(session, user_ids)
    return [_tab_out(tab, names) for tab in tabs]


def _single_tab_out(session: Session, tab: DiaryTab) -> DiaryTabOut:
    return _tabs_out(session, [tab])[0]


def _single_note_out(
    session: Session, note: DiaryNote, endpoint: str | None = None
) -> DiaryNoteOut:
    return _notes_out(session, [note], endpoint)[0]


def _team_study(session: Session, study_id: uuid.UUID, *, writable: bool = False) -> Study:
    study = get_study(session, study_id)
    ensure_kind(study, StudyKind.TEAM)
    if writable:
        ensure_writable(study)
    return study


def _note_filter_conditions(
    study_id: uuid.UUID,
    *,
    author_user_id: uuid.UUID | None,
    tab_id: uuid.UUID | None,
    q: str | None,
    include_deleted: bool,
) -> list[Any]:
    conditions: list[Any] = [DiaryNote.study_id == study_id]
    if not include_deleted:
        conditions.append(DiaryNote.deleted_at.is_(None))
    if author_user_id is not None:
        conditions.append(DiaryNote.author_user_id == author_user_id)
    if tab_id is not None:
        conditions.append(DiaryNote.tab_id == tab_id)
    if q:
        escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        conditions.append(
            DiaryNote.title.ilike(pattern, escape="\\")
            | DiaryNote.body.ilike(pattern, escape="\\")
        )
    return conditions


def list_diary(
    session: Session,
    study_id: uuid.UUID,
    actor: UserAccount,
    *,
    author_user_id: uuid.UUID | None = None,
    tab_id: uuid.UUID | None = None,
    q: str | None = None,
    include_deleted: bool = False,
    limit: int = 50,
    offset: int = 0,
    endpoint: str | None = None,
) -> DiaryOut:
    """List study members, diary tabs and paginated notes for the researcher portal."""
    _team_study(session, study_id)
    if ensure_default_tab(session, study_id, actor.id) is not None:
        session.commit()

    members = study_members_list(session, study_id)

    tab_conditions: list[Any] = [DiaryTab.study_id == study_id]
    if not include_deleted:
        tab_conditions.append(DiaryTab.deleted_at.is_(None))
    if author_user_id is not None:
        tab_conditions.append(DiaryTab.owner_user_id == author_user_id)
    tabs = list(
        session.scalars(
            select(DiaryTab)
            .where(*tab_conditions)
            .order_by(DiaryTab.position.asc(), DiaryTab.created_at.asc(), DiaryTab.id.asc())
        ).all()
    )

    note_conditions = _note_filter_conditions(
        study_id,
        author_user_id=author_user_id,
        tab_id=tab_id,
        q=q,
        include_deleted=include_deleted,
    )
    total = session.scalar(select(func.count()).select_from(DiaryNote).where(*note_conditions)) or 0
    notes = list(
        session.scalars(
            select(DiaryNote)
            .where(*note_conditions)
            .order_by(DiaryNote.taken_at.desc(), DiaryNote.id.desc())
            .limit(limit)
            .offset(offset)
        ).all()
    )
    return DiaryOut(
        members=members,
        tabs=_tabs_out(session, tabs),
        notes=_notes_out(session, notes, endpoint),
        total=total,
    )


def get_note(
    session: Session,
    study_id: uuid.UUID,
    note_id: uuid.UUID,
    *,
    include_deleted: bool = False,
    endpoint: str | None = None,
) -> DiaryNoteOut:
    """Fetch a single diary note inside a team study."""
    _team_study(session, study_id)
    note = session.get(DiaryNote, note_id)
    if note is None or note.study_id != study_id or (not include_deleted and note.deleted_at is not None):
        raise ApiError(404, "diary_note_not_found", "The diary note does not exist.")
    return _single_note_out(session, note, endpoint)


def _is_principal_investigator(
    session: Session, study_id: uuid.UUID, user_id: uuid.UUID
) -> bool:
    role = session.scalar(
        select(StudyMember.role).where(
            StudyMember.study_id == study_id, StudyMember.user_id == user_id
        )
    )
    return role == StudyRole.PRINCIPAL_INVESTIGATOR


def _ensure_can_modify_tab(
    session: Session, study_id: uuid.UUID, tab: DiaryTab, actor: UserAccount
) -> None:
    """Only the tab's owner may change it; a PI may also adopt a tab whose owner left."""
    if tab.owner_user_id == actor.id:
        return
    if tab.owner_user_id is None and _is_principal_investigator(session, study_id, actor.id):
        return
    raise ApiError(
        403,
        "diary_tab_not_owner",
        "Only the owner of the tab can rename, reorder or delete it.",
    )


def upsert_tab(
    session: Session,
    study_id: uuid.UUID,
    actor: UserAccount,
    tab_id: uuid.UUID,
    payload: DiaryTabWrite,
) -> tuple[DiaryTabOut, bool]:
    """Create or update a diary tab using client UUID idempotency and version checks."""
    _team_study(session, study_id, writable=True)
    now = datetime.now(UTC)

    existing = session.scalar(select(DiaryTab).where(DiaryTab.id == tab_id).with_for_update())
    if existing is None:
        inserted_id = session.execute(
            pg_insert(DiaryTab)
            .values(
                id=tab_id,
                study_id=study_id,
                owner_user_id=actor.id,
                name=payload.name,
                position=payload.position,
                version=1,
                created_at=now,
                updated_at=now,
            )
            .on_conflict_do_nothing(index_elements=[DiaryTab.id])
            .returning(DiaryTab.id)
        ).scalar_one_or_none()
        if inserted_id is not None:
            created = session.get(DiaryTab, tab_id)
            assert created is not None
            record(
                session,
                actor,
                "diary_tab_created",
                target=str(created.id),
                details={"study_id": str(study_id), "position": created.position},
            )
            session.commit()
            return _single_tab_out(session, created), True
        session.expire_all()
        existing = session.scalar(select(DiaryTab).where(DiaryTab.id == tab_id).with_for_update())
        assert existing is not None

    if existing.study_id != study_id:
        raise ApiError(409, "diary_id_conflict", "A tab with this id belongs to another study.")
    if existing.deleted_at is not None:
        raise ApiError(410, "diary_deleted", "This tab has been deleted.")
    _ensure_can_modify_tab(session, study_id, existing, actor)

    if (
        payload.base_version is None
        and existing.version == 1
        and existing.owner_user_id == actor.id
        and existing.name == payload.name
        and existing.position == payload.position
    ):
        return _single_tab_out(session, existing), False

    if payload.base_version is None or payload.base_version != existing.version:
        raise DiaryConflictError(_single_tab_out(session, existing))

    existing.name = payload.name
    existing.position = payload.position
    existing.version += 1
    existing.updated_at = now
    record(
        session,
        actor,
        "diary_tab_updated",
        target=str(existing.id),
        details={"study_id": str(study_id), "version": existing.version},
    )
    session.commit()
    return _single_tab_out(session, existing), False


def delete_tab(
    session: Session,
    study_id: uuid.UUID,
    actor: UserAccount,
    tab_id: uuid.UUID,
) -> None:
    """Soft-delete a diary tab when it contains no live notes."""
    _team_study(session, study_id, writable=True)
    tab = session.scalar(select(DiaryTab).where(DiaryTab.id == tab_id).with_for_update())
    if tab is None or tab.study_id != study_id:
        raise ApiError(404, "diary_tab_not_found", "The diary tab does not exist.")
    if tab.deleted_at is not None:
        raise ApiError(410, "diary_deleted", "This tab has been deleted.")
    _ensure_can_modify_tab(session, study_id, tab, actor)

    has_live_notes = (
        session.scalar(
            select(DiaryNote.id)
            .where(DiaryNote.tab_id == tab.id, DiaryNote.deleted_at.is_(None))
            .limit(1)
        )
        is not None
    )
    if has_live_notes:
        raise ApiError(409, "tab_not_empty", "Cannot delete a tab that still has live notes.")

    now = datetime.now(UTC)
    tab.deleted_at = now
    tab.updated_at = now
    tab.version += 1
    record(
        session,
        actor,
        "diary_tab_deleted",
        target=str(tab.id),
        details={"study_id": str(study_id)},
    )
    session.commit()


def _validate_diary_media(
    session: Session,
    study_id: uuid.UUID,
    note_id: uuid.UUID,
    media_ids: list[uuid.UUID],
) -> list[MediaObject]:
    if len(media_ids) > MAX_MEDIA_PER_DIARY_NOTE:
        raise ApiError(
            422, "too_many_media", f"A diary note can have at most {MAX_MEDIA_PER_DIARY_NOTE} media files."
        )
    if len(set(media_ids)) != len(media_ids):
        raise ApiError(422, "duplicate_media_object", "A media file was sent twice.")
    if not media_ids:
        return []

    rows = session.scalars(select(MediaObject).where(MediaObject.id.in_(media_ids))).all()
    by_id = {media.id: media for media in rows}
    if len(by_id) != len(media_ids):
        raise ApiError(409, "media_object_not_found", "A media object does not exist.")

    prefix = storage.diary_object_prefix(study_id, note_id)
    linked_elsewhere = set(
        session.scalars(
            select(DiaryNoteMedia.media_object_id).where(
                DiaryNoteMedia.media_object_id.in_(media_ids),
                DiaryNoteMedia.note_id != note_id,
            )
        )
    )
    result: list[MediaObject] = []
    for media_id in media_ids:
        media = by_id[media_id]
        if not media.object_key.startswith(prefix) or media.entry_id is not None:
            raise ApiError(422, "media_object_invalid", "A media object does not belong to this note.")
        if media_id in linked_elsewhere:
            raise ApiError(422, "media_object_attached", "A media object belongs to another note.")
        if media.mime_type not in entries_upload.MEDIA_LIMITS or not media.mime_type.startswith(
            ("image/", "audio/", "video/")
        ):
            raise ApiError(422, "unsupported_media_type", field_notes.MEDIA_ERROR_MESSAGE)
        if media.status == MediaStatus.FAILED:
            raise ApiError(409, "media_processing_failed", "The media file could not be processed.")
        if not storage.object_exists(media.object_key):
            raise ApiError(409, "media_not_uploaded", "The media file has not been uploaded.")
        result.append(media)
    return result


def _replace_diary_media(
    session: Session,
    note: DiaryNote,
    media_rows: list[MediaObject],
    *,
    enqueue_all: bool = False,
) -> None:
    requested_ids = [media.id for media in media_rows]
    existing_links = session.scalars(
        select(DiaryNoteMedia).where(DiaryNoteMedia.note_id == note.id)
    ).all()
    existing_ids = {link.media_object_id for link in existing_links}
    removed_ids = existing_ids - set(requested_ids)
    field_notes.delete_removed_media_objects(session, removed_ids)
    session.execute(delete(DiaryNoteMedia).where(DiaryNoteMedia.note_id == note.id))
    for position, media in enumerate(media_rows):
        session.add(
            DiaryNoteMedia(note_id=note.id, media_object_id=media.id, position=position)
        )
        if enqueue_all or media.id not in existing_ids:
            field_notes.mark_media_uploaded_and_enqueue(session, media)


def _marks_json(marks: list[DiaryMark]) -> list[dict[str, object]]:
    return [mark.model_dump(mode="json") for mark in marks]


def _validate_tab_ownership(
    session: Session, study_id: uuid.UUID, tab_id: uuid.UUID, expected_owner_id: uuid.UUID | None
) -> DiaryTab:
    tab = session.get(DiaryTab, tab_id)
    if (
        tab is None
        or tab.study_id != study_id
        or tab.deleted_at is not None
        or tab.owner_user_id != expected_owner_id
    ):
        raise ApiError(
            422,
            "invalid_diary_tab",
            "The tab must be a live tab belonging to the note's author in this study.",
        )
    return tab


def _matches_note_create(
    session: Session, existing: DiaryNote, payload: DiaryNoteWrite, actor: UserAccount
) -> bool:
    if existing.author_user_id != actor.id:
        return False
    existing_media_ids = list(
        session.scalars(
            select(DiaryNoteMedia.media_object_id)
            .where(DiaryNoteMedia.note_id == existing.id)
            .order_by(DiaryNoteMedia.position)
        ).all()
    )
    return (
        existing.tab_id == payload.tab_id
        and existing.kind == payload.kind
        and existing.title == payload.title
        and existing.body == payload.body
        and _aware(existing.taken_at) == _aware(payload.taken_at)
        and existing.latitude == payload.latitude
        and existing.longitude == payload.longitude
        and existing.accuracy_m == payload.accuracy_m
        and existing.weather == payload.weather
        and (existing.marks or []) == _marks_json(payload.marks)
        and existing_media_ids == payload.media_ids
    )


def upsert_note(
    session: Session,
    study_id: uuid.UUID,
    actor: UserAccount,
    note_id: uuid.UUID,
    payload: DiaryNoteWrite,
    endpoint: str | None = None,
) -> tuple[DiaryNoteOut, bool]:
    """Create or update a diary note with optimistic concurrency and full media replacement."""
    _team_study(session, study_id, writable=True)
    now = datetime.now(UTC)

    existing = session.scalar(select(DiaryNote).where(DiaryNote.id == note_id).with_for_update())
    if existing is None:
        _validate_tab_ownership(session, study_id, payload.tab_id, actor.id)
        media_rows = _validate_diary_media(session, study_id, note_id, payload.media_ids)
        marks_payload = _marks_json(payload.marks)
        inserted_id = session.execute(
            pg_insert(DiaryNote)
            .values(
                id=note_id,
                study_id=study_id,
                tab_id=payload.tab_id,
                author_user_id=actor.id,
                kind=payload.kind,
                title=payload.title,
                body=payload.body,
                taken_at=payload.taken_at,
                latitude=payload.latitude,
                longitude=payload.longitude,
                accuracy_m=payload.accuracy_m,
                weather=payload.weather,
                marks=marks_payload,
                version=1,
                created_at=now,
                updated_at=now,
                updated_by_user_id=actor.id,
            )
            .on_conflict_do_nothing(index_elements=[DiaryNote.id])
            .returning(DiaryNote.id)
        ).scalar_one_or_none()
        if inserted_id is not None:
            note = session.get(DiaryNote, note_id)
            assert note is not None
            _replace_diary_media(session, note, media_rows, enqueue_all=True)
            record(
                session,
                actor,
                "diary_note_created",
                target=str(note.id),
                details={
                    "study_id": str(study_id),
                    "kind": note.kind,
                    "media_count": len(media_rows),
                },
            )
            session.commit()
            return _single_note_out(session, note, endpoint), True

        session.expire_all()
        existing = session.scalar(
            select(DiaryNote).where(DiaryNote.id == note_id).with_for_update()
        )
        assert existing is not None

    if existing.study_id != study_id:
        raise ApiError(409, "diary_id_conflict", "A note with this id belongs to another study.")
    if existing.deleted_at is not None:
        raise ApiError(410, "diary_deleted", "This note has been deleted.")

    if (
        payload.base_version is None
        and existing.version == 1
        and _matches_note_create(session, existing, payload, actor)
    ):
        return _single_note_out(session, existing, endpoint), False

    if payload.base_version is None or payload.base_version != existing.version:
        raise DiaryConflictError(_single_note_out(session, existing, endpoint))

    _validate_tab_ownership(session, study_id, payload.tab_id, existing.author_user_id)
    media_rows = _validate_diary_media(session, study_id, existing.id, payload.media_ids)
    _replace_diary_media(session, existing, media_rows)

    existing.tab_id = payload.tab_id
    existing.kind = payload.kind
    existing.title = payload.title
    existing.body = payload.body
    existing.taken_at = payload.taken_at
    existing.latitude = payload.latitude
    existing.longitude = payload.longitude
    existing.accuracy_m = payload.accuracy_m
    existing.weather = payload.weather
    existing.marks = _marks_json(payload.marks)
    existing.version += 1
    existing.updated_at = now
    existing.updated_by_user_id = actor.id

    record(
        session,
        actor,
        "diary_note_updated",
        target=str(existing.id),
        details={"study_id": str(study_id), "version": existing.version},
    )
    session.commit()
    return _single_note_out(session, existing, endpoint), False


def delete_note(
    session: Session,
    study_id: uuid.UUID,
    actor: UserAccount,
    note_id: uuid.UUID,
) -> None:
    """Soft-delete a diary note so sync clients observe ``deleted_at``."""
    _team_study(session, study_id, writable=True)
    note = session.scalar(select(DiaryNote).where(DiaryNote.id == note_id).with_for_update())
    if note is None or note.study_id != study_id:
        raise ApiError(404, "diary_note_not_found", "The diary note does not exist.")
    if note.deleted_at is not None:
        raise ApiError(410, "diary_deleted", "This note has been deleted.")

    now = datetime.now(UTC)
    note.deleted_at = now
    note.updated_at = now
    note.updated_by_user_id = actor.id
    note.version += 1
    record(
        session,
        actor,
        "diary_note_deleted",
        target=str(note.id),
        details={"study_id": str(study_id)},
    )
    session.commit()


def request_upload(
    session: Session,
    study_id: uuid.UUID,
    payload: DiaryUploadRequest,
    *,
    endpoint: str,
) -> DiaryUploadResponse:
    """Create a pending MediaObject under ``diary/{study}/{note}/`` and sign its PUT URL."""
    _team_study(session, study_id, writable=True)
    media, upload_url, expires_at = field_notes.stage_media_upload(
        session,
        object_key_builder=lambda media_id: storage.diary_object_key(
            study_id, payload.note_id, media_id
        ),
        mime_type=payload.mime_type,
        size_bytes=payload.size_bytes,
        sha256=payload.sha256,
        endpoint=endpoint,
        allow_video=True,
    )
    session.commit()
    return DiaryUploadResponse(
        media_object_id=media.id,
        upload_url=upload_url,
        method="PUT",
        headers={"Content-Type": media.mime_type, "Content-Length": str(media.size_bytes)},
        expires_at=expires_at,
    )


def sync_changes(
    session: Session,
    study_id: uuid.UUID,
    *,
    since: datetime | None,
    endpoint: str | None = None,
) -> DiaryChangesOut:
    """Return every tab and note (including deleted) updated after ``since`` plus overlap cursor."""
    _team_study(session, study_id)
    now = datetime.now(UTC)
    cursor = now - SYNC_CURSOR_OVERLAP

    tab_conditions: list[Any] = [DiaryTab.study_id == study_id]
    note_conditions: list[Any] = [DiaryNote.study_id == study_id]
    if since is not None:
        tab_conditions.append(DiaryTab.updated_at > since)
        note_conditions.append(DiaryNote.updated_at > since)

    tabs = list(
        session.scalars(
            select(DiaryTab)
            .where(*tab_conditions)
            .order_by(DiaryTab.updated_at.asc(), DiaryTab.id.asc())
        ).all()
    )
    notes = list(
        session.scalars(
            select(DiaryNote)
            .where(*note_conditions)
            .order_by(DiaryNote.updated_at.asc(), DiaryNote.id.asc())
        ).all()
    )
    return DiaryChangesOut(
        tabs=_tabs_out(session, tabs),
        notes=_notes_out(session, notes, endpoint),
        cursor=cursor,
    )


def _filtered_notes_with_tabs(
    session: Session,
    study_id: uuid.UUID,
    *,
    author_user_id: uuid.UUID | None,
    tab_id: uuid.UUID | None,
    q: str | None,
    include_deleted: bool,
) -> tuple[Study, list[DiaryNote], dict[uuid.UUID, str]]:
    study = _team_study(session, study_id)
    conditions = _note_filter_conditions(
        study_id,
        author_user_id=author_user_id,
        tab_id=tab_id,
        q=q,
        include_deleted=include_deleted,
    )
    notes = list(
        session.scalars(
            select(DiaryNote)
            .where(*conditions)
            .order_by(DiaryNote.taken_at.desc(), DiaryNote.id.desc())
        ).all()
    )
    tab_ids = {note.tab_id for note in notes}
    tab_names: dict[uuid.UUID, str] = {}
    if tab_ids:
        for tid, name in session.execute(
            select(DiaryTab.id, DiaryTab.name).where(DiaryTab.id.in_(tab_ids))
        ).all():
            tab_names[tid] = name
    return study, notes, tab_names


def export_json(
    session: Session,
    study_id: uuid.UUID,
    *,
    author_user_id: uuid.UUID | None = None,
    tab_id: uuid.UUID | None = None,
    q: str | None = None,
    include_deleted: bool = False,
    endpoint: str | None = None,
) -> DiaryExportOut:
    """Build the JSON export payload with signed media URLs, marks, author names and tab names."""
    study, notes, tab_names = _filtered_notes_with_tabs(
        session,
        study_id,
        author_user_id=author_user_id,
        tab_id=tab_id,
        q=q,
        include_deleted=include_deleted,
    )
    note_outs = _notes_out(session, notes, endpoint)
    return DiaryExportOut(
        study_id=study.id,
        study_title=study.title,
        exported_at=datetime.now(UTC),
        total=len(note_outs),
        notes=[
            DiaryExportNoteOut(**item.model_dump(), tab_name=tab_names.get(item.tab_id))
            for item in note_outs
        ],
    )


def _safe_cell(value: str) -> str:
    if value.startswith(_FORMULA_PREFIXES):
        return "'" + value
    return value


def _weather_summary(weather: dict[str, Any] | None) -> str:
    if not weather:
        return ""
    if "temperature_c" in weather:
        parts = [f"{weather['temperature_c']} C"]
        if weather.get("precipitation_mm") is not None:
            parts.append(f"{weather['precipitation_mm']} mm")
        if weather.get("wind_kmh") is not None:
            parts.append(f"{weather['wind_kmh']} km/h")
        return ", ".join(parts)
    return json.dumps(weather, ensure_ascii=False, sort_keys=True)


def _marks_text(marks: list[DiaryMark]) -> str:
    lines: list[str] = []
    for mark in marks:
        total_seconds = mark.offset_ms // 1000
        minutes, seconds = divmod(total_seconds, 60)
        lines.append(f"[{minutes:02d}:{seconds:02d}] {mark.text}")
    return "\n".join(lines)


def export_csv(
    session: Session,
    study_id: uuid.UUID,
    *,
    author_user_id: uuid.UUID | None = None,
    tab_id: uuid.UUID | None = None,
    q: str | None = None,
    include_deleted: bool = False,
) -> str:
    """Render filtered team diary notes as UTF-8 CSV with spreadsheet formula protection."""
    _study, notes, tab_names = _filtered_notes_with_tabs(
        session,
        study_id,
        author_user_id=author_user_id,
        tab_id=tab_id,
        q=q,
        include_deleted=include_deleted,
    )
    note_outs = _notes_out(session, notes)

    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(
        [
            "id",
            "author",
            "tab",
            "kind",
            "title",
            "body",
            "taken_at",
            "latitude",
            "longitude",
            "weather",
            "media_count",
            "marks",
        ]
    )
    for note in note_outs:
        writer.writerow(
            [
                str(note.id),
                _safe_cell(note.author_name or ""),
                _safe_cell(tab_names.get(note.tab_id, "")),
                note.kind,
                _safe_cell(note.title),
                _safe_cell(note.body),
                note.taken_at.isoformat(),
                "" if note.latitude is None else str(note.latitude),
                "" if note.longitude is None else str(note.longitude),
                _safe_cell(_weather_summary(note.weather)),
                str(len(note.media)),
                _safe_cell(_marks_text(note.marks)),
            ]
        )
    return buffer.getvalue()
