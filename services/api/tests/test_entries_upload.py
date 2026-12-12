"""Tests for participant entry submission and presigned media upload URLs."""

import uuid
from datetime import UTC, date, datetime, time, timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Activity, AuditLog, Entry, MediaObject, OutboxEvent, Participant, Prompt
from app.models.enums import MediaStatus, ParticipantStatus, PromptStatus
from app.services import storage

DEVICE_TOKEN = "device-token-for-the-entry-tests"
UPLOAD_URL = "/api/v1/media/upload-url"
ENTRIES = "/api/v1/entries"
SHA_A = "a" * 64
SHA_B = "b" * 64


def device_headers(token: str = DEVICE_TOKEN) -> dict[str, str]:
    """Build the Device auth header expected by mobile entry routes."""
    return {"Authorization": f"Device {token}"}


def entry_payload(activity: Activity, **overrides: object) -> dict[str, object]:
    """Default valid text entry payload; tests override only the fields under test."""
    payload: dict[str, object] = {
        "id": str(uuid.uuid4()),
        "activity_id": str(activity.id),
        "entry_type": "text",
        "content_sha256": SHA_A,
        "recorded_at": "2026-11-01T10:00:00+00:00",
        "body": "A note",
    }
    payload.update(overrides)
    return payload


def upload_payload(entry_id: uuid.UUID | None = None, **overrides: object) -> dict[str, object]:
    """Default upload-url request body for a 1 KiB JPEG."""
    payload: dict[str, object] = {
        "entry_id": str(entry_id or uuid.uuid4()),
        "mime_type": "image/jpeg",
        "size_bytes": 1024,
        "sha256": "c" * 64,
    }
    payload.update(overrides)
    return payload


@pytest.fixture
def study(make_study):
    """Default study shared across the entry upload tests."""
    return make_study()


@pytest.fixture
def participant(study, make_participant):
    """Active participant bound to DEVICE_TOKEN for header convenience."""
    return make_participant(study, device_token=DEVICE_TOKEN)


@pytest.fixture
def make_activity(session: Session, study):
    """Factory for study activities with configurable capture flags and daily caps."""
    def _make_activity(
        entry_types: tuple[str, ...] = ("text",),
        *,
        options: dict[str, object] | None = None,
        capture_location: bool = False,
        track_route: bool = False,
        allow_free_entries: bool = True,
        max_free_entries_per_day: int | None = None,
    ) -> Activity:
        activity = Activity(
            study_id=study.id,
            title="An activity",
            entry_types=list(entry_types),
            options=options,
            prompts_per_day=1,
            window_start=time(8, 0),
            window_end=time(20, 0),
            min_gap_minutes=30,
            capture_location=capture_location,
            track_route=track_route,
            allow_free_entries=allow_free_entries,
            max_free_entries_per_day=max_free_entries_per_day,
            expected_minutes=5,
        )
        session.add(activity)
        session.commit()
        return activity

    return _make_activity


@pytest.fixture
def activity(make_activity) -> Activity:
    """Default text-only activity."""
    return make_activity()


@pytest.fixture
def make_prompt(session: Session):
    """Create and commit a prompt row in a given status so entry submission can reference it."""
    def _make_prompt(
        participant: Participant,
        activity: Activity,
        status: PromptStatus = PromptStatus.SENT,
        *,
        scheduled_at: datetime | None = datetime(2026, 11, 1, 10, 0, tzinfo=UTC),
        occurrence: int = 0,
    ) -> Prompt:
        prompt = Prompt(
            activity_id=activity.id,
            participant_id=participant.id,
            plan_date=date(2026, 11, 1),
            occurrence=occurrence,
            scheduled_at=scheduled_at,
            status=status,
        )
        session.add(prompt)
        session.commit()
        return prompt

    return _make_prompt


@pytest.fixture
def make_media(session: Session, participant):
    """Create a MediaObject row before the entry exists, matching the two-step upload flow."""
    def _make_media(
        entry_id: uuid.UUID,
        *,
        mime_type: str = "image/jpeg",
        status: MediaStatus = MediaStatus.PENDING,
        owner: Participant | None = None,
    ) -> MediaObject:
        media_id = uuid.uuid4()
        owner_id = (owner or participant).id
        # entry_id stays NULL until POST /entries links the uploaded object.
        media = MediaObject(
            id=media_id,
            entry_id=None,
            object_key=storage.upload_object_key(owner_id, entry_id, media_id),
            mime_type=mime_type,
            size_bytes=1024,
            sha256=SHA_B,
            status=status,
        )
        session.add(media)
        session.commit()
        return media

    return _make_media


