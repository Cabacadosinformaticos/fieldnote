"""Tests for the study SSE event stream (/studies/{id}/events) and diff helpers."""

import asyncio
import inspect
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime, time, timedelta

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Activity, Entry, Participant, Prompt, Study, StudyMember, UserAccount
from app.models.enums import EntryType, ParticipantStatus, PromptStatus, StudyRole
from app.routers import events as events_router


def _bound_stream(monkeypatch, session: Session, cycles: int = 1) -> None:
    """Keep HTTP stream tests fast, bounded and able to read the uncommitted test transaction."""

    @contextmanager
    def _reuse_test_session():
        yield session

    monkeypatch.setattr(events_router, "_open_session", _reuse_test_session)
    monkeypatch.setattr(events_router, "POLL_INTERVAL_SECONDS", 0.0)
    monkeypatch.setattr(events_router, "COMMENT_INTERVAL_SECONDS", 0.0)
    monkeypatch.setattr(events_router, "MAX_POLL_CYCLES", cycles)


def _add_member(session: Session, study: Study, user: UserAccount, role=StudyRole.MEMBER) -> None:
    """Attach a user to a study so they can open the event stream."""
    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _make_activity(session: Session, study: Study) -> Activity:
    """Minimal activity helper needed because entries reference an activity_id."""
    activity = Activity(
        study_id=study.id,
        title="Walk",
        entry_types=[EntryType.TEXT.value],
        prompts_per_day=1,
        window_start=time(8, 0),
        window_end=time(20, 0),
        min_gap_minutes=30,
        expected_minutes=3,
    )
    session.add(activity)
    session.commit()
    return activity


def _make_entry(
    session: Session, participant: Participant, activity: Activity, received_at: datetime
) -> Entry:
    """Insert an entry with an explicit received_at cursor for replay/since filtering."""
    entry = Entry(
        participant_id=participant.id,
        activity_id=activity.id,
        entry_type=EntryType.TEXT,
        content_sha256="a" * 64,
        recorded_at=received_at - timedelta(seconds=5),
        received_at=received_at,
        body="A note",
    )
    session.add(entry)
    session.commit()
    return entry


def test_events_require_membership(
    client: TestClient, session: Session, make_user, make_study, bearer_headers
) -> None:
    """Unauthenticated callers get 401 and non-members get 403 on the SSE endpoint."""
    study = make_study()
    outsider = make_user()

    url = f"/api/v1/studies/{study.id}/events"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=bearer_headers(outsider)).status_code == 403


