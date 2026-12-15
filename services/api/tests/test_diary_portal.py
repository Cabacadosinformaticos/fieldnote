"""Tests for portal team diary endpoints: tabs, notes, conflicts, media and exports."""

import csv
import io
import uuid
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import DiaryTab, MediaObject, OutboxEvent, Study, StudyMember, UserAccount
from app.models.enums import MediaStatus, StudyKind, StudyRole, StudyStatus
from app.services import storage

STUDIES = "/api/v1/studies"


def _add_member(session: Session, study: Study, user: UserAccount, role: StudyRole) -> None:
    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _diary_url(study_id: uuid.UUID, suffix: str = "") -> str:
    return f"{STUDIES}/{study_id}/diary{suffix}"


def _note_payload(tab_id: str, **overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "tab_id": tab_id,
        "kind": "note",
        "title": "Morning observation",
        "body": "Notes from the river bank",
        "taken_at": "2026-12-10T09:15:00+00:00",
        "marks": [],
        "media_ids": [],
        "base_version": None,
    }
    payload.update(overrides)
    return payload


def _make_diary_media(
    session: Session,
    study_id: uuid.UUID,
    note_id: uuid.UUID,
    *,
    mime_type: str = "image/jpeg",
    status: MediaStatus = MediaStatus.PENDING,
) -> MediaObject:
    media_id = uuid.uuid4()
    media = MediaObject(
        id=media_id,
        entry_id=None,
        object_key=storage.diary_object_key(study_id, note_id, media_id),
        mime_type=mime_type,
        size_bytes=2048,
        sha256="b" * 64,
        status=status,
    )
    session.add(media)
    session.commit()
    return media


def test_default_tab_notas_created_once_and_guards(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """GET /diary creates 'Notas' once per member, rejects non-members 403 and participants studies 409."""
    pi = make_user(email="pi@example.org")
    pi.name = "Ana Silva"
    outsider = make_user(email="outsider@example.org")
    team_study = make_study(title="Team", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, team_study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)

    part_study = make_study(title="Participants")
    _add_member(session, part_study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)

    first = client.get(_diary_url(team_study.id), headers=bearer_headers(pi))
    second = client.get(_diary_url(team_study.id), headers=bearer_headers(pi))
    assert first.status_code == 200
    assert second.status_code == 200
    assert [tab["name"] for tab in first.json()["tabs"]] == ["Notas"]
    assert len(second.json()["tabs"]) == 1
    assert first.json()["members"] == [{"user_id": str(pi.id), "name": "Ana Silva"}]

    tabs_count = session.scalar(
        select(func.count()).select_from(DiaryTab).where(DiaryTab.study_id == team_study.id)
    )
    assert tabs_count == 1

    assert (
        client.get(_diary_url(team_study.id), headers=bearer_headers(outsider)).status_code == 403
    )
    mismatch = client.get(_diary_url(part_study.id), headers=bearer_headers(pi))
    assert mismatch.status_code == 409
    assert mismatch.json()["error"]["code"] == "study_kind_mismatch"


def test_portal_tabs_and_notes_crud_conflicts_deletes_and_closed_study(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Cover upsert 201/200, optimistic conflicts 409, soft delete 410, tab ownership 422 and closed 409."""
    pi = make_user(email="pi@example.org")
    pi.name = "Ana"
    member = make_user(email="member@example.org")
    member.name = "Bruno"
    study = make_study(title="Team", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)

    tab_id = str(uuid.uuid4())
    tab_create = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=bearer_headers(pi),
        json={"name": "Entrevistas", "position": 1, "base_version": None},
    )
    assert tab_create.status_code == 201
    assert tab_create.json()["version"] == 1

    tab_resend = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=bearer_headers(pi),
        json={"name": "Entrevistas", "position": 1, "base_version": None},
    )
    assert tab_resend.status_code == 200
    assert tab_resend.json()["version"] == 1

    # Another member's tab cannot hold PI's new note.
    other_tab_id = str(uuid.uuid4())
    assert (
        client.put(
            _diary_url(study.id, f"/tabs/{other_tab_id}"),
            headers=bearer_headers(member),
            json={"name": "Bruno Tab", "position": 0, "base_version": None},
        ).status_code
        == 201
    )

    note_id = str(uuid.uuid4())
    wrong_tab = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=bearer_headers(pi),
        json=_note_payload(other_tab_id),
    )
    assert wrong_tab.status_code == 422

    # Create note (201) and idempotent resend (200).
    created = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=bearer_headers(pi),
        json=_note_payload(tab_id),
    )
    assert created.status_code == 201
    assert created.json()["version"] == 1
    assert created.json()["author_name"] == "Ana"

    resent = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=bearer_headers(pi),
        json=_note_payload(tab_id),
    )
    assert resent.status_code == 200
    assert resent.json()["version"] == 1

    # Null base_version on an existing row with changed content -> 409 diary_conflict with current.
    null_conflict = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=bearer_headers(pi),
        json=_note_payload(tab_id, title="Changed without version"),
    )
    assert null_conflict.status_code == 409
    assert null_conflict.json()["error"]["code"] == "diary_conflict"
    assert null_conflict.json()["error"]["details"]["current"]["version"] == 1

    # Any member may edit any note; author stays Ana, updated_by becomes Bruno.
    updated = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=bearer_headers(member),
        json=_note_payload(tab_id, title="Edited by Bruno", base_version=1),
    )
    assert updated.status_code == 200
    assert updated.json()["version"] == 2
    assert updated.json()["author_user_id"] == str(pi.id)
    assert updated.json()["updated_by_user_id"] == str(member.id)

    # Stale base_version -> 409 diary_conflict with current version 2.
    stale = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=bearer_headers(pi),
        json=_note_payload(tab_id, title="Stale edit", base_version=1),
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "diary_conflict"
    assert stale.json()["error"]["details"]["current"]["version"] == 2

    # Cannot delete a tab while it has live notes.
    non_empty = client.delete(_diary_url(study.id, f"/tabs/{tab_id}"), headers=bearer_headers(pi))
    assert non_empty.status_code == 409
    assert non_empty.json()["error"]["code"] == "tab_not_empty"

    # Soft-delete note -> 204; updating or deleting again returns 410 diary_deleted.
    assert (
        client.delete(_diary_url(study.id, f"/notes/{note_id}"), headers=bearer_headers(pi)).status_code
        == 204
    )
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{note_id}"),
            headers=bearer_headers(pi),
            json=_note_payload(tab_id, base_version=2),
        ).status_code
        == 410
    )
    assert (
        client.delete(_diary_url(study.id, f"/notes/{note_id}"), headers=bearer_headers(pi)).status_code
        == 410
    )

    # Now the tab has no live notes, so deleting it succeeds; second delete returns 410.
    assert (
        client.delete(_diary_url(study.id, f"/tabs/{tab_id}"), headers=bearer_headers(pi)).status_code
        == 204
    )
    assert (
        client.delete(_diary_url(study.id, f"/tabs/{tab_id}"), headers=bearer_headers(pi)).status_code
        == 410
    )

    # Closed study rejects all diary writes with 409 study_closed.
    study.status = StudyStatus.CLOSED
    session.commit()
    closed_write = client.put(
        _diary_url(study.id, f"/tabs/{uuid.uuid4()}"),
        headers=bearer_headers(pi),
        json={"name": "Too late", "position": 0, "base_version": None},
    )
    assert closed_write.status_code == 409
    assert closed_write.json()["error"]["code"] == "study_closed"


def test_portal_media_upload_attach_and_foreign_rejection(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Portal accepts image/audio/video uploads, signs reads once PROCESSED, and rejects foreign media 422."""
    pi = make_user(email="pi@example.org")
    study = make_study(title="Team", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    headers = bearer_headers(pi)

    diary_home = client.get(_diary_url(study.id), headers=headers).json()
    tab_id = diary_home["tabs"][0]["id"]

    note_id = uuid.uuid4()
    other_note_id = uuid.uuid4()
    calls: list[str] = []
    monkeypatch.setattr(
        storage,
        "presign_put",
        lambda key, _mime, _size, *, endpoint: (
            calls.append(endpoint) or f"https://dash.test/{key}",
            datetime.now(UTC),
        ),
    )
    for mime in ("image/jpeg", "audio/mp4", "video/mp4"):
        res = client.post(
            _diary_url(study.id, "/media/upload-url"),
            headers=headers,
            json={
                "note_id": str(note_id),
                "mime_type": mime,
                "size_bytes": 1024,
                "sha256": "a" * 64,
            },
        )
        assert res.status_code == 201, res.text
    assert calls == [storage.dashboard_endpoint()] * 3

    own_media = _make_diary_media(session, study.id, note_id, mime_type="video/mp4")
    foreign_media = _make_diary_media(session, study.id, other_note_id, mime_type="image/png")
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    monkeypatch.setattr(
        storage,
        "presign_get",
        lambda key, *, endpoint=None: (f"https://dash.test/{key}", datetime.now(UTC)),
    )

    rejected = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=headers,
        json=_note_payload(tab_id, media_ids=[str(foreign_media.id)]),
    )
    assert rejected.status_code == 422

    created = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=headers,
        json=_note_payload(tab_id, media_ids=[str(own_media.id)]),
    )
    assert created.status_code == 201
    assert created.json()["media"][0]["url"] is None
    assert (
        session.scalar(
            select(func.count()).select_from(OutboxEvent).where(OutboxEvent.event_type == "media.process")
        )
        == 1
    )

    own_media.status = MediaStatus.PROCESSED
    session.commit()
    detail = client.get(_diary_url(study.id, f"/notes/{note_id}"), headers=headers).json()
    assert detail["media"][0]["url"].startswith("https://dash.test/diary/")
    assert detail["media"][0]["thumbnail_url"].endswith(storage.THUMBNAIL_SUFFIX)


def test_portal_export_json_and_csv(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Export JSON and CSV include the note, author name, tab name, weather, media and marks."""
    pi = make_user(email="pi@example.org")
    pi.name = "Marta Fonseca"
    study = make_study(title="Praça do Comércio", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    headers = bearer_headers(pi)

    tab_id = uuid.uuid4()
    client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=headers,
        json={"name": "Entrevistas", "position": 0, "base_version": None},
    )
    note_id = uuid.uuid4()
    audio = _make_diary_media(
        session, study.id, note_id, mime_type="audio/mp4", status=MediaStatus.PENDING
    )
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    monkeypatch.setattr(
        storage,
        "presign_get",
        lambda key, *, endpoint=None: (f"https://dash.test/{key}", datetime.now(UTC)),
    )

    client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=headers,
        json=_note_payload(
            str(tab_id),
            kind="conversation",
            title="Conversa no café",
            body="Resumo da entrevista",
            latitude=38.7075,
            longitude=-9.1364,
            weather={"temperature_c": 19.5, "precipitation_mm": 0.0, "wind_kmh": 12.0},
            marks=[{"media_id": str(audio.id), "offset_ms": 65_000, "text": "Ponto-chave"}],
            media_ids=[str(audio.id)],
        ),
    )
    audio.status = MediaStatus.PROCESSED
    session.commit()

    json_res = client.get(_diary_url(study.id, "/export.json"), headers=headers)
    assert json_res.status_code == 200
    export_body = json_res.json()
    assert export_body["total"] == 1
    exported_note = export_body["notes"][0]
    assert exported_note["author_name"] == "Marta Fonseca"
    assert exported_note["tab_name"] == "Entrevistas"
    assert exported_note["marks"][0]["text"] == "Ponto-chave"
    assert exported_note["media"][0]["url"].startswith("https://dash.test/diary/")

    csv_res = client.get(_diary_url(study.id, "/export.csv"), headers=headers)
    assert csv_res.status_code == 200
    rows = list(csv.DictReader(io.StringIO(csv_res.text)))
    assert len(rows) == 1
    row = rows[0]
    assert row["author"] == "Marta Fonseca"
    assert row["tab"] == "Entrevistas"
    assert row["title"] == "Conversa no café"
    assert row["media_count"] == "1"
    assert "[01:05] Ponto-chave" in row["marks"]