def test_upload_url_is_signed_for_the_public_media_path(
    client: TestClient, session: Session, participant: Participant
) -> None:
    """Pin presigned PUT shape, public /media/ proxy path, expiry, and audit trail."""
    entry_id = uuid.uuid4()

    response = client.post(UPLOAD_URL, headers=device_headers(), json=upload_payload(entry_id))

    assert response.status_code == 201
    body = response.json()
    assert body["method"] == "PUT"
    assert body["headers"] == {"Content-Type": "image/jpeg", "Content-Length": "1024"}

    media = session.get(MediaObject, uuid.UUID(body["media_object_id"]))
    assert media is not None
    assert media.status == MediaStatus.PENDING
    assert media.entry_id is None
    assert media.mime_type == "image/jpeg"
    assert media.size_bytes == 1024
    assert media.sha256 == "c" * 64
    assert media.object_key == storage.upload_object_key(participant.id, entry_id, media.id)

    # Check the SigV4 query parameters directly so a broken endpoint or missing signed header fails loudly.
    url = urlsplit(body["upload_url"])
    assert f"{url.scheme}://{url.netloc}" == "http://127.0.0.1:8080"
    assert url.path == f"/media/{media.object_key}"
    query = parse_qs(url.query)
    assert query["X-Amz-Expires"] == ["600"]
    signed_headers = query["X-Amz-SignedHeaders"][0]
    assert "content-type" in signed_headers
    assert "content-length" in signed_headers
    assert query["X-Amz-Signature"][0]

    expires_at = datetime.fromisoformat(body["expires_at"])
    assert timedelta(minutes=9) < expires_at - datetime.now(UTC) <= timedelta(minutes=10)

    audit = session.scalars(
        select(AuditLog).where(AuditLog.action == "media_upload_url_issued")
    ).one()
    assert audit.actor_id == participant.id
    assert audit.target == str(media.id)


