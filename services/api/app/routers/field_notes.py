"""Personal field notebook endpoints for authenticated researchers."""

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.db import get_session
from app.models import UserAccount
from app.schemas.field_notes import (
    FieldNoteCreate,
    FieldNoteListResponse,
    FieldNoteOut,
    FieldNoteUpdate,
    FieldNoteUploadRequest,
    FieldNoteUploadResponse,
)
from app.security.deps import current_user
from app.services import field_notes

router = APIRouter(prefix="/field-notes", tags=["field-notes"])


@router.get("", response_model=FieldNoteListResponse)
def list_field_notes(
    user: Annotated[UserAccount, Depends(current_user)],
    session: Annotated[Session, Depends(get_session)],
    q: Annotated[str | None, Query(max_length=200)] = None,
    date_from: date | None = None,
    date_to: date | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> FieldNoteListResponse:
    """List the signed-in researcher's own field notes with text/date filters."""
    return field_notes.list_notes(
        session,
        user,
        q=q,
        date_from=date_from,
        date_to=date_to,
        limit=limit,
        offset=offset,
    )


@router.post(
    "",
    response_model=FieldNoteOut,
    status_code=201,
    responses={200: {"model": FieldNoteOut, "description": "Idempotent resend"}},
)
def create_field_note(
    payload: FieldNoteCreate,
    user: Annotated[UserAccount, Depends(current_user)],
    session: Annotated[Session, Depends(get_session)],
    response: Response,
) -> FieldNoteOut:
    """Create a field note; returns 200 instead of 201 when an existing UUID is resent."""
    note, created = field_notes.create_note(session, user, payload)
    if not created:
        response.status_code = 200
    return note


@router.get("/{note_id}", response_model=FieldNoteOut)
def get_field_note(
    note_id: uuid.UUID,
    user: Annotated[UserAccount, Depends(current_user)],
    session: Annotated[Session, Depends(get_session)],
) -> FieldNoteOut:
    """Fetch a single field note owned by the current researcher."""
    return field_notes.get_note(session, user, note_id)


@router.patch("/{note_id}", response_model=FieldNoteOut)
def update_field_note(
    note_id: uuid.UUID,
    payload: FieldNoteUpdate,
    user: Annotated[UserAccount, Depends(current_user)],
    session: Annotated[Session, Depends(get_session)],
) -> FieldNoteOut:
    """Update title, body, coordinates or media attachments of a field note."""
    return field_notes.update_note(session, user, note_id, payload)


@router.delete("/{note_id}", status_code=204)
def delete_field_note(
    note_id: uuid.UUID,
    user: Annotated[UserAccount, Depends(current_user)],
    session: Annotated[Session, Depends(get_session)],
) -> Response:
    """Delete a field note and its attached media links."""
    field_notes.delete_note(session, user, note_id)
    return Response(status_code=204)


@router.post("/media/upload-url", response_model=FieldNoteUploadResponse, status_code=201)
def create_field_note_upload_url(
    payload: FieldNoteUploadRequest,
    user: Annotated[UserAccount, Depends(current_user)],
    session: Annotated[Session, Depends(get_session)],
) -> FieldNoteUploadResponse:
    """Issue a presigned upload URL for a photo or file attached to a field note."""
    return field_notes.request_upload(session, user, payload)
