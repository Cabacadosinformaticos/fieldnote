"""Phone endpoints for researcher pairing, device session info and offline diary sync."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import AwareDatetime
from sqlalchemy.orm import Session

from app.db import get_session
from app.errors import ApiError
from app.models import TeamDevice, UserAccount
from app.schemas.diary import (
    DiaryChangesOut,
    DiaryNoteOut,
    DiaryNoteWrite,
    DiaryTabOut,
    DiaryTabWrite,
    DiaryUploadRequest,
    DiaryUploadResponse,
    TeamMeOut,
    TeamPairOut,
    TeamPairRequest,
)
from app.security.deps import current_team_device
from app.security.origin import client_address
from app.services import diary, storage, team_devices

router = APIRouter(prefix="/team", tags=["team"])

SessionDep = Annotated[Session, Depends(get_session)]
DeviceDep = Annotated[TeamDevice, Depends(current_team_device)]
UploadEndpoint = Annotated[str, Depends(storage.upload_endpoint_for)]


def _device_user(session: Session, device: TeamDevice) -> UserAccount:
    user = session.get(UserAccount, device.user_id)
    if user is None:
        raise ApiError(401, "invalid_team_token", "The team device token is invalid.")
    return user


@router.post("/pair", response_model=TeamPairOut, status_code=201)
def pair_phone(
    payload: TeamPairRequest,
    request: Request,
    session: SessionDep,
) -> TeamPairOut:
    """Redeem a single-use QR pairing code for an opaque ``Team`` device token."""
    return team_devices.pair_device(
        session,
        raw_code=payload.code,
        label=payload.label,
        client_ip=client_address(request) or "unknown",
    )


@router.get("/me", response_model=TeamMeOut)
def get_me(
    device: DeviceDep,
    session: SessionDep,
) -> TeamMeOut:
    """Return device, study, researcher and team roster, creating the default tab if needed."""
    return team_devices.get_team_me(session, device)


@router.post("/me/unpair", status_code=204)
def unpair_me(
    device: DeviceDep,
    session: SessionDep,
) -> None:
    """Revoke the caller's paired device token."""
    team_devices.unpair_device(session, device)


@router.get("/diary/changes", response_model=DiaryChangesOut)
def list_diary_changes(
    device: DeviceDep,
    session: SessionDep,
    endpoint: UploadEndpoint,
    since: AwareDatetime | None = None,
) -> DiaryChangesOut:
    """Return all tabs and notes updated after ``since`` (including deleted) plus sync cursor."""
    return diary.sync_changes(
        session,
        device.study_id,
        since=since,
        endpoint=endpoint,
    )


@router.put(
    "/diary/tabs/{tab_id}",
    response_model=DiaryTabOut,
    responses={201: {"model": DiaryTabOut, "description": "Tab created"}},
)
def put_team_tab(
    tab_id: uuid.UUID,
    payload: DiaryTabWrite,
    device: DeviceDep,
    session: SessionDep,
    response: Response,
) -> DiaryTabOut:
    """Create or update a diary tab from the paired mobile device."""
    user = _device_user(session, device)
    tab, created = diary.upsert_tab(session, device.study_id, user, tab_id, payload)
    if created:
        response.status_code = 201
    return tab


@router.delete("/diary/tabs/{tab_id}", status_code=204)
def delete_team_tab(
    tab_id: uuid.UUID,
    device: DeviceDep,
    session: SessionDep,
) -> None:
    """Soft-delete an empty diary tab from the paired mobile device."""
    user = _device_user(session, device)
    diary.delete_tab(session, device.study_id, user, tab_id)


@router.put(
    "/diary/notes/{note_id}",
    response_model=DiaryNoteOut,
    responses={201: {"model": DiaryNoteOut, "description": "Note created"}},
)
def put_team_note(
    note_id: uuid.UUID,
    payload: DiaryNoteWrite,
    device: DeviceDep,
    session: SessionDep,
    response: Response,
    endpoint: UploadEndpoint,
) -> DiaryNoteOut:
    """Create or update a diary note from the paired mobile device."""
    user = _device_user(session, device)
    note, created = diary.upsert_note(
        session,
        device.study_id,
        user,
        note_id,
        payload,
        endpoint=endpoint,
    )
    if created:
        response.status_code = 201
    return note


@router.delete("/diary/notes/{note_id}", status_code=204)
def delete_team_note(
    note_id: uuid.UUID,
    device: DeviceDep,
    session: SessionDep,
) -> None:
    """Soft-delete a diary note from the paired mobile device."""
    user = _device_user(session, device)
    diary.delete_note(session, device.study_id, user, note_id)


@router.post("/diary/media/upload-url", response_model=DiaryUploadResponse, status_code=201)
def create_team_upload_url(
    payload: DiaryUploadRequest,
    device: DeviceDep,
    session: SessionDep,
    endpoint: UploadEndpoint,
) -> DiaryUploadResponse:
    """Issue a phone-gateway presigned PUT URL for a diary note attachment."""
    return diary.request_upload(session, device.study_id, payload, endpoint=endpoint)