@pytest.mark.parametrize(
    ("mime_type", "size_bytes", "code"),
    [
        ("application/pdf", 1024, "unsupported_media_type"),
        ("image/svg+xml", 1024, "unsupported_media_type"),
        ("image/jpeg", 26 * 1024 * 1024, "media_too_large"),
    ],
)
def test_upload_url_refuses_unsupported_types_and_sizes(
    client: TestClient,
    session: Session,
    participant: Participant,
    mime_type: str,
    size_bytes: int,
    code: str,
) -> None:
    """Reject disallowed MIME types (like SVG/PDF) and files over 25 MiB before creating DB rows."""
    response = client.post(
        UPLOAD_URL,
        headers=device_headers(),
        json=upload_payload(mime_type=mime_type, size_bytes=size_bytes),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == code
    assert session.scalar(select(func.count()).select_from(MediaObject)) == 0


def test_upload_url_requires_an_active_participant(
    client: TestClient, session: Session, participant: Participant
) -> None:
    """Pending-approval participants cannot reserve media storage yet."""
    participant.status = ParticipantStatus.PENDING_APPROVAL
    session.commit()

    response = client.post(UPLOAD_URL, headers=device_headers(), json=upload_payload())

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "participant_not_active"
    assert session.scalar(select(func.count()).select_from(MediaObject)) == 0


def test_upload_url_requires_a_device_token(client: TestClient) -> None:
    """Unauthenticated requests to media/upload-url must fail with 401."""
    response = client.post(UPLOAD_URL, json=upload_payload())

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_authenticated"


def test_submit_entry_marks_the_prompt_answered_and_writes_the_outbox(
    client: TestClient,
    session: Session,
    participant: Participant,
    activity: Activity,
    make_prompt,
) -> None:
    """Pin the happy-path transaction: persist entry, flip prompt to ANSWERED, enqueue outbox, audit."""
    prompt = make_prompt(participant, activity)
    payload = entry_payload(activity, prompt_id=str(prompt.id))

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["id"] == payload["id"]
    assert body["duplicate"] is False
    assert body["received_at"]

    entry = session.get(Entry, uuid.UUID(str(payload["id"])))
    assert entry is not None
    assert entry.participant_id == participant.id
    assert entry.prompt_id == prompt.id
    assert entry.activity_id == activity.id
    assert entry.body == "A note"
    assert entry.content_sha256 == SHA_A
    assert entry.recorded_at == datetime(2026, 11, 1, 10, 0, tzinfo=UTC)
    assert entry.received_at is not None

    session.refresh(prompt)
    assert prompt.status == PromptStatus.ANSWERED

    events = session.scalars(select(OutboxEvent).order_by(OutboxEvent.id)).all()
    assert [event.event_type for event in events] == ["entry.created"]
    event_payload = events[0].payload
    assert event_payload["entry_id"] == payload["id"]
    assert event_payload["participant_id"] == str(participant.id)
    assert event_payload["study_id"] == str(participant.study_id)
    assert event_payload["entry_type"] == "text"
    assert event_payload["recorded_at"] == "2026-11-01T10:00:00+00:00"

    audit = session.scalars(select(AuditLog).where(AuditLog.action == "entry_created")).one()
    assert audit.actor_id == participant.id
    assert audit.target == payload["id"]


def test_media_entry_links_files_and_enqueues_processing(
    client: TestClient,
    session: Session,
    monkeypatch,
    participant: Participant,
    make_activity,
    make_prompt,
    make_media,
) -> None:
    """Confirm photo submission binds the MediaObject to the entry and emits media.process before entry.created."""
    activity = make_activity(("photo",))
    prompt = make_prompt(participant, activity)
    entry_id = uuid.uuid4()
    media = make_media(entry_id)
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    payload = entry_payload(
        activity,
        id=str(entry_id),
        entry_type="photo",
        prompt_id=str(prompt.id),
        body=None,
        media_object_ids=[str(media.id)],
    )

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200
    session.refresh(media)
    assert media.entry_id == entry_id
    assert media.status == MediaStatus.UPLOADED

    events = session.scalars(select(OutboxEvent).order_by(OutboxEvent.id)).all()
    assert [event.event_type for event in events] == ["media.process", "entry.created"]
    media_event = events[0].payload
    assert media_event == {
        "media_object_id": str(media.id),
        "object_key": media.object_key,
        "mime_type": "image/jpeg",
    }


def test_resend_with_the_same_id_and_hash_returns_200_without_new_events(
    client: TestClient,
    session: Session,
    participant: Participant,
    activity: Activity,
) -> None:
    """Offline retries with the same UUID and content hash must be idempotent and skip outbox writes."""
    payload = entry_payload(activity)

    first = client.post(ENTRIES, headers=device_headers(), json=payload)
    second = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert first.status_code == 200
    assert first.json()["duplicate"] is False
    assert second.status_code == 200
    assert second.json()["duplicate"] is True
    assert session.scalar(select(func.count()).select_from(Entry)) == 1
    assert session.scalar(select(func.count()).select_from(OutboxEvent)) == 1


def test_resend_with_a_different_hash_returns_409(
    client: TestClient,
    session: Session,
    participant: Participant,
    activity: Activity,
) -> None:
    """Prevent silent overwrites when an entry ID is retried with altered content."""
    payload = entry_payload(activity)
    client.post(ENTRIES, headers=device_headers(), json=payload)

    conflict = client.post(
        ENTRIES,
        headers=device_headers(),
        json={**payload, "content_sha256": "d" * 64},
    )

    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "entry_conflict"
    entry = session.get(Entry, uuid.UUID(str(payload["id"])))
    assert entry is not None
    assert entry.content_sha256 == SHA_A


def test_another_participant_reusing_the_id_gets_409(
    client: TestClient,
    session: Session,
    study,
    participant: Participant,
    make_participant,
    activity: Activity,
) -> None:
    """Cross-participant UUID collision must fail with 409 rather than leaking or overwriting."""
    other = make_participant(study, device_token="another-device-token", alias="P02")
    payload = entry_payload(activity)
    client.post(ENTRIES, headers=device_headers(), json=payload)

    response = client.post(ENTRIES, headers=device_headers("another-device-token"), json=payload)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "entry_conflict"
    assert other.id != participant.id


@pytest.mark.parametrize(
    "status",
    [
        ParticipantStatus.PENDING_APPROVAL,
        ParticipantStatus.WITHDRAWN,
        ParticipantStatus.ERASURE_SCHEDULED,
    ],
)
def test_entry_is_refused_for_a_non_active_participant(
    client: TestClient,
    session: Session,
    participant: Participant,
    activity: Activity,
    status: ParticipantStatus,
) -> None:
    """Non-active participants (pending, withdrawn, erasure-scheduled) cannot submit entries."""
    participant.status = status
    session.commit()

    response = client.post(ENTRIES, headers=device_headers(), json=entry_payload(activity))

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "participant_not_active"
    assert session.scalar(select(func.count()).select_from(Entry)) == 0
    assert session.scalar(select(func.count()).select_from(OutboxEvent)) == 0


def test_entry_type_must_be_accepted_by_the_activity(
    client: TestClient, participant: Participant, activity: Activity
) -> None:
    """Reject entry types that the target activity configuration does not enable."""
    response = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, entry_type="photo", media_object_ids=[str(uuid.uuid4())]),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "entry_type_not_allowed"


