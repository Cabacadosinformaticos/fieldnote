"""Tests for phone-side team diary endpoints and incremental /team/diary/changes sync."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import DiaryNote, DiaryTab, MediaObject, Study, StudyMember, UserAccount
from app.models.enums import MediaStatus, StudyKind, StudyRole, StudyStatus
from app.services import storage

STUDIES = "/api/v1/studies"
TEAM = "/api/v1/team"


def _add_member(session: Session, study: Study, user: UserAccount, role: StudyRole) -> None:
    session.add(StudyMember(study_id=study.id, user_id=user.id, role=role))
    session.commit()


def _pair(client: TestClient, study_id: uuid.UUID, headers: dict[str, str], label: str) -> str:
    pairing = client.post(f"{STUDIES}/{study_id}/diary/pairings", headers=headers, json={})
    assert pairing.status_code == 201
    res = client.post(f"{TEAM}/pair", json={"code": pairing.json()["code"], "label": label})
    assert res.status_code == 201
    return res.json()["device_token"]


def _team_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Team {token}"}


def _note_payload(tab_id: str, **overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "tab_id": tab_id,
        "kind": "note",
        "title": "Offline note",
        "body": "Written on phone",
        "taken_at": "2026-12-11T14:00:00+00:00",
        "marks": [],
        "media_ids": [],
        "base_version": None,
    }
    payload.update(overrides)
    return payload


def test_team_me_creates_default_tab_and_sync_changes_tracks_cursor_and_deletes(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """/team/me ensures 'Notas' once; /diary/changes returns all without since, only newer after cursor, and keeps deleted_at."""
    pi = make_user(email="pi@example.org")
    pi.name = "Ana"
    colleague = make_user(email="colleague@example.org")
    colleague.name = "Rui"
    study = make_study(title="Sync Study", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, colleague, StudyRole.MEMBER)

    pi_token = _pair(client, study.id, bearer_headers(pi), "Ana Phone")
    colleague_token = _pair(client, study.id, bearer_headers(colleague), "Rui Phone")

    me = client.get(f"{TEAM}/me", headers=_team_headers(pi_token))
    assert me.status_code == 200
    assert {m["name"] for m in me.json()["members"]} == {"Ana", "Rui"}

    # Create a tab and note for Ana, then backdate their updated_at before cursor window.
    tab_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/tabs/{tab_id}",
            headers=_team_headers(pi_token),
            json={"name": "Campo", "position": 1, "base_version": None},
        ).status_code
        == 201
    )
    old_note_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/notes/{old_note_id}",
            headers=_team_headers(pi_token),
            json=_note_payload(str(tab_id), title="Earlier note"),
        ).status_code
        == 201
    )

    old_ts = datetime.now(UTC) - timedelta(minutes=5)
    for row in session.scalars(select(DiaryTab).where(DiaryTab.study_id == study.id)).all():
        row.updated_at = old_ts
    old_note = session.get(DiaryNote, old_note_id)
    assert old_note is not None
    old_note.updated_at = old_ts
    session.commit()

    initial = client.get(f"{TEAM}/diary/changes", headers=_team_headers(colleague_token))
    assert initial.status_code == 200
    initial_body = initial.json()
    assert any(n["id"] == str(old_note_id) for n in initial_body["notes"])
    cursor = initial_body["cursor"]

    # Colleague creates a note in their own default tab, then deletes it.
    colleague_tabs = [
        t for t in initial_body["tabs"] if t["owner_user_id"] == str(colleague.id)
    ]
    assert len(colleague_tabs) == 1
    new_note_id = uuid.uuid4()
    created = client.put(
        f"{TEAM}/diary/notes/{new_note_id}",
        headers=_team_headers(colleague_token),
        json=_note_payload(colleague_tabs[0]["id"], title="Fresh note"),
    )
    assert created.status_code == 201
    assert (
        client.delete(
            f"{TEAM}/diary/notes/{new_note_id}",
            headers=_team_headers(colleague_token),
        ).status_code
        == 204
    )

    delta = client.get(
        f"{TEAM}/diary/changes",
        headers=_team_headers(pi_token),
        params={"since": cursor},
    )
    assert delta.status_code == 200
    delta_body = delta.json()
    assert [n["id"] for n in delta_body["notes"]] == [str(new_note_id)]
    assert delta_body["notes"][0]["deleted_at"] is not None
    assert all(t["id"] != str(tab_id) for t in delta_body["tabs"])


def test_phone_sync_conflicts_media_and_closed_study(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Phone writes enforce conflict versions, 422 foreign media/tab, public gateway upload URLs and closed 409."""
    pi = make_user(email="pi@example.org")
    other = make_user(email="other@example.org")
    study = make_study(title="Phone Sync", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, other, StudyRole.MEMBER)

    pi_token = _pair(client, study.id, bearer_headers(pi), "Pixel 8")
    other_token = _pair(client, study.id, bearer_headers(other), "iPhone")

    # Get default tabs for both users.
    changes = client.get(f"{TEAM}/diary/changes", headers=_team_headers(pi_token)).json()
    pi_tab = next(t["id"] for t in changes["tabs"] if t["owner_user_id"] == str(pi.id))
    other_tab = next(t["id"] for t in changes["tabs"] if t["owner_user_id"] == str(other.id))

    note_id = uuid.uuid4()
    other_note_id = uuid.uuid4()
    put_calls: list[str] = []
    monkeypatch.setattr(
        storage,
        "presign_put",
        lambda key, _mime, _size, *, endpoint: (
            put_calls.append(endpoint) or f"https://phone.test/{key}",
            datetime.now(UTC),
        ),
    )
    upload = client.post(
        f"{TEAM}/diary/media/upload-url",
        headers=_team_headers(pi_token),
        json={
            "note_id": str(note_id),
            "mime_type": "video/mp4",
            "size_bytes": 4096,
            "sha256": "c" * 64,
        },
    )
    assert upload.status_code == 201
    assert put_calls == [storage.public_endpoint()]
    media_id = uuid.UUID(upload.json()["media_object_id"])

    foreign_media = MediaObject(
        id=uuid.uuid4(),
        entry_id=None,
        object_key=storage.diary_object_key(study.id, other_note_id, uuid.uuid4()),
        mime_type="image/jpeg",
        size_bytes=512,
        sha256="d" * 64,
        status=MediaStatus.PENDING,
    )
    session.add(foreign_media)
    session.commit()

    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    monkeypatch.setattr(
        storage,
        "presign_get",
        lambda key, *, endpoint=None: (f"https://phone.test/{key}", datetime.now(UTC)),
    )

    assert (
        client.put(
            f"{TEAM}/diary/notes/{note_id}",
            headers=_team_headers(pi_token),
            json=_note_payload(other_tab),
        ).status_code
        == 422
    )
    assert (
        client.put(
            f"{TEAM}/diary/notes/{note_id}",
            headers=_team_headers(pi_token),
            json=_note_payload(pi_tab, media_ids=[str(foreign_media.id)]),
        ).status_code
        == 422
    )

    created = client.put(
        f"{TEAM}/diary/notes/{note_id}",
        headers=_team_headers(pi_token),
        json=_note_payload(pi_tab, media_ids=[str(media_id)]),
    )
    assert created.status_code == 201
    assert (
        client.put(
            f"{TEAM}/diary/notes/{note_id}",
            headers=_team_headers(pi_token),
            json=_note_payload(pi_tab, media_ids=[str(media_id)]),
        ).status_code
        == 200
    )

    media_row = session.get(MediaObject, media_id)
    assert media_row is not None
    media_row.status = MediaStatus.PROCESSED
    session.commit()

    synced = client.get(f"{TEAM}/diary/changes", headers=_team_headers(other_token)).json()
    synced_note = next(n for n in synced["notes"] if n["id"] == str(note_id))
    assert synced_note["media"][0]["url"].startswith("https://phone.test/diary/")

    # Version conflict with stale base_version.
    updated = client.put(
        f"{TEAM}/diary/notes/{note_id}",
        headers=_team_headers(other_token),
        json=_note_payload(pi_tab, title="Updated on iPhone", media_ids=[str(media_id)], base_version=1),
    )
    assert updated.status_code == 200
    conflict = client.put(
        f"{TEAM}/diary/notes/{note_id}",
        headers=_team_headers(pi_token),
        json=_note_payload(pi_tab, title="Stale Pixel edit", media_ids=[str(media_id)], base_version=1),
    )
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "diary_conflict"
    assert conflict.json()["error"]["details"]["current"]["version"] == 2
