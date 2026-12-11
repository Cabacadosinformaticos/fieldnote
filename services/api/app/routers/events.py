"""Asynchronous database-polled server-sent events for the study dashboard (FR-31, NFR-32).

The stream polls the database every second without holding a worker thread while idle. Events only
say what changed; the dashboard reads the details from the REST API.
"""

import asyncio
import json
import time
import uuid
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Annotated

import anyio
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.db import SessionLocal, get_session
from app.models import Entry, Participant, Prompt
from app.models.enums import ParticipantStatus, PromptStatus
from app.security.deps import StudyAccess, require_study_role
from app.services.entries_read import RESEARCHER_VISIBLE_STATUSES

router = APIRouter(prefix="/studies/{study_id}", tags=["events"])

POLL_INTERVAL_SECONDS = 1.0
COMMENT_INTERVAL_SECONDS = 20.0
BATCH_SIZE = 200
# Production streams stay open until the client disconnects; tests bound the loop via monkeypatch.
MAX_POLL_CYCLES: int | None = None

study_member = require_study_role()


def _sse(event: str, data: dict[str, object]) -> str:
    # Format one Server-Sent Event frame terminated by a blank line.
    return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"


def _as_utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _participant_rows(session: Session, study_id: uuid.UUID):
    # Ordered by id so initial snapshots and diff events stay deterministic.
    return session.execute(
        select(
            Participant.id,
            Participant.alias,
            Participant.status,
            Participant.entered_at,
            Participant.erasure_due_at,
        )
        .where(Participant.study_id == study_id)
        .order_by(Participant.id)
    ).all()


def _participant_payload(row) -> dict[str, object]:
    return {
        "participant_id": row.id,
        "alias": row.alias,
        "status": row.status,
        "erasure_due_at": row.erasure_due_at,
    }


def _participant_changes(
    session: Session,
    study_id: uuid.UUID,
    previous: dict[uuid.UUID, ParticipantStatus],
) -> tuple[list[tuple[str, dict[str, object]]], dict[uuid.UUID, ParticipantStatus]]:
    """Compare the current statuses with the last snapshot."""
    rows = _participant_rows(session, study_id)
    current = {row.id: row.status for row in rows}
    events: list[tuple[str, dict[str, object]]] = []
    for row in rows:
        if row.id not in previous:
            events.append(("participant.created", _participant_payload(row)))
        elif previous[row.id] != row.status:
            events.append(("participant.updated", _participant_payload(row)))
    return events, current


def _entries_after(
    session: Session,
    study_id: uuid.UUID,
    received_at: datetime,
    entry_id: uuid.UUID,
):
    """Fetch new researcher-visible entries strictly after the ``(received_at, id)`` cursor."""
    return session.execute(
        select(
            Entry.id,
            Entry.participant_id,
            Entry.recorded_at,
            Entry.received_at,
        )
        .join(Participant, Participant.id == Entry.participant_id)
        .where(
            Participant.study_id == study_id,
            Participant.status.in_(RESEARCHER_VISIBLE_STATUSES),
            # desempate pelo id para não saltar entradas no mesmo milissegundo
            or_(
                Entry.received_at > received_at,
                and_(Entry.received_at == received_at, Entry.id > entry_id),
            ),
        )
        .order_by(Entry.received_at, Entry.id)
        .limit(BATCH_SIZE)
    ).all()


def _prompt_status_counts(
    session: Session, study_id: uuid.UUID
) -> dict[tuple[uuid.UUID, PromptStatus], int]:
    rows = session.execute(
        select(Prompt.participant_id, Prompt.status, func.count())
        .join(Participant, Participant.id == Prompt.participant_id)
        .where(Participant.study_id == study_id)
        .group_by(Prompt.participant_id, Prompt.status)
    ).all()
    return {(participant_id, status): count for participant_id, status, count in rows}


def _prompt_rows(session: Session, study_id: uuid.UUID):
    return session.execute(
        select(Prompt.id, Prompt.participant_id, Prompt.activity_id, Prompt.status)
        .join(Participant, Participant.id == Prompt.participant_id)
        .where(Participant.study_id == study_id)
        .order_by(Prompt.id)
    ).all()


def _prompt_changes(
    session: Session,
    study_id: uuid.UUID,
    previous_counts: dict[tuple[uuid.UUID, PromptStatus], int],
    previous: dict[uuid.UUID, tuple[uuid.UUID, uuid.UUID, PromptStatus]],
) -> tuple[
    list[tuple[str, dict[str, object]]],
    dict[tuple[uuid.UUID, PromptStatus], int],
    dict[uuid.UUID, tuple[uuid.UUID, uuid.UUID, PromptStatus]],
]:
    # Prompt has no updated_at column, so per-participant status counts cheaply signal a change.
    counts = _prompt_status_counts(session, study_id)
    if counts == previous_counts:
        return [], counts, previous

    rows = _prompt_rows(session, study_id)
    current = {
        row.id: (row.participant_id, row.activity_id, row.status)
        for row in rows
    }
    events: list[tuple[str, dict[str, object]]] = []
    for row in rows:
        old = previous.get(row.id)
        if old is not None and old[2] == row.status:
            continue
        events.append(
            (
                "prompt.updated",
                {
                    "prompt_id": row.id,
                    "participant_id": row.participant_id,
                    "activity_id": row.activity_id,
                    "status": row.status,
                },
            )
        )
    return events, counts, current


