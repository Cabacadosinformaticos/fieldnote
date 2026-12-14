"""Tests for researcher field notes: CRUD, idempotency, private ownership, and media attachments."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AuditLog, FieldNote, FieldNoteMedia, MediaObject, OutboxEvent, UserAccount
from app.models.enums import MediaStatus, UserRole
from app.services import storage

NOTES = "/api/v1/field-notes"


def note_payload(**overrides: object) -> dict[str, object]:
    """Default valid field note payload for POST /field-notes."""
    payload: dict[str, object] = {
        "id": str(uuid.uuid4()),
        "title": "Field visit",
        "body": "A quiet path near the river",
        "taken_at": "2026-11-02T10:30:00+00:00",
    }
    payload.update(overrides)
    return payload


def make_media(
    session: Session,
    owner: UserAccount,
    note_id: uuid.UUID,
    *,
    mime_type: str = "image/jpeg",
    status: MediaStatus = MediaStatus.PENDING,
) -> MediaObject:
    """Seed a MediaObject keyed under the researcher's field-note prefix."""
    media_id = uuid.uuid4()
    media = MediaObject(
        id=media_id,
        entry_id=None,
        object_key=storage.field_note_object_key(owner.id, note_id, media_id),
        mime_type=mime_type,
        size_bytes=1234,
        sha256="a" * 64,
        status=status,
    )
    session.add(media)
    session.commit()
    return media


def test_create_is_idempotent_and_note_id_is_owner_scoped(
    client, session: Session, make_user, bearer_headers
) -> None:
    """Resending the same note ID returns 200; another user claiming that ID gets 409; audit hides note body."""
    owner = make_user()
    other = make_user(email="other@example.org")
    payload = note_payload(body="private observation")

    created = client.post(NOTES, headers=bearer_headers(owner), json=payload)
    resent = client.post(NOTES, headers=bearer_headers(owner), json=payload)
    conflict = client.post(NOTES, headers=bearer_headers(other), json=payload)

    assert created.status_code == 201
    assert resent.status_code == 200
    assert resent.json()["body"] == "private observation"
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "field_note_conflict"
    audit = session.scalars(
        select(AuditLog).where(AuditLog.action == "field_note_created")
    ).one()
    assert "private observation" not in str(audit.details)


def test_note_media_is_attached_queued_and_urls_only_appear_when_processed(
    client, session: Session, make_user, bearer_headers, monkeypatch
) -> None:
    """Uploaded media starts without presigned URLs until worker processing flips status to PROCESSED."""
    owner = make_user()
    note_id = uuid.uuid4()
    media = make_media(session, owner, note_id)
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    monkeypatch.setattr(
        storage,
        "presign_get",
        lambda key, *, endpoint=None: (f"https://media.test/{key}", datetime.now(UTC)),
    )
    payload = note_payload(id=str(note_id), media_object_ids=[str(media.id)])

    response = client.post(NOTES, headers=bearer_headers(owner), json=payload)

    assert response.status_code == 201
    assert response.json()["media"][0]["url"] is None
    assert session.get(MediaObject, media.id).status == MediaStatus.UPLOADED
    assert session.scalar(
        select(func.count()).select_from(OutboxEvent).where(
            OutboxEvent.event_type == "media.process"
        )
    ) == 1
    media.status = MediaStatus.PROCESSED
    session.commit()
    detail = client.get(f"{NOTES}/{note_id}", headers=bearer_headers(owner)).json()
    assert detail["media"][0]["url"].startswith("https://media.test/")
    assert detail["media"][0]["thumbnail_url"].endswith(storage.THUMBNAIL_SUFFIX)


def test_list_search_escapes_wildcards_date_range_and_paginates(
    client, make_user, bearer_headers
) -> None:
    """Search query '%_' must match literal characters (escaped LIKE), combined with date range and offset."""
    owner = make_user()
    headers = bearer_headers(owner)
    client.post(
        NOTES,
        headers=headers,
        json=note_payload(title="100%_real", taken_at="2026-11-02T23:59:59+00:00"),
    )
    client.post(
        NOTES,
        headers=headers,
        json=note_payload(title="Older", taken_at="2026-11-01T00:00:00+00:00"),
    )
    client.post(
        NOTES,
        headers=headers,
        json=note_payload(title="Outside", taken_at="2026-10-31T23:59:59+00:00"),
    )

    page = client.get(
        NOTES,
        headers=headers,
        params={"q": "%_", "date_from": "2026-11-01", "date_to": "2026-11-02", "limit": 1},
    ).json()
    assert page["total"] == 1
    assert page["items"][0]["title"] == "100%_real"
    next_page = client.get(
        NOTES,
        headers=headers,
        params={"date_from": "2026-11-01", "date_to": "2026-11-02", "limit": 1, "offset": 1},
    ).json()
    assert next_page["total"] == 2
    assert next_page["items"][0]["title"] == "Older"


@pytest.mark.parametrize("role", [UserRole.RESEARCHER, UserRole.ADMIN])
def test_other_users_note_is_not_found(
    client, make_user, bearer_headers, role: UserRole
) -> None:
    """Field notes are strictly private to their author — even admins get 404 on GET/PATCH/DELETE."""
    owner = make_user(email="owner@example.org")
    reader = make_user(email=f"{role.value}@example.org", role=role)
    response = client.post(NOTES, headers=bearer_headers(owner), json=note_payload())
    note_id = response.json()["id"]

    for method in ("get", "patch", "delete"):
        result = client.request(
            method.upper(),
            f"{NOTES}/{note_id}",
            headers=bearer_headers(reader),
            json={"title": "No access"} if method == "patch" else None,
        )
        assert result.status_code == 404
        assert result.json()["error"]["code"] == "field_note_not_found"