def test_stream_sends_existing_events_and_an_sse_comment(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Verify SSE headers, initial ': connected' / ': keep-alive' comments, and entry/participant replay."""
    _bound_stream(monkeypatch, session)

    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)
    received_at = datetime.now(UTC) - timedelta(minutes=1)
    entry = _make_entry(session, participant, activity, received_at)

    since = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    lines: list[str] = []
    with client.stream(
        "GET",
        f"/api/v1/studies/{study.id}/events",
        params={"since": since},
        headers=bearer_headers(user),
    ) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["cache-control"] == "no-store"
        for line in response.iter_lines():
            lines.append(line)
            text = "\n".join(lines)
            if (
                "event: entry.created" in text
                and "event: participant.created" in text
                and any(item.startswith(": keep-alive") for item in lines)
            ):
                break

    text = "\n".join(lines)
    assert ": connected" in text
    assert ": keep-alive" in text
    assert "event: entry.created" in text
    assert str(entry.id) in text
    assert str(participant.id) in text
    assert "event: participant.created" in text


def test_participant_state_changes_are_reported(
    session: Session, make_study, make_participant
) -> None:
    """Pin diff detection: status changes emit participant.updated once and then settle."""
    study = make_study()
    participant = make_participant(study, alias="P01")
    previous = {row.id: row.status for row in events_router._participant_rows(session, study.id)}

    participant.status = ParticipantStatus.ERASURE_SCHEDULED
    session.commit()
    changes, current = events_router._participant_changes(session, study.id, previous)

    assert len(changes) == 1
    event, payload = changes[0]
    assert event == "participant.updated"
    assert payload["participant_id"] == participant.id
    assert payload["alias"] == "P01"
    assert payload["status"] == ParticipantStatus.ERASURE_SCHEDULED
    assert current[participant.id] == ParticipantStatus.ERASURE_SCHEDULED

    again, _ = events_router._participant_changes(session, study.id, current)
    assert again == []


def test_new_participants_are_reported(session: Session, make_study, make_participant) -> None:
    """Newly enrolled participants absent from the previous snapshot emit participant.created."""
    study = make_study()
    make_participant(study, alias="P01")
    previous = {row.id: row.status for row in events_router._participant_rows(session, study.id)}

    make_participant(study, alias="P02")
    changes, _ = events_router._participant_changes(session, study.id, previous)

    assert len(changes) == 1
    assert changes[0][0] == "participant.created"
    assert changes[0][1]["alias"] == "P02"


def test_entries_of_a_participant_with_a_scheduled_erasure_are_not_streamed(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """Entries belonging to participants queued for erasure must stay hidden from the live feed."""
    _bound_stream(monkeypatch, session)

    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study, alias="P01")
    participant.status = ParticipantStatus.ERASURE_SCHEDULED
    session.commit()
    activity = _make_activity(session, study)
    entry = _make_entry(session, participant, activity, datetime.now(UTC) - timedelta(minutes=1))

    lines: list[str] = []
    with client.stream(
        "GET",
        f"/api/v1/studies/{study.id}/events",
        params={"since": (datetime.now(UTC) - timedelta(hours=1)).isoformat()},
        headers=bearer_headers(user),
    ) as response:
        for line in response.iter_lines():
            lines.append(line)
            if any(item.startswith(": keep-alive") for item in lines):
                break

    assert str(entry.id) not in "\n".join(lines)
    assert "event: entry.created" not in "\n".join(lines)


def test_unanswered_prompts_do_not_produce_entry_events(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    make_participant,
    bearer_headers,
    monkeypatch,
) -> None:
    """A SENT prompt without an entry must not emit a bogus entry.created event."""
    _bound_stream(monkeypatch, session)

    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)
    session.add(
        Prompt(
            participant_id=participant.id,
            activity_id=activity.id,
            plan_date=datetime.now(UTC).date(),
            occurrence=0,
            scheduled_at=datetime.now(UTC),
            status=PromptStatus.SENT,
        )
    )
    session.commit()

    lines: list[str] = []
    with client.stream(
        "GET",
        f"/api/v1/studies/{study.id}/events",
        params={"since": (datetime.now(UTC) - timedelta(hours=1)).isoformat()},
        headers=bearer_headers(user),
    ) as response:
        for line in response.iter_lines():
            lines.append(line)
            if any(item.startswith(": keep-alive") for item in lines):
                break

    assert "event: entry.created" not in "\n".join(lines)


def test_prompt_status_changes_are_reported_with_prompt_context(
    session: Session, make_study, make_participant
) -> None:
    """Prompt transitions emit prompt.updated carrying prompt, participant, and activity IDs."""
    study = make_study()
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)
    prompt = Prompt(
        participant_id=participant.id,
        activity_id=activity.id,
        plan_date=datetime.now(UTC).date(),
        occurrence=0,
        scheduled_at=datetime.now(UTC),
        status=PromptStatus.SENT,
    )
    session.add(prompt)
    session.commit()
    counts = events_router._prompt_status_counts(session, study.id)
    prompts = {
        row.id: (row.participant_id, row.activity_id, row.status)
        for row in events_router._prompt_rows(session, study.id)
    }

    prompt.status = PromptStatus.ANSWERED
    session.commit()
    changes, updated_counts, updated_prompts = events_router._prompt_changes(
        session, study.id, counts, prompts
    )

    assert len(changes) == 1
    event, payload = changes[0]
    assert event == "prompt.updated"
    assert payload == {
        "prompt_id": prompt.id,
        "participant_id": participant.id,
        "activity_id": activity.id,
        "status": PromptStatus.ANSWERED,
    }
    assert updated_counts != counts
    assert updated_prompts[prompt.id][2] == PromptStatus.ANSWERED


def test_async_event_stream_closes_after_the_connection_event(monkeypatch) -> None:
    """Guard against someone turning _event_stream back into a sync generator."""
    def initial_state(_study_id):
        return [], {}, {}, {}

    monkeypatch.setattr(events_router, "_initial_state", initial_state)

    async def exercise() -> None:
        stream = events_router._event_stream(uuid.uuid4(), None)
        assert await anext(stream) == ": connected\n\n"
        await stream.aclose()

    assert inspect.isasyncgenfunction(events_router._event_stream)
    asyncio.run(exercise())


def test_fifty_async_streams_can_advance_without_blocking_threads(monkeypatch) -> None:
    """Ensure 50 concurrent SSE generators yield ': connected' without exhausting the AnyIO thread pool."""
    def initial_state(_study_id):
        return [], {}, {}, {}

    async def fake_run_sync(function, *args, **kwargs):
        return function(*args, **kwargs)

    monkeypatch.setattr(events_router, "_initial_state", initial_state)
    monkeypatch.setattr(events_router.anyio.to_thread, "run_sync", fake_run_sync)

    async def exercise() -> None:
        streams = [events_router._event_stream(uuid.uuid4(), None) for _ in range(50)]
        events = await asyncio.gather(*(anext(stream) for stream in streams))
        assert events == [": connected\n\n"] * 50
        await asyncio.gather(*(stream.aclose() for stream in streams))

    assert inspect.isasyncgenfunction(events_router._event_stream)
    asyncio.run(exercise())


def test_async_event_stream_stops_when_the_client_disconnects(monkeypatch) -> None:
    """Stop polling immediately if the HTTP client already disconnected after ': connected'."""
    polls = 0

    def initial_state(_study_id):
        return [], {}, {}, {}

    def poll(*_args):
        nonlocal polls
        polls += 1
        return [], [], {}, [], {}, {}

    # Minimal Request stub; Starlette's real Request needs an ASGI receive queue.
    class DisconnectedRequest:
        async def is_disconnected(self) -> bool:
            return True

    monkeypatch.setattr(events_router, "_initial_state", initial_state)
    monkeypatch.setattr(events_router, "_poll", poll)

    async def exercise() -> list[str]:
        return [
            chunk
            async for chunk in events_router._event_stream(
                uuid.uuid4(), None, request=DisconnectedRequest()
            )
        ]

    assert asyncio.run(exercise()) == [": connected\n\n"]
    assert polls == 0
