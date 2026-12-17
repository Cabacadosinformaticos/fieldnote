"""Portal endpoints for team field diary pairing, devices, tabs, notes, media and export."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.db import get_session
from app.schemas.diary import (
    DiaryExportOut,
    DiaryNoteOut,
    DiaryNoteWrite,
    DiaryOut,
    DiaryTabOut,
    DiaryTabWrite,
    DiaryUploadRequest,
    DiaryUploadResponse,
    PairingOut,
    TeamDeviceOut,
)
from app.security.deps import StudyAccess, require_study_role
from app.services import diary, storage, team_devices

router = APIRouter(prefix="/studies/{study_id}/diary", tags=["diary"])

SessionDep = Annotated[Session, Depends(get_session)]
AnyMember = Annotated[StudyAccess, Depends(require_study_role())]
DashboardEndpoint = Annotated[str, Depends(storage.dashboard_endpoint_for)]


@router.post("/pairings", response_model=PairingOut, status_code=201)
def create_pairing(
    study_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> PairingOut:
    """Issue a 10-minute single-use QR pairing code for a study member."""
    return team_devices.create_pairing(session, study_id, access.user)


@router.get("/devices", response_model=list[TeamDeviceOut])
def list_devices(
    study_id: uuid.UUID,
    _access: AnyMember,
    session: SessionDep,
) -> list[TeamDeviceOut]:
    """List paired mobile devices belonging to members of this team study."""
    return team_devices.list_devices(session, study_id)


@router.delete("/devices/{device_id}", status_code=204)
def revoke_device(
    study_id: uuid.UUID,
    device_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> None:
    """Revoke a paired phone (allowed for the device owner, a PI, or an admin)."""
    team_devices.revoke_device_portal(session, study_id, device_id, access)


@router.get("", response_model=DiaryOut)
def get_diary(
    study_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
    endpoint: DashboardEndpoint,
    author_user_id: uuid.UUID | None = None,
    tab_id: uuid.UUID | None = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    include_deleted: bool = False,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> DiaryOut:
    """Return study members, tabs, filtered notes and total count for the portal diary view."""
    return diary.list_diary(
        session,
        study_id,
        access.user,
        author_user_id=author_user_id,
        tab_id=tab_id,
        q=q,
        include_deleted=include_deleted,
        limit=limit,
        offset=offset,
        endpoint=endpoint,
    )


@router.get("/notes/{note_id}", response_model=DiaryNoteOut)
def get_diary_note(
    study_id: uuid.UUID,
    note_id: uuid.UUID,
    _access: AnyMember,
    session: SessionDep,
    endpoint: DashboardEndpoint,
    include_deleted: bool = False,
) -> DiaryNoteOut:
    """Fetch a single diary note with media signed for the researcher dashboard."""
    return diary.get_note(
        session,
        study_id,
        note_id,
        include_deleted=include_deleted,
        endpoint=endpoint,
    )


@router.put(
    "/tabs/{tab_id}",
    response_model=DiaryTabOut,
    responses={201: {"model": DiaryTabOut, "description": "Tab created"}},
)
def put_diary_tab(
    study_id: uuid.UUID,
    tab_id: uuid.UUID,
    payload: DiaryTabWrite,
    access: AnyMember,
    session: SessionDep,
    response: Response,
) -> DiaryTabOut:
    """Create or update a diary tab using client-assigned UUID and version concurrency."""
    tab, created = diary.upsert_tab(session, study_id, access.user, tab_id, payload)
    if created:
        response.status_code = 201
    return tab


@router.delete("/tabs/{tab_id}", status_code=204)
def delete_diary_tab(
    study_id: uuid.UUID,
    tab_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> None:
    """Soft-delete an empty diary tab."""
    diary.delete_tab(session, study_id, access.user, tab_id)


@router.put(
    "/notes/{note_id}",
    response_model=DiaryNoteOut,
    responses={201: {"model": DiaryNoteOut, "description": "Note created"}},
)
def put_diary_note(
    study_id: uuid.UUID,
    note_id: uuid.UUID,
    payload: DiaryNoteWrite,
    access: AnyMember,
    session: SessionDep,
    response: Response,
    endpoint: DashboardEndpoint,
) -> DiaryNoteOut:
    """Create or update a diary note using client-assigned UUID and version concurrency."""
    note, created = diary.upsert_note(
        session,
        study_id,
        access.user,
        note_id,
        payload,
        endpoint=endpoint,
    )
    if created:
        response.status_code = 201
    return note


@router.delete("/notes/{note_id}", status_code=204)
def delete_diary_note(
    study_id: uuid.UUID,
    note_id: uuid.UUID,
    access: AnyMember,
    session: SessionDep,
) -> None:
    """Soft-delete a diary note."""
    diary.delete_note(session, study_id, access.user, note_id)


@router.post("/media/upload-url", response_model=DiaryUploadResponse, status_code=201)
def create_diary_upload_url(
    study_id: uuid.UUID,
    payload: DiaryUploadRequest,
    _access: AnyMember,
    session: SessionDep,
    endpoint: DashboardEndpoint,
) -> DiaryUploadResponse:
    """Issue a dashboard-signed presigned PUT URL for a diary note attachment."""
    return diary.request_upload(session, study_id, payload, endpoint=endpoint)


@router.get("/export.json", response_model=DiaryExportOut)
def export_diary_json(
    study_id: uuid.UUID,
    _access: AnyMember,
    session: SessionDep,
    response: Response,
    endpoint: DashboardEndpoint,
    author_user_id: uuid.UUID | None = None,
    tab_id: uuid.UUID | None = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    include_deleted: bool = False,
) -> DiaryExportOut:
    """Export filtered team diary notes as JSON with signed media URLs, marks and names."""
    response.headers["Content-Disposition"] = f'attachment; filename="diary-{study_id}.json"'
    response.headers["Cache-Control"] = "no-store"
    return diary.export_json(
        session,
        study_id,
        author_user_id=author_user_id,
        tab_id=tab_id,
        q=q,
        include_deleted=include_deleted,
        endpoint=endpoint,
    )


@router.get("/export.csv")
def export_diary_csv(
    study_id: uuid.UUID,
    _access: AnyMember,
    session: SessionDep,
    author_user_id: uuid.UUID | None = None,
    tab_id: uuid.UUID | None = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    include_deleted: bool = False,
) -> Response:
    """Export filtered team diary notes as CSV (one row per note)."""
    csv_body = diary.export_csv(
        session,
        study_id,
        author_user_id=author_user_id,
        tab_id=tab_id,
        q=q,
        include_deleted=include_deleted,
    )
    return Response(
        content=csv_body,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="diary-{study_id}.csv"',
            "Cache-Control": "no-store",
        },
    )