def test_patch_replaces_media_and_deletes_removed_object(
    client, session: Session, make_user, bearer_headers, monkeypatch
) -> None:
    """Removing a media ID via PATCH deletes both its FieldNoteMedia link, MediaObject row, and S3 object."""
    owner = make_user()
    note_id = uuid.uuid4()
    first = make_media(session, owner, note_id)
    second = make_media(session, owner, note_id, mime_type="audio/webm")
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    removed: list[str] = []
    monkeypatch.setattr(storage, "delete_object", removed.append)
    headers = bearer_headers(owner)
    client.post(
        NOTES,
        headers=headers,
        json=note_payload(id=str(note_id), media_object_ids=[str(first.id), str(second.id)]),
    )

    response = client.patch(
        f"{NOTES}/{note_id}",
        headers=headers,
        json={"title": "Updated", "media_object_ids": [str(second.id)]},
    )

    assert response.status_code == 200
    assert response.json()["title"] == "Updated"
    assert [item["id"] for item in response.json()["media"]] == [str(second.id)]
    assert removed == [first.object_key]
    assert session.get(MediaObject, first.id) is None
    assert session.scalar(select(func.count()).select_from(FieldNoteMedia)) == 1


def test_upload_validation_and_dashboard_signed_url(
    client, session: Session, make_user, bearer_headers, monkeypatch
) -> None:
    """Validate MIME/size limits on field-note upload URLs and ensure presign_put targets the dashboard endpoint."""
    owner = make_user()
    headers = bearer_headers(owner)
    calls: list[str] = []
    monkeypatch.setattr(
        storage,
        "presign_put",
        lambda key, _mime, _size, *, endpoint: (
            calls.append(endpoint) or "https://dashboard.test/media",
            datetime.now(UTC),
        ),
    )
    unsupported = client.post(
        f"{NOTES}/media/upload-url",
        headers=headers,
        json={
            "note_id": str(uuid.uuid4()),
            "mime_type": "application/pdf",
            "size_bytes": 100,
            "sha256": "a" * 64,
        },
    )
    too_large = client.post(
        f"{NOTES}/media/upload-url",
        headers=headers,
        json={
            "note_id": str(uuid.uuid4()),
            "mime_type": "image/jpeg",
            "size_bytes": 26 * 1024 * 1024,
            "sha256": "a" * 64,
        },
    )
    accepted = client.post(
        f"{NOTES}/media/upload-url",
        headers=headers,
        json={
            "note_id": str(uuid.uuid4()),
            "mime_type": "image/jpeg",
            "size_bytes": 100,
            "sha256": "a" * 64,
        },
    )

    assert unsupported.status_code == 422
    assert unsupported.json()["error"]["code"] == "unsupported_media_type"
    assert too_large.status_code == 422
    assert too_large.json()["error"]["code"] == "media_too_large"
    assert accepted.status_code == 201
    assert calls == [storage.dashboard_endpoint()]
    media = session.get(MediaObject, uuid.UUID(accepted.json()["media_object_id"]))
    assert media is not None and media.status == MediaStatus.PENDING and media.entry_id is None


def test_attachment_rejects_another_owner_unuploaded_and_too_many(
    client, session: Session, make_user, bearer_headers, monkeypatch
) -> None:
    """Reject attaching foreign media, unuploaded objects, or more than 10 attachments per note."""
    owner = make_user()
    other = make_user(email="other@example.org")
    note_id = uuid.uuid4()
    someone_elses = make_media(session, other, note_id)
    headers = bearer_headers(owner)

    foreign = client.post(
        NOTES,
        headers=headers,
        json=note_payload(id=str(note_id), media_object_ids=[str(someone_elses.id)]),
    )
    assert foreign.status_code == 409
    assert foreign.json()["error"]["code"] == "media_object_not_found"

    own = make_media(session, owner, note_id)
    monkeypatch.setattr(storage, "object_exists", lambda _key: False)
    not_uploaded = client.post(
        NOTES,
        headers=headers,
        json=note_payload(id=str(note_id), media_object_ids=[str(own.id)]),
    )
    assert not_uploaded.status_code == 409
    assert not_uploaded.json()["error"]["code"] == "media_not_uploaded"

    too_many = client.post(
        NOTES,
        headers=headers,
        json=note_payload(id=str(note_id), media_object_ids=[str(uuid.uuid4()) for _ in range(11)]),
    )
    assert too_many.status_code == 422
    assert too_many.json()["error"]["code"] == "too_many_media"


def test_delete_removes_rows_even_when_object_storage_fails(
    client, session: Session, make_user, bearer_headers, monkeypatch
) -> None:
    """S3 delete failure must not block deleting the note from Postgres; audit still omits private body."""
    owner = make_user()
    note_id = uuid.uuid4()
    media = make_media(session, owner, note_id)
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    client.post(
        NOTES,
        headers=bearer_headers(owner),
        json=note_payload(id=str(note_id), body="private words", media_object_ids=[str(media.id)]),
    )

    def fail_delete(_key: str) -> None:
        raise OSError("storage unavailable")

    monkeypatch.setattr(storage, "delete_object", fail_delete)
    deleted = client.delete(f"{NOTES}/{note_id}", headers=bearer_headers(owner))

    assert deleted.status_code == 204
    assert session.get(FieldNote, note_id) is None
    assert session.get(MediaObject, media.id) is None
    assert session.scalar(select(func.count()).select_from(FieldNoteMedia)) == 0
    audit = session.scalars(
        select(AuditLog).where(AuditLog.action == "field_note_deleted")
    ).one()
    assert "private words" not in str(audit.details)