def test_location_is_refused_when_the_activity_does_not_request_it(
    client: TestClient,
    session: Session,
    participant: Participant,
    make_activity,
) -> None:
    """Refuse GPS coordinates when capture_location is false so unwanted PII never lands in DB."""
    activity = make_activity(("text",))
    payload = entry_payload(activity, latitude=38.7, longitude=-9.1)

    refused = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "location_not_requested"
    assert session.scalar(select(func.count()).select_from(Entry)) == 0


def test_location_is_stored_when_the_activity_requests_it(
    client: TestClient,
    session: Session,
    participant: Participant,
    make_activity,
) -> None:
    """Persist lat/lon when the activity explicitly opted into location capture."""
    activity = make_activity(("text",), capture_location=True)
    payload = entry_payload(activity, latitude=38.7, longitude=-9.1)

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200
    entry = session.get(Entry, uuid.UUID(str(payload["id"])))
    assert entry is not None
    assert entry.latitude == 38.7
    assert entry.longitude == -9.1


def _weather(fetched_at: str = "2026-11-01T10:00:00Z") -> dict[str, object]:
    """Minimal valid Open-Meteo snapshot matching the entry schema."""
    return {
        "temperature_c": 14.5,
        "precipitation_mm": 0,
        "wind_kmh": 12,
        "weather_code": 0,
        "source": "open-meteo",
        "fetched_at": fetched_at,
    }


def test_weather_and_gallery_photo_are_stored_when_valid(
    client: TestClient,
    session: Session,
    participant: Participant,
    make_activity,
    make_media,
    monkeypatch,
) -> None:
    """Pin valid weather snapshot + gallery photo metadata persistence (from_gallery and captured_at)."""
    activity = make_activity(("photo",), capture_location=True)
    entry_id = uuid.uuid4()
    media = make_media(entry_id)
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    payload = entry_payload(
        activity,
        id=str(entry_id),
        entry_type="photo",
        body=None,
        media_object_ids=[str(media.id)],
        latitude=38.7,
        longitude=-9.1,
        weather=_weather(),
        from_gallery=True,
        captured_at="2026-11-01T09:30:00+00:00",
    )

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200, response.text
    entry = session.get(Entry, entry_id)
    assert entry is not None
    assert entry.weather is not None
    assert entry.weather["temperature_c"] == 14.5
    assert entry.weather["source"] == "open-meteo"
    assert datetime.fromisoformat(
        str(entry.weather["fetched_at"]).replace("Z", "+00:00")
    ) == datetime(2026, 11, 1, 10, 0, tzinfo=UTC)
    assert entry.from_gallery is True
    assert entry.captured_at == datetime(2026, 11, 1, 9, 30, tzinfo=UTC)


def test_weather_without_location_is_refused(
    client: TestClient, participant: Participant, activity: Activity
) -> None:
    """Weather payload without coordinates makes no sense and is rejected."""
    response = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, weather=_weather()),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "weather_requires_location"


def test_weather_outside_recording_window_is_refused(
    client: TestClient,
    participant: Participant,
    make_activity,
) -> None:
    """Weather fetched more than 15 minutes away from recorded_at is rejected as stale."""
    activity = make_activity(("text",), capture_location=True)
    payload = entry_payload(
        activity,
        latitude=38.7,
        longitude=-9.1,
        weather=_weather("2026-11-01T10:16:00+00:00"),  # 16 min after 10:00 -> just outside window
    )

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "weather_out_of_window"


def test_gallery_flag_is_refused_for_text_entries(
    client: TestClient, participant: Participant, activity: Activity
) -> None:
    """from_gallery only applies to photo/video/audio media, never plain text."""
    response = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, from_gallery=True),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "gallery_not_allowed"


def test_captured_at_without_gallery_flag_is_refused(
    client: TestClient, participant: Participant, activity: Activity
) -> None:
    """captured_at is meaningless unless from_gallery=True."""
    response = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, captured_at="2026-11-01T09:30:00+00:00"),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "captured_at_invalid"


def test_captured_at_after_recording_window_is_refused(
    client: TestClient,
    participant: Participant,
    make_activity,
    make_media,
    monkeypatch,
) -> None:
    """Gallery media cannot claim a capture timestamp in the future relative to recorded_at."""
    activity = make_activity(("photo",))
    entry_id = uuid.uuid4()
    media = make_media(entry_id)
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    payload = entry_payload(
        activity,
        id=str(entry_id),
        entry_type="photo",
        body=None,
        media_object_ids=[str(media.id)],
        from_gallery=True,
        captured_at="2026-11-01T10:05:01+00:00",
    )

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "captured_at_invalid"


def _route_point(seconds: int = 0, **overrides: object) -> dict[str, object]:
    """Build a single GPS breadcrumb offset from the default 10:00 UTC recorded_at."""
    point: dict[str, object] = {
        "lat": 38.7,
        "lon": -9.1,
        "t": (datetime(2026, 11, 1, 10, 0, tzinfo=UTC) + timedelta(seconds=seconds)).isoformat(),
        "acc": 5,
    }
    point.update(overrides)
    return point