@contextmanager
def _open_session() -> Iterator[Session]:
    """Open a short-lived poll session; tests override this to share the rollback transaction."""
    with SessionLocal() as session:
        yield session


def _initial_state(study_id: uuid.UUID):
    with _open_session() as session:
        try:
            participants = _participant_rows(session, study_id)
            statuses = {row.id: row.status for row in participants}
            counts = _prompt_status_counts(session, study_id)
            prompts = {
                row.id: (row.participant_id, row.activity_id, row.status)
                for row in _prompt_rows(session, study_id)
            }
            return participants, statuses, counts, prompts
        finally:
            session.rollback()


def _poll(
    study_id: uuid.UUID,
    cursor_at: datetime,
    cursor_id: uuid.UUID,
    previous_participants: dict[uuid.UUID, ParticipantStatus],
    previous_prompt_counts: dict[tuple[uuid.UUID, PromptStatus], int],
    previous_prompts: dict[uuid.UUID, tuple[uuid.UUID, uuid.UUID, PromptStatus]],
):
    with _open_session() as session:
        try:
            entries = _entries_after(session, study_id, cursor_at, cursor_id)
            participant_events, participant_statuses = _participant_changes(
                session, study_id, previous_participants
            )
            prompt_events, prompt_counts, prompts = _prompt_changes(
                session, study_id, previous_prompt_counts, previous_prompts
            )
            return (
                entries,
                participant_events,
                participant_statuses,
                prompt_events,
                prompt_counts,
                prompts,
            )
        finally:
            session.rollback()


async def _event_stream(
    study_id: uuid.UUID,
    since: datetime | None,
    request: Request | None = None,
) -> AsyncIterator[str]:
    """Stream SSE frames until the client disconnects, offloading DB reads to a worker thread."""
    if since is not None:
        since = _as_utc(since)

    initial, previous_participants, previous_prompt_counts, previous_prompts = (
        await anyio.to_thread.run_sync(_initial_state, study_id)
    )
    yield ": connected\n\n"
    if since is not None:
        for row in initial:
            if row.entered_at is not None and _as_utc(row.entered_at) > since:
                yield _sse("participant.created", _participant_payload(row))

    cursor_at = since if since is not None else datetime.now(UTC)
    cursor_id = uuid.UUID(int=0)
    last_comment = time.monotonic()

    cycles = 0
    while MAX_POLL_CYCLES is None or cycles < MAX_POLL_CYCLES:
        if request is not None and await request.is_disconnected():
            break
        await asyncio.sleep(POLL_INTERVAL_SECONDS)
        if request is not None and await request.is_disconnected():
            break
        cycles += 1
        (
            entries,
            participant_events,
            previous_participants,
            prompt_events,
            previous_prompt_counts,
            previous_prompts,
        ) = await anyio.to_thread.run_sync(
            _poll,
            study_id,
            cursor_at,
            cursor_id,
            previous_participants,
            previous_prompt_counts,
            previous_prompts,
        )
        for entry in entries:
            yield _sse(
                "entry.created",
                {
                    "entry_id": entry.id,
                    "participant_id": entry.participant_id,
                    "recorded_at": entry.recorded_at,
                    "received_at": entry.received_at,
                },
            )
        if entries:
            cursor_at = entries[-1].received_at
            cursor_id = entries[-1].id

        for event, payload in participant_events:
            yield _sse(event, payload)
        for event, payload in prompt_events:
            yield _sse(event, payload)

        if time.monotonic() - last_comment >= COMMENT_INTERVAL_SECONDS:
            # SSE comment frame keeps proxies from dropping idle connections.
            yield ": keep-alive\n\n"
            last_comment = time.monotonic()


@router.get("/events")
def events(
    study_id: uuid.UUID,
    request: Request,
    session: Annotated[Session, Depends(get_session)],
    _access: Annotated[StudyAccess, Depends(study_member)],
    since: Annotated[datetime | None, Query()] = None,
) -> StreamingResponse:
    """Open the SSE change stream for a study; ``X-Accel-Buffering: no`` disables proxy buffering."""
    # The dependency session has served authorization; the stream opens short-lived poll sessions.
    session.rollback()
    return StreamingResponse(
        _event_stream(study_id, since, request=request),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )
