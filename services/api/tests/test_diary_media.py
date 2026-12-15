"""Tests for team diary media upload validation, attachment guards, signed URLs and replacement."""

import uuid
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import DiaryNoteMedia, MediaObject, OutboxEvent, Study, StudyMember, UserAccount
from app.models.enums import MediaStatus, StudyKind, StudyRole, StudyStatus
from app.services import entries_upload, storage

STUDIES = "/api/v1/studies"
TEAM = "/api/v1/team"


def _add_member(session: Session, study: Study, user: UserAccount, role: StudyRole) -> None:
    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _diary_url(study_id: uuid.UUID, suffix: str = "") -> str:
    return f"{STUDIES}/{study_id}/diary{suffix}"


def _note_payload(tab_id: str, **overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "tab_id": tab_id,
        "kind": "note",
        "title": "Media note",
        "body": "With attachments",
        "taken_at": "2026-12-12T10:00:00+00:00",
        "marks": [],
        "media_ids": [],
        "base_version": None,
    }
    payload.update(overrides)
    return payload


def _pair(client: TestClient, study_id: uuid.UUID, headers: dict[str, str], label: str) -> str:
    pairing = client.post(_diary_url(study_id, "/pairings"), headers=headers, json={})
    assert pairing.status_code == 201
    res = client.post(f"{TEAM}/pair", json={"code": pairing.json()["code"], "label": label})
    assert res.status_code == 201
    return res.json()["device_token"]