def test_route_is_stored_when_the_activity_requests_it(
    client: TestClient,
    session: Session,
    participant: Participant,
    make_activity,
) -> None:
    """Store GPS route breadcrumbs (including optional null accuracy) when track_route is enabled."""
    activity = make_activity(("text",), track_route=True)
    payload = entry_payload(activity, route=[_route_point(), _route_point(30, acc=None)])

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200, response.text
    entry = session.get(Entry, uuid.UUID(str(payload["id"])))
    assert entry is not None
    assert entry.route[0]["lat"] == 38.7
    assert entry.route[1]["acc"] is None


def test_route_is_refused_when_the_activity_does_not_request_it(
    client: TestClient, session: Session, participant: Participant, activity: Activity
) -> None:
    """Reject route payloads when track_route is false so stray GPS tracks are not kept."""
    payload = entry_payload(activity, route=[_route_point()])

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "route_not_requested"
    assert session.scalar(select(func.count()).select_from(Entry)) == 0


# Bounds check: -6h - 1s (-21601) and +2m + 1s (121) relative to recorded_at.
@pytest.mark.parametrize("seconds", [-21_601, 121])
def test_route_points_outside_recording_window_are_refused(
    client: TestClient,
    participant: Participant,
    make_activity,
    seconds: int,
) -> None:
    """Route points outside [-6h, +2min] around recorded_at are rejected."""
    activity = make_activity(("text",), track_route=True)
    payload = entry_payload(activity, route=[_route_point(seconds)])

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "route_out_of_window"


def test_decreasing_route_timestamps_fail_schema_validation(
    client: TestClient, participant: Participant, make_activity
) -> None:
    """Route points must be monotonically non-decreasing in time."""
    activity = make_activity(("text",), track_route=True)
    payload = entry_payload(activity, route=[_route_point(1), _route_point(0)])

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_more_than_two_thousand_route_points_fail_schema_validation(
    client: TestClient, participant: Participant, make_activity
) -> None:
    """Cap route length at 2000 points to keep JSONB rows and exports bounded."""
    activity = make_activity(("text",), track_route=True)
    payload = entry_payload(activity, route=[_route_point() for _ in range(2001)])

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


@pytest.mark.parametrize("mime_types", [("image/png",), ("image/png", "image/jpeg")])
def test_drawing_accepts_png_with_one_optional_image(
    client: TestClient,
    participant: Participant,
    make_activity,
    make_media,
    monkeypatch,
    mime_types: tuple[str, ...],
) -> None:
    """Drawings require the canvas PNG and allow at most one background reference image."""
    activity = make_activity(("drawing",))
    entry_id = uuid.uuid4()
    media = [make_media(entry_id, mime_type=mime_type) for mime_type in mime_types]
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    payload = entry_payload(
        activity,
        id=str(entry_id),
        entry_type="drawing",
        body=None,
        media_object_ids=[str(item.id) for item in media],
    )

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200


@pytest.mark.parametrize(
    "mime_types",
    [
        ("image/jpeg",),
        ("image/png", "image/png"),
        ("image/png", "image/jpeg", "image/webp"),
        ("image/png", "text/plain"),
    ],
)
def test_drawing_rejects_invalid_media_combinations(
    client: TestClient,
    participant: Participant,
    make_activity,
    make_media,
    monkeypatch,
    mime_types: tuple[str, ...],
) -> None:
    """Reject drawings missing the PNG, carrying two PNGs, >2 files, or non-image attachments."""
    activity = make_activity(("drawing",))
    entry_id = uuid.uuid4()
    media = [make_media(entry_id, mime_type=mime_type) for mime_type in mime_types]
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    payload = entry_payload(
        activity,
        id=str(entry_id),
        entry_type="drawing",
        body=None,
        media_object_ids=[str(item.id) for item in media],
    )

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "drawing_media_invalid"


def test_drawing_without_media_returns_media_required(
    client: TestClient, participant: Participant, make_activity
) -> None:
    """A drawing entry with no attached media cannot pass as text-only."""
    activity = make_activity(("drawing",))
    payload = entry_payload(activity, entry_type="drawing", body="Only a text note")

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "media_required"


