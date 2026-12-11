"""Export of a study as a streamed zip and the history of earlier exports (FR-64 to FR-67)."""

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.db import get_session
from app.errors import ApiError
from app.models import Study, StudyMember, UserAccount
from app.models.enums import EntryType, StudyRole, UserRole
from app.schemas.export import (
    ExportColumnsResponse,
    ExportHistoryResponse,
    ExportTicketRequest,
    ExportTicketResponse,
)
from app.security.audit import record
from app.security.deps import StudyAccess, require_study_role
from app.services.export import (
    EXPORT_TICKET_TTL_SECONDS,
    MEDIA_ENTRY_TYPES,
    ExportFilter,
    build_export,
    create_export_ticket,
    decode_export_ticket,
    export_columns,
    export_history,
)

router = APIRouter(prefix="/studies/{study_id}", tags=["export"])

study_member = require_study_role()


def _require_identity_permission(access: StudyAccess, include_identity: bool) -> None:
    # Participant PII in exports is restricted to the PI (and platform admins).
    if include_identity and not access.is_admin and access.role != StudyRole.PRINCIPAL_INVESTIGATOR:
        raise ApiError(
            403,
            "forbidden",
            "Only the study owner may include identity in an export.",
        )


def _stream_export(
    session: Session,
    study_id: uuid.UUID,
    access: StudyAccess,
    *,
    include_location: bool,
    include_identity: bool,
    include_media: bool,
    media_type: list[EntryType] | None,
    include_csv: bool,
    scope: Literal["all", "filtered"],
    participant_id: uuid.UUID | None,
    activity_id: uuid.UUID | None,
    entry_type: EntryType | None,
    tag_id: uuid.UUID | None,
    date_from: datetime | None,
    date_to: datetime | None,
    q: str | None,
    free_only: bool,
    late_only: bool,
) -> StreamingResponse:
    """Build, audit and stream the study export zip; closes the generator if the audit commit fails."""
    _require_identity_permission(access, include_identity)

    requested_media = set(media_type or [])
    selected_media = (
        [kind for kind in MEDIA_ENTRY_TYPES if kind in requested_media] if include_media else []
    )
    if include_media and not selected_media:
        selected_media = list(MEDIA_ENTRY_TYPES)
    # Without the media option the zip always keeps its CSV tables, as before (FR-65).
    include_csv = include_csv or not include_media

    export_filter = None
    if scope == "filtered":
        export_filter = ExportFilter(
            participant_id=participant_id,
            activity_id=activity_id,
            entry_type=entry_type,
            tag_id=tag_id,
            date_from=date_from,
            date_to=date_to,
            q=q,
            free_only=free_only,
            late_only=late_only,
        )

    built = build_export(
        session,
        study_id,
        include_location=include_location,
        include_identity=include_identity,
        include_media=include_media,
        media_types=selected_media,
        include_csv=include_csv,
        export_filter=export_filter,
    )
    try:
        # Audit row is written before byte zero; media counts reflect the database plan.
        record(
            session,
            access.user,
            "export",
            target=str(study_id),
            details={
                "format": "zip",
                "files": built.file_names,
                "entry_count": built.entry_count,
                "scope": scope,
                "filter": export_filter.audit_details() if export_filter is not None else None,
                # Without the CSV files neither option reaches the zip, so neither is recorded.
                "include_location": include_location and include_csv,
                "include_identity": include_identity and include_csv,
                "include_media": include_media,
                "media_types": [kind.value for kind in selected_media],
                "media_file_count": built.media_file_count,
                "unavailable_media_count": built.unavailable_count,
                "include_csv": include_csv,
            },
        )
        session.commit()
    except Exception:
        if hasattr(built.chunks, "close"):
            built.chunks.close()
        raise

    return StreamingResponse(
        built.chunks,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="fieldnote-export-{study_id}.zip"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/export/columns", response_model=ExportColumnsResponse)
def list_export_columns(
    study_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    _access: Annotated[StudyAccess, Depends(study_member)],
    include_location: bool = False,
    include_identity: bool = False,
    include_media: bool = False,
) -> dict[str, object]:
    """Preview which CSV columns will appear for the chosen export flags."""
    if session.get(Study, study_id) is None:
        raise ApiError(404, "not_found", "The study was not found.")
    return {
        "columns": export_columns(
            include_location=include_location,
            include_identity=include_identity,
            include_media=include_media,
        )
    }


@router.post("/export/ticket", response_model=ExportTicketResponse)
def create_ticket(
    study_id: uuid.UUID,
    payload: ExportTicketRequest,
    session: Annotated[Session, Depends(get_session)],
    access: Annotated[StudyAccess, Depends(study_member)],
) -> dict[str, object]:
    """Issue a short-lived signed URL so the browser can start a native file download."""
    _require_identity_permission(access, payload.include_identity)
    # o ticket evita ter de pôr o bearer token num link de download do browser
    token = create_export_ticket(session, study_id, access.user, payload)
    return {
        "url": f"/api/v1/studies/{study_id}/export/download?ticket={token}",
        "expires_in": EXPORT_TICKET_TTL_SECONDS,
    }


@router.get("/export/download")
def download_export(
    study_id: uuid.UUID,
    ticket: str,
    session: Annotated[Session, Depends(get_session)],
) -> StreamingResponse:
    """Verify the signed export ticket, re-check current study membership, and stream the zip."""
    user_id, params = decode_export_ticket(ticket, study_id)
    user = session.get(UserAccount, user_id)
    if user is None:
        raise ApiError(401, "invalid_token", "The export ticket is invalid.")
    is_admin = user.role == UserRole.ADMIN
    role: StudyRole | None = None
    if not is_admin:
        member = session.get(StudyMember, (study_id, user.id))
        if member is None:
            raise ApiError(403, "forbidden", "You do not have access to this study.")
        role = member.role
    access = StudyAccess(user=user, role=role, is_admin=is_admin)
    return _stream_export(
        session,
        study_id,
        access,
        include_location=params.include_location,
        include_identity=params.include_identity,
        include_media=params.include_media,
        media_type=params.media_types,
        include_csv=params.include_csv,
        scope=params.scope,
        participant_id=params.participant_id,
        activity_id=params.activity_id,
        entry_type=params.entry_type,
        tag_id=params.tag_id,
        date_from=params.date_from,
        date_to=params.date_to,
        q=params.q,
        free_only=params.free_only,
        late_only=params.late_only,
    )


@router.get("/export")
def export_study(
    study_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    access: Annotated[StudyAccess, Depends(study_member)],
    include_location: bool = False,
    include_identity: bool = False,
    include_media: bool = False,
    media_type: Annotated[list[EntryType] | None, Query()] = None,
    include_csv: bool = True,
    scope: Literal["all", "filtered"] = "all",
    participant_id: uuid.UUID | None = None,
    activity_id: uuid.UUID | None = None,
    entry_type: EntryType | None = None,
    tag_id: uuid.UUID | None = None,
    date_from: datetime | None = None,
    date_to: datetime | None = None,
    q: str | None = None,
    free_only: bool = False,
    late_only: bool = False,
) -> StreamingResponse:
    """Direct bearer-authenticated zip export endpoint."""
    return _stream_export(
        session,
        study_id,
        access,
        include_location=include_location,
        include_identity=include_identity,
        include_media=include_media,
        media_type=media_type,
        include_csv=include_csv,
        scope=scope,
        participant_id=participant_id,
        activity_id=activity_id,
        entry_type=entry_type,
        tag_id=tag_id,
        date_from=date_from,
        date_to=date_to,
        q=q,
        free_only=free_only,
        late_only=late_only,
    )


@router.get("/exports", response_model=ExportHistoryResponse)
def list_exports(
    study_id: uuid.UUID,
    session: Annotated[Session, Depends(get_session)],
    _access: Annotated[StudyAccess, Depends(study_member)],
) -> dict[str, object]:
    """List past exports recorded in the audit log for this study."""
    return export_history(session, study_id)