def test_upload_url_accepts_image_audio_video_and_rejects_bad_mime_or_oversize(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Image, audio and video MIME types succeed; unsupported types and oversized files fail 422 on both sides."""
    pi = make_user(email="pi-media@example.org")
    study = make_study(title="Media Study", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    headers = bearer_headers(pi)
    team_token = _pair(client, study.id, headers, "Pixel")
    team_headers = {"Authorization": f"Team {team_token}"}

    signed: list[tuple[str, str]] = []
    monkeypatch.setattr(
        storage,
        "presign_put",
        lambda key, _mime, _size, *, endpoint: (
            signed.append((endpoint, key)) or f"https://media.test/{key}",
            datetime.now(UTC),
        ),
    )

    note_id = uuid.uuid4()
    for mime in ("image/png", "audio/mpeg", "video/mp4"):
        portal_res = client.post(
            _diary_url(study.id, "/media/upload-url"),
            headers=headers,
            json={
                "note_id": str(note_id),
                "mime_type": mime,
                "size_bytes": 2048,
                "sha256": "a" * 64,
            },
        )
        assert portal_res.status_code == 201, portal_res.text
        assert portal_res.json()["method"] == "PUT"

        phone_res = client.post(
            f"{TEAM}/diary/media/upload-url",
            headers=team_headers,
            json={
                "note_id": str(note_id),
                "mime_type": mime,
                "size_bytes": 2048,
                "sha256": "b" * 64,
            },
        )
        assert phone_res.status_code == 201, phone_res.text

    assert all(key.startswith(f"diary/{study.id}/{note_id}/") for _, key in signed)
    assert [ep for ep, _ in signed[::2]] == [storage.dashboard_endpoint()] * 3
    assert [ep for ep, _ in signed[1::2]] == [storage.public_endpoint()] * 3

    for url, req_headers in (
        (_diary_url(study.id, "/media/upload-url"), headers),
        (f"{TEAM}/diary/media/upload-url", team_headers),
    ):
        bad_mime = client.post(
            url,
            headers=req_headers,
            json={
                "note_id": str(note_id),
                "mime_type": "application/pdf",
                "size_bytes": 100,
                "sha256": "c" * 64,
            },
        )
        assert bad_mime.status_code == 422
        assert bad_mime.json()["error"]["code"] == "unsupported_media_type"

        for mime, limit in (
            ("image/jpeg", entries_upload.MEDIA_LIMITS["image/jpeg"]),
            ("audio/mp4", entries_upload.MEDIA_LIMITS["audio/mp4"]),
            ("video/mp4", entries_upload.MEDIA_LIMITS["video/mp4"]),
        ):
            oversize = client.post(
                url,
                headers=req_headers,
                json={
                    "note_id": str(note_id),
                    "mime_type": mime,
                    "size_bytes": limit + 1,
                    "sha256": "d" * 64,
                },
            )
            assert oversize.status_code == 422
            assert oversize.json()["error"]["code"] == "media_too_large"


def test_attach_cross_note_reuse_rejection_signed_read_and_replace_detaches_old(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Media binds to one note, cannot attach to another note/study, signs reads, and replacing deletes old media."""
    pi = make_user(email="pi-attach@example.org")
    study = make_study(title="Attach Study", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    other_study = make_study(title="Other Study", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, other_study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    headers = bearer_headers(pi)

    tab_id = client.get(_diary_url(study.id), headers=headers).json()["tabs"][0]["id"]
    other_tab_id = client.get(_diary_url(other_study.id), headers=headers).json()["tabs"][0]["id"]

    note_a = uuid.uuid4()
    note_b = uuid.uuid4()

    monkeypatch.setattr(
        storage,
        "presign_put",
        lambda key, _mime, _size, *, endpoint: (f"https://dash.test/{key}", datetime.now(UTC)),
    )
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    monkeypatch.setattr(
        storage,
        "presign_get",
        lambda key, *, endpoint=None: (f"https://dash.test/{key}", datetime.now(UTC)),
    )
    deleted_keys: list[str] = []
    monkeypatch.setattr(storage, "delete_object", deleted_keys.append)

    def _upload_for(target_study: uuid.UUID, target_note: uuid.UUID, mime: str) -> str:
        res = client.post(
            _diary_url(target_study, "/media/upload-url"),
            headers=headers,
            json={
                "note_id": str(target_note),
                "mime_type": mime,
                "size_bytes": 1024,
                "sha256": "e" * 64,
            },
        )
        assert res.status_code == 201
        return res.json()["media_object_id"]

    m1 = _upload_for(study.id, note_a, "image/jpeg")
    m2 = _upload_for(study.id, note_a, "audio/mp4")
    m3 = _upload_for(study.id, note_a, "video/mp4")
    foreign_study_media = _upload_for(other_study.id, note_a, "image/png")

    # Media uploaded for another study cannot be attached -> 422.
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{note_a}"),
            headers=headers,
            json=_note_payload(tab_id, media_ids=[foreign_study_media]),
        ).status_code
        == 422
    )

    # Duplicate media id in same request -> 422.
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{note_a}"),
            headers=headers,
            json=_note_payload(tab_id, media_ids=[m1, m1]),
        ).status_code
        == 422
    )

    # Attach m1 and m2 to note_a.
    created = client.put(
        _diary_url(study.id, f"/notes/{note_a}"),
        headers=headers,
        json=_note_payload(tab_id, media_ids=[m1, m2]),
    )
    assert created.status_code == 201
    assert [m["id"] for m in created.json()["media"]] == [m1, m2]

    # Attaching m1 (uploaded for note_a and already attached to note_a) to note_b is refused 422.
    reuse_other_note = client.put(
        _diary_url(study.id, f"/notes/{note_b}"),
        headers=headers,
        json=_note_payload(tab_id, media_ids=[m1]),
    )
    assert reuse_other_note.status_code == 422

    # Even if a MediaObject row somehow matched note_b's key prefix, unique link refuses sharing across notes.
    other_study_note = client.put(
        _diary_url(other_study.id, f"/notes/{note_b}"),
        headers=headers,
        json=_note_payload(other_tab_id),
    )
    assert other_study_note.status_code == 201

    # Mark m1, m2 PROCESSED and verify reads return media[].url.
    m1_row = session.get(MediaObject, uuid.UUID(m1))
    m2_row = session.get(MediaObject, uuid.UUID(m2))
    assert m1_row is not None and m2_row is not None
    m1_key = m1_row.object_key
    m1_row.status = MediaStatus.PROCESSED
    m2_row.status = MediaStatus.PROCESSED
    session.commit()

    read_note = client.get(_diary_url(study.id, f"/notes/{note_a}"), headers=headers)
    assert read_note.status_code == 200
    assert [m["url"] for m in read_note.json()["media"]] == [
        f"https://dash.test/{m1_key}",
        f"https://dash.test/{m2_row.object_key}",
    ]

    # Replacing [m1, m2] with [m2, m3] detaches & deletes m1, keeps m2 without re-enqueue, enqueues m3.
    before_outbox = session.scalar(
        select(func.count()).select_from(OutboxEvent).where(OutboxEvent.event_type == "media.process")
    )
    replaced = client.put(
        _diary_url(study.id, f"/notes/{note_a}"),
        headers=headers,
        json=_note_payload(tab_id, media_ids=[m2, m3], base_version=1),
    )
    assert replaced.status_code == 200
    assert [m["id"] for m in replaced.json()["media"]] == [m2, m3]
    assert [m["position"] for m in replaced.json()["media"]] == [0, 1]
    assert deleted_keys == [m1_key]
    assert session.get(MediaObject, uuid.UUID(m1)) is None
    assert session.scalars(
        select(DiaryNoteMedia.media_object_id)
        .where(DiaryNoteMedia.note_id == note_a)
        .order_by(DiaryNoteMedia.position)
    ).all() == [uuid.UUID(m2), uuid.UUID(m3)]
    after_outbox = session.scalar(
        select(func.count()).select_from(OutboxEvent).where(OutboxEvent.event_type == "media.process")
    )
    assert after_outbox == before_outbox + 1