def test_entry_is_refused_when_the_media_file_was_not_uploaded(
    client: TestClient,
    session: Session,
    monkeypatch,
    participant: Participant,
    make_activity,
    make_media,
) -> None:
    """If the PUT to S3/MinIO never happened, return 409 and leave MediaObject PENDING."""
    activity = make_activity(("photo",))
    entry_id = uuid.uuid4()
    media = make_media(entry_id)
    monkeypatch.setattr(storage, "object_exists", lambda _key: False)
    payload = entry_payload(
        activity,
        id=str(entry_id),
        entry_type="photo",
        body=None,
        media_object_ids=[str(media.id)],
    )

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "media_not_uploaded"
    assert session.scalar(select(func.count()).select_from(Entry)) == 0
    assert session.scalar(select(func.count()).select_from(OutboxEvent)) == 0
    session.refresh(media)
    assert media.entry_id is None
    assert media.status == MediaStatus.PENDING


def test_media_of_another_participant_cannot_be_attached(
    client: TestClient,
    session: Session,
    monkeypatch,
    study,
    participant: Participant,
    make_participant,
    make_activity,
    make_media,
) -> None:
    """Stop a participant from attaching someone else's MediaObject ID by guessing UUIDs."""
    other = make_participant(study, device_token="another-device-token", alias="P02")
    activity = make_activity(("photo",))
    entry_id = uuid.uuid4()
    media = make_media(entry_id, owner=other)
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    payload = entry_payload(
        activity,
        id=str(entry_id),
        entry_type="photo",
        body=None,
        media_object_ids=[str(media.id)],
    )

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "media_object_not_found"
    assert session.scalar(select(func.count()).select_from(Entry)) == 0


def test_scale_entry_keeps_the_scale_as_shown(
    client: TestClient,
    session: Session,
    participant: Participant,
    make_activity,
) -> None:
    """Snapshot scale_shown on the entry so later activity edits don't rewrite past meanings."""
    scale = {
        "scale_type": "numbers",
        "points": 5,
        "low_label": "Not at all",
        "high_label": "Very much",
    }
    activity = make_activity(("scale",), options=scale)
    payload = entry_payload(activity, entry_type="scale", body=None, value=4, scale_shown=scale)

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200
    entry = session.get(Entry, uuid.UUID(str(payload["id"])))
    assert entry is not None
    assert entry.value == 4
    assert entry.scale_shown == scale


def test_eleven_point_numbers_scale_accepts_zero(
    client: TestClient,
    session: Session,
    participant: Participant,
    make_activity,
) -> None:
    """11-point scales are 0..10 (not 1..11); zero caught us off guard once with falsy checks."""
    scale = {"scale_type": "numbers", "points": 11, "low_label": "None", "high_label": "A lot"}
    activity = make_activity(("scale",), options=scale)
    payload = entry_payload(activity, entry_type="scale", body=None, value=0, scale_shown=scale)

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200
    entry = session.get(Entry, uuid.UUID(str(payload["id"])))
    assert entry is not None
    assert entry.value == 0


def test_scale_value_must_fit_the_scale(
    client: TestClient, participant: Participant, make_activity
) -> None:
    """Reject out-of-range numeric scale answers against the activity's configured points."""
    scale = {"scale_type": "numbers", "points": 5, "low_label": "Low", "high_label": "High"}
    activity = make_activity(("scale",), options=scale)
    payload = entry_payload(activity, entry_type="scale", body=None, value=9, scale_shown=scale)

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "scale_value_out_of_range"


def test_choice_entry_must_match_configured_option(
    client: TestClient, session: Session, participant: Participant, make_activity
) -> None:
    """Trim surrounding whitespace and accept configured choice options."""
    activity = make_activity(("choice",), options={"choices": ["Park", "Street"]})
    payload = entry_payload(activity, entry_type="choice", body=None, choice="  Park  ")

    response = client.post(ENTRIES, headers=device_headers(), json=payload)

    assert response.status_code == 200
    entry = session.get(Entry, uuid.UUID(str(payload["id"])))
    assert entry is not None
    assert entry.choice == "Park"


def test_choice_entry_outside_configured_options_is_refused(
    client: TestClient, participant: Participant, make_activity
) -> None:
    """Refuse arbitrary choice strings when the activity defines an explicit option list."""
    activity = make_activity(("choice",), options={"choices": ["Park", "Street"]})

    response = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, entry_type="choice", body=None, choice="Beach"),
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "choice_invalid"


def test_legacy_choice_activity_accepts_non_empty_text_up_to_80_characters(
    client: TestClient, session: Session, participant: Participant, make_activity
) -> None:
    """Activities created before choices lists existed still accept free choice text up to 80 chars."""
    activity = make_activity(("choice",))
    too_long = entry_payload(
        activity,
        entry_type="choice",
        body=None,
        choice=" " + "x" * 81 + " ",
    )
    refused = client.post(ENTRIES, headers=device_headers(), json=too_long)
    assert refused.status_code == 422
    assert refused.json()["error"]["code"] == "choice_invalid"

    payload = entry_payload(activity, entry_type="choice", body=None, choice=" legacy ")
    response = client.post(ENTRIES, headers=device_headers(), json=payload)
    assert response.status_code == 200
    entry = session.get(Entry, uuid.UUID(str(payload["id"])))
    assert entry is not None
    assert entry.choice == "legacy"


