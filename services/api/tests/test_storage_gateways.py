"""Tests for signing media URLs against the gateway the request came through."""

import uuid
from datetime import UTC, datetime
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from starlette.requests import Request

from app.config import settings
from app.models import FieldNote, FieldNoteMedia, MediaObject
from app.models.enums import MediaStatus
from app.services import storage
from tests.test_entries_read import BASE, _add_member, _make_activity, _make_entry
from tests.test_entries_upload import (
    DEVICE_TOKEN,
    UPLOAD_URL,
    device_headers,
    upload_payload,
)

GW1 = "https://fieldnote-gw1.example.ts.net"
GW2 = "https://fieldnote-gw2.example.ts.net"
NOTES = "/api/v1/field-notes"


@pytest.fixture(autouse=True)
def two_gateways(monkeypatch: pytest.MonkeyPatch) -> None:
    """Default gateway 1, with both gateways on the allow-lists like a deployed cluster."""
    monkeypatch.setattr(settings, "media_public_endpoint", GW1)
    monkeypatch.setattr(settings, "media_dashboard_endpoint", GW1)
    monkeypatch.setattr(settings, "media_public_endpoints", f"{GW1}, {GW2}")
    monkeypatch.setattr(settings, "media_dashboard_endpoints", f"{GW1},{GW2}")


def origin_of(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def fake_request(**headers: str) -> Request:
    """A bare request carrying only the given headers."""
    raw = [(name.replace("_", "-").encode(), value.encode()) for name, value in headers.items()]
    return Request({"type": "http", "headers": raw})


def test_allowed_forwarded_host_picks_that_gateway() -> None:
    request = fake_request(x_forwarded_host="fieldnote-gw2.example.ts.net")

    assert storage.upload_endpoint_for(request) == GW2
    assert storage.dashboard_endpoint_for(request) == GW2


def test_unknown_host_and_missing_header_use_the_default() -> None:
    assert storage.upload_endpoint_for(fake_request(x_forwarded_host="evil.example.com")) == GW1
    assert storage.upload_endpoint_for(fake_request()) == GW1
    assert storage.upload_endpoint_for(fake_request(x_forwarded_host="")) == GW1
    # A port the list does not name is another origin, so it is not trusted either.
    assert (
        storage.upload_endpoint_for(fake_request(x_forwarded_host="fieldnote-gw2.example.ts.net:9"))
        == GW1
    )


def test_host_is_compared_in_lower_case_and_host_header_is_the_fallback() -> None:
    assert storage.upload_endpoint_for(fake_request(host="FieldNote-GW2.Example.ts.net")) == GW2
    # X-Forwarded-Host wins over Host when both are there.
    request = fake_request(x_forwarded_host="fieldnote-gw1.example.ts.net", host="fieldnote-gw2.x")
    assert storage.upload_endpoint_for(request) == GW1


def test_the_result_is_the_configured_origin_not_the_header_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "media_public_endpoints", "https://gw2.example.ts.net/")
    request = fake_request(x_forwarded_host="GW2.example.ts.net:443", x_forwarded_proto="http")

    assert storage.upload_endpoint_for(request) == "https://gw2.example.ts.net"


def test_empty_allow_list_only_allows_the_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "media_public_endpoints", "")

    assert (
        storage.upload_endpoint_for(fake_request(x_forwarded_host="fieldnote-gw2.example.ts.net"))
        == GW1
    )
    assert (
        storage.upload_endpoint_for(fake_request(x_forwarded_host="fieldnote-gw1.example.ts.net"))
        == GW1
    )


def test_upload_ticket_follows_the_gateway_of_the_request(
    client: TestClient, make_study, make_participant
) -> None:
    make_participant(make_study(), device_token=DEVICE_TOKEN)
    gw2 = client.post(
        UPLOAD_URL,
        headers={**device_headers(), "X-Forwarded-Host": "fieldnote-gw2.example.ts.net"},
        json=upload_payload(),
    )
    unknown = client.post(
        UPLOAD_URL,
        headers={**device_headers(), "X-Forwarded-Host": "evil.example.com"},
        json=upload_payload(),
    )
    plain = client.post(UPLOAD_URL, headers=device_headers(), json=upload_payload())

    assert origin_of(gw2.json()["upload_url"]) == GW2
    assert origin_of(unknown.json()["upload_url"]) == GW1
    assert origin_of(plain.json()["upload_url"]) == GW1


def test_entry_read_urls_follow_the_gateway_of_the_request(
    client: TestClient, session: Session, make_user, make_study, make_participant, bearer_headers
) -> None:
    study = make_study()
    user = make_user()
    _add_member(session, study, user)
    participant = make_participant(study)
    activity = _make_activity(session, study)
    entry = _make_entry(session, participant, activity, recorded_at=BASE)
    session.add(
        MediaObject(
            entry_id=entry.id,
            object_key=f"studies/{study.id}/photo.jpg",
            mime_type="image/jpeg",
            size_bytes=1024,
            sha256="b" * 64,
            status=MediaStatus.PROCESSED,
        )
    )
    session.commit()
    base = f"/api/v1/studies/{study.id}/entries"
    gw2 = {**bearer_headers(user), "X-Forwarded-Host": "fieldnote-gw2.example.ts.net"}

    detail = client.get(f"{base}/{entry.id}", headers=gw2).json()["media"][0]
    listed = client.get(base, headers=gw2).json()["items"][0]["media"][0]
    fallback = client.get(f"{base}/{entry.id}", headers=bearer_headers(user)).json()["media"][0]

    assert origin_of(detail["url"]) == GW2
    assert origin_of(detail["thumbnail_url"]) == GW2
    assert origin_of(listed["thumbnail_url"]) == GW2
    assert origin_of(fallback["url"]) == GW1


def test_field_note_urls_follow_the_gateway_of_the_request(
    client: TestClient, session: Session, make_user, bearer_headers
) -> None:
    owner = make_user()
    gw2 = {**bearer_headers(owner), "X-Forwarded-Host": "fieldnote-gw2.example.ts.net"}
    body = {
        "note_id": str(uuid.uuid4()),
        "mime_type": "image/jpeg",
        "size_bytes": 100,
        "sha256": "a" * 64,
    }

    on_gw2 = client.post(f"{NOTES}/media/upload-url", headers=gw2, json=body)
    on_default = client.post(f"{NOTES}/media/upload-url", headers=bearer_headers(owner), json=body)

    assert origin_of(on_gw2.json()["upload_url"]) == GW2
    assert origin_of(on_default.json()["upload_url"]) == GW1

    # A processed attachment is signed for the gateway of the request that reads the note.
    note_id = uuid.uuid4()
    media = session.get(MediaObject, uuid.UUID(on_gw2.json()["media_object_id"]))
    media.status = MediaStatus.PROCESSED
    session.add(
        FieldNote(
            id=note_id, owner_user_id=owner.id, title="t", body="b", taken_at=datetime.now(UTC)
        )
    )
    session.flush()
    session.add(FieldNoteMedia(field_note_id=note_id, media_object_id=media.id, position=0))
    session.commit()

    read = client.get(f"{NOTES}/{note_id}", headers=gw2).json()["media"][0]
    assert origin_of(read["url"]) == GW2
    assert origin_of(read["thumbnail_url"]) == GW2