def test_prompt_of_another_participant_is_refused(
    client: TestClient,
    study,
    participant: Participant,
    make_participant,
    activity: Activity,
    make_prompt,
) -> None:
    """Do not let one participant answer or discover another participant's prompt_id."""
    other = make_participant(study, device_token="another-device-token", alias="P02")
    prompt = make_prompt(other, activity)

    response = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, prompt_id=str(prompt.id)),
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "prompt_not_found"


def test_free_entries_respect_the_daily_cap(
    client: TestClient,
    participant: Participant,
    make_activity,
) -> None:
    """Enforce max_free_entries_per_day per participant while still allowing idempotent resends."""
    activity = make_activity(
        ("text",),
        allow_free_entries=True,
        max_free_entries_per_day=1,
    )
    now_iso = datetime.now(UTC).isoformat()

    first_payload = entry_payload(activity, recorded_at=now_iso)
    accepted = client.post(ENTRIES, headers=device_headers(), json=first_payload)
    refused = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, recorded_at=now_iso),
    )

    assert accepted.status_code == 200
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "free_entry_limit_reached"

    # Idempotent resend of the accepted entry still succeeds once today's cap is full.
    resend = client.post(ENTRIES, headers=device_headers(), json=first_payload)
    assert resend.status_code == 200
    assert resend.json()["duplicate"] is True


def test_late_free_entry_for_yesterday_is_accepted_over_the_cap(
    client: TestClient,
    study,
    participant: Participant,
    make_participant,
    make_activity,
) -> None:
    """Offline entries recorded yesterday shouldn't eat today's free-entry quota (and quotas are per participant)."""
    activity = make_activity(
        ("text",),
        allow_free_entries=True,
        max_free_entries_per_day=1,
    )
    other = make_participant(study, device_token="other-free-token", alias="P02")
    now = datetime.now(UTC)

    today_entry = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, recorded_at=now.isoformat()),
    )
    yesterday_first = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, recorded_at=(now - timedelta(days=1)).isoformat()),
    )
    yesterday_second = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, recorded_at=(now - timedelta(days=1)).isoformat()),
    )
    other_today = client.post(
        ENTRIES,
        headers=device_headers("other-free-token"),
        json=entry_payload(activity, recorded_at=now.isoformat()),
    )

    assert today_entry.status_code == 200, today_entry.text
    assert yesterday_first.status_code == 200, yesterday_first.text
    assert yesterday_second.status_code == 200, yesterday_second.text
    assert other_today.status_code == 200, other_today.text
    assert other.id != participant.id


def test_future_recorded_at_is_clamped_to_today_for_the_free_cap(
    client: TestClient,
    session: Session,
    participant: Participant,
    make_activity,
) -> None:
    """Clamp future recorded_at values to today so a skewed phone clock cannot bypass the daily cap."""
    activity = make_activity(
        ("text",),
        allow_free_entries=True,
        max_free_entries_per_day=1,
    )
    now = datetime.now(UTC)
    future = now + timedelta(days=3)  # o servidor não confia no relógio do telemóvel para o limite diário

    # An earlier receipt day does not exclude today's recorded_at from today's cap.
    session.add(
        Entry(
            participant_id=participant.id,
            activity_id=activity.id,
            entry_type="text",
            content_sha256=SHA_B,
            recorded_at=now,
            received_at=now - timedelta(days=1),
            body="Recorded today, arrived early",
        )
    )
    session.commit()

    clamped_refused = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(activity, recorded_at=future.isoformat()),
    )
    assert clamped_refused.status_code == 409
    assert clamped_refused.json()["error"]["code"] == "free_entry_limit_reached"

    # A future timestamp accepted first is stored as today and blocks a second entry today.
    second_activity = make_activity(
        ("text",),
        allow_free_entries=True,
        max_free_entries_per_day=1,
    )
    future_accepted = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(second_activity, recorded_at=future.isoformat()),
    )
    today_after_future = client.post(
        ENTRIES,
        headers=device_headers(),
        json=entry_payload(second_activity, recorded_at=now.isoformat()),
    )
    assert future_accepted.status_code == 200, future_accepted.text
    assert today_after_future.status_code == 409
    assert today_after_future.json()["error"]["code"] == "free_entry_limit_reached"


def test_free_entries_are_refused_when_the_activity_does_not_allow_them(
    client: TestClient, participant: Participant, make_activity
) -> None:
    """Unprompted entries are forbidden unless allow_free_entries is enabled on the activity."""
    activity = make_activity(("text",), allow_free_entries=False)

    response = client.post(ENTRIES, headers=device_headers(), json=entry_payload(activity))

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "free_entries_not_allowed"


def test_second_entry_for_an_answered_prompt_is_refused_but_resend_is_duplicate(
    client: TestClient,
    session: Session,
    participant: Participant,
    activity: Activity,
    make_prompt,
) -> None:
    """Pin prompt single-answer enforcement vs. idempotent retry of the winning entry ID."""
    prompt = make_prompt(participant, activity, status=PromptStatus.SENT)
    first_payload = entry_payload(activity, prompt_id=str(prompt.id))
    second_payload = entry_payload(activity, prompt_id=str(prompt.id))

    first = client.post(ENTRIES, headers=device_headers(), json=first_payload)
    assert first.status_code == 200
    assert first.json()["duplicate"] is False

    # A different UUID answering the same prompt must fail with 409.
    second = client.post(ENTRIES, headers=device_headers(), json=second_payload)
    assert second.status_code == 409
    assert second.json()["error"]["code"] == "prompt_already_answered"
    assert session.scalar(select(func.count()).select_from(Entry)) == 1

    # Resending the first entry id stays idempotent even after the prompt is ANSWERED.
    resend = client.post(ENTRIES, headers=device_headers(), json=first_payload)
    assert resend.status_code == 200
    assert resend.json()["duplicate"] is True
    assert resend.json()["id"] == first_payload["id"]


def test_unplanned_and_far_future_planned_prompts_are_refused(
    client: TestClient,
    session: Session,
    participant: Participant,
    activity: Activity,
    make_prompt,
) -> None:
    """Refuse answers to UNPLANNED prompts or PLANNED prompts not yet within the delivery window."""
    unplanned = make_prompt(
        participant, activity, status=PromptStatus.UNPLANNED, scheduled_at=None, occurrence=0
    )
    future_planned = make_prompt(
        participant,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=datetime.now(UTC) + timedelta(minutes=10),
        occurrence=1,
    )
    unscheduled_planned = make_prompt(
        participant, activity, status=PromptStatus.PLANNED, scheduled_at=None, occurrence=2
    )

    for prompt in (unplanned, future_planned, unscheduled_planned):
        response = client.post(
            ENTRIES,
            headers=device_headers(),
            json=entry_payload(activity, prompt_id=str(prompt.id)),
        )
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "prompt_not_open"

    assert session.scalar(select(func.count()).select_from(Entry)) == 0


def test_due_planned_prompt_and_expired_prompt_are_accepted(
    client: TestClient,
    session: Session,
    participant: Participant,
    activity: Activity,
    make_prompt,
) -> None:
    """Accept near-due PLANNED prompts (clock skew tolerance) and late answers to EXPIRED prompts."""
    due_planned = make_prompt(
        participant,
        activity,
        status=PromptStatus.PLANNED,
        scheduled_at=datetime.now(UTC) + timedelta(seconds=30),  # within the 1-min skew tolerance
        occurrence=0,
    )
    expired = make_prompt(
        participant,
        activity,
        status=PromptStatus.EXPIRED,
        scheduled_at=datetime.now(UTC) - timedelta(hours=2),
        occurrence=1,
    )

    for prompt in (due_planned, expired):
        response = client.post(
            ENTRIES,
            headers=device_headers(),
            json=entry_payload(activity, prompt_id=str(prompt.id)),
        )
        assert response.status_code == 200, response.text
        session.refresh(prompt)
        assert prompt.status == PromptStatus.ANSWERED


def test_two_different_uuids_for_the_same_prompt_only_accept_the_first(
    client: TestClient,
    session: Session,
    participant: Participant,
    activity: Activity,
    make_prompt,
) -> None:
    """Two distinct submissions for one prompt race cleanly: first wins, second gets 409."""
    prompt = make_prompt(participant, activity, status=PromptStatus.SENT)
    payload_a = entry_payload(activity, prompt_id=str(prompt.id), body="First")
    payload_b = entry_payload(activity, prompt_id=str(prompt.id), body="Second")

    res_a = client.post(ENTRIES, headers=device_headers(), json=payload_a)
    res_b = client.post(ENTRIES, headers=device_headers(), json=payload_b)

    assert res_a.status_code == 200
    assert res_b.status_code == 409
    assert res_b.json()["error"]["code"] == "prompt_already_answered"
    stored = session.scalars(select(Entry).where(Entry.prompt_id == prompt.id)).all()
    assert [entry.id for entry in stored] == [uuid.UUID(str(payload_a["id"]))]
