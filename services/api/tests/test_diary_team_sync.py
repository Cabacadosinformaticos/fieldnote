"""Tests for phone-side team diary endpoints and incremental /team/diary/changes sync."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.models import AuditLog, DiaryNote, DiaryTab, MediaObject, Study, StudyMember, UserAccount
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


def test_phone_tabs_notes_full_lifecycle_conflicts_410_closed_and_cross_study_isolation(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Phone /team/diary handles tab/note 201/200/409/410/422, closed 409, and isolates changes by study."""
    pi = make_user(email="pi-sync@example.org")
    pi.name = "Ana"
    member = make_user(email="member-sync@example.org")
    member.name = "Bruno"
    study = make_study(title="Sync Main", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    other_study = make_study(title="Sync Other", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)
    _add_member(session, other_study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)

    pi_token = _pair(client, study.id, bearer_headers(pi), "Ana Phone")
    member_token = _pair(client, study.id, bearer_headers(member), "Bruno Phone")
    other_token = _pair(client, other_study.id, bearer_headers(pi), "Other Study Phone")

    # Create a tab and note in other_study — must never appear in study's changes, and other_tab_id is 422 in study.
    other_tab_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/tabs/{other_tab_id}",
            headers=_team_headers(other_token),
            json={"name": "Alheia", "position": 0, "base_version": None},
        ).status_code
        == 201
    )
    other_note_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/notes/{other_note_id}",
            headers=_team_headers(other_token),
            json=_note_payload(str(other_tab_id), title="Nota de outro estudo"),
        ).status_code
        == 201
    )

    # Tab create 201, resend 200, update 200, null/stale conflict 409 with details.current.
    tab_id = uuid.uuid4()
    tab_create = client.put(
        f"{TEAM}/diary/tabs/{tab_id}",
        headers=_team_headers(pi_token),
        json={"name": "Campo", "position": 1, "base_version": None},
    )
    assert tab_create.status_code == 201
    assert (
        client.put(
            f"{TEAM}/diary/tabs/{tab_id}",
            headers=_team_headers(pi_token),
            json={"name": "Campo", "position": 1, "base_version": None},
        ).status_code
        == 200
    )
    tab_update = client.put(
        f"{TEAM}/diary/tabs/{tab_id}",
        headers=_team_headers(pi_token),
        json={"name": "Campo v2", "position": 2, "base_version": 1},
    )
    assert tab_update.status_code == 200
    assert tab_update.json()["version"] == 2

    tab_null_conflict = client.put(
        f"{TEAM}/diary/tabs/{tab_id}",
        headers=_team_headers(pi_token),
        json={"name": "No base", "position": 2, "base_version": None},
    )
    assert tab_null_conflict.status_code == 409
    assert tab_null_conflict.json()["error"]["code"] == "diary_conflict"
    assert tab_null_conflict.json()["error"]["details"]["current"] == tab_update.json()

    tab_stale_conflict = client.put(
        f"{TEAM}/diary/tabs/{tab_id}",
        headers=_team_headers(pi_token),
        json={"name": "Stale", "position": 2, "base_version": 1},
    )
    assert tab_stale_conflict.status_code == 409
    assert tab_stale_conflict.json()["error"]["code"] == "diary_conflict"
    assert tab_stale_conflict.json()["error"]["details"]["current"] == tab_update.json()

    # Cross-study tab rejected with 422.
    note_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/notes/{note_id}",
            headers=_team_headers(pi_token),
            json=_note_payload(str(other_tab_id)),
        ).status_code
        == 422
    )

    # Note create 201, another member edits -> version 2, author unchanged, updated_by_user_id/name set.
    created_note = client.put(
        f"{TEAM}/diary/notes/{note_id}",
        headers=_team_headers(pi_token),
        json=_note_payload(str(tab_id), title="De Ana"),
    )
    assert created_note.status_code == 201

    edited_note = client.put(
        f"{TEAM}/diary/notes/{note_id}",
        headers=_team_headers(member_token),
        json=_note_payload(str(tab_id), title="Editado por Bruno", base_version=1),
    )
    assert edited_note.status_code == 200
    assert edited_note.json()["version"] == 2
    assert edited_note.json()["author_user_id"] == str(pi.id)
    assert edited_note.json()["author_name"] == "Ana"
    assert edited_note.json()["updated_by_user_id"] == str(member.id)
    assert edited_note.json()["updated_by_name"] == "Bruno"

    # Null base_version on existing note -> 409 diary_conflict with details.current equal to stored row.
    null_note_conflict = client.put(
        f"{TEAM}/diary/notes/{note_id}",
        headers=_team_headers(pi_token),
        json=_note_payload(str(tab_id), title="Sem versão", base_version=None),
    )
    assert null_note_conflict.status_code == 409
    assert null_note_conflict.json()["error"]["code"] == "diary_conflict"
    assert null_note_conflict.json()["error"]["details"]["current"] == edited_note.json()

    # Cannot delete tab with live note -> 409 tab_not_empty.
    not_empty = client.delete(f"{TEAM}/diary/tabs/{tab_id}", headers=_team_headers(pi_token))
    assert not_empty.status_code == 409
    assert not_empty.json()["error"]["code"] == "tab_not_empty"

    # Delete note -> 204; subsequent update/delete -> 410 diary_deleted.
    assert client.delete(f"{TEAM}/diary/notes/{note_id}", headers=_team_headers(member_token)).status_code == 204
    assert (
        client.put(
            f"{TEAM}/diary/notes/{note_id}",
            headers=_team_headers(pi_token),
            json=_note_payload(str(tab_id), base_version=3),
        ).status_code
        == 410
    )
    assert client.delete(f"{TEAM}/diary/notes/{note_id}", headers=_team_headers(pi_token)).status_code == 410

    # Delete now-empty tab -> 204; subsequent update/delete -> 410 diary_deleted.
    assert client.delete(f"{TEAM}/diary/tabs/{tab_id}", headers=_team_headers(pi_token)).status_code == 204
    assert (
        client.put(
            f"{TEAM}/diary/tabs/{tab_id}",
            headers=_team_headers(pi_token),
            json={"name": "Ressuscitar", "position": 0, "base_version": 3},
        ).status_code
        == 410
    )
    assert client.delete(f"{TEAM}/diary/tabs/{tab_id}", headers=_team_headers(pi_token)).status_code == 410

    # Changes feed excludes other_study rows and includes soft-deleted tab/note with deleted_at.
    changes = client.get(f"{TEAM}/diary/changes", headers=_team_headers(member_token))
    assert changes.status_code == 200
    body = changes.json()
    assert all(t["id"] != str(other_tab_id) for t in body["tabs"])
    assert all(n["id"] != str(other_note_id) for n in body["notes"])
    deleted_tab_row = next(t for t in body["tabs"] if t["id"] == str(tab_id))
    deleted_note_row = next(n for n in body["notes"] if n["id"] == str(note_id))
    assert deleted_tab_row["deleted_at"] is not None
    assert deleted_note_row["deleted_at"] is not None

    # Closed study: writes return 409 study_closed while /team/me and /team/diary/changes still return 200.
    member_live_tab = next(t["id"] for t in body["tabs"] if t["owner_user_id"] == str(member.id))
    live_note_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/notes/{live_note_id}",
            headers=_team_headers(member_token),
            json=_note_payload(member_live_tab, title="Live before close"),
        ).status_code
        == 201
    )

    study.status = StudyStatus.CLOSED
    session.commit()

    assert client.get(f"{TEAM}/me", headers=_team_headers(member_token)).status_code == 200
    assert client.get(f"{TEAM}/diary/changes", headers=_team_headers(member_token)).status_code == 200

    closed_writes = [
        ("put", f"/diary/tabs/{uuid.uuid4()}", {"name": "Closed", "position": 0, "base_version": None}),
        ("delete", f"/diary/tabs/{member_live_tab}", None),
        ("put", f"/diary/notes/{uuid.uuid4()}", _note_payload(member_live_tab)),
        ("delete", f"/diary/notes/{live_note_id}", None),
        (
            "post",
            "/diary/media/upload-url",
            {
                "note_id": str(live_note_id),
                "mime_type": "image/jpeg",
                "size_bytes": 100,
                "sha256": "a" * 64,
            },
        ),
    ]
    for method, suffix, payload in closed_writes:
        res = client.request(
            method.upper(), f"{TEAM}{suffix}", headers=_team_headers(member_token), json=payload
        )
        assert res.status_code == 409, f"phone closed {method} {suffix} -> {res.status_code}"
        assert res.json()["error"]["code"] == "study_closed"


def test_phone_can_edit_deleted_authors_note_in_deleted_authors_tab(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """When an author's account is deleted (SET NULL), another member's phone can still edit their note."""
    author = make_user(email="phone-author-del@example.org")
    member = make_user(email="phone-member-del@example.org")
    study = make_study(title="Phone Author Del", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, author, StudyRole.MEMBER)
    _add_member(session, study, member, StudyRole.PRINCIPAL_INVESTIGATOR)

    author_token = _pair(client, study.id, bearer_headers(author), "Author Phone")
    member_token = _pair(client, study.id, bearer_headers(member), "Member Phone")

    author_changes = client.get(f"{TEAM}/diary/changes", headers=_team_headers(author_token)).json()
    author_tab = next(t["id"] for t in author_changes["tabs"] if t["owner_user_id"] == str(author.id))
    note_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/notes/{note_id}",
            headers=_team_headers(author_token),
            json=_note_payload(author_tab, title="Before account removal"),
        ).status_code
        == 201
    )

    session.execute(delete(UserAccount).where(UserAccount.id == author.id))
    session.commit()
    session.expire_all()

    edited = client.put(
        f"{TEAM}/diary/notes/{note_id}",
        headers=_team_headers(member_token),
        json=_note_payload(author_tab, title="Edited on phone after account deletion", base_version=1),
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["author_user_id"] is None
    assert edited.json()["updated_by_user_id"] == str(member.id)


def test_phone_tab_mutations_only_owner_or_pi_for_null_owner_and_audit(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Phone tab PUT/DELETE is restricted to the tab owner; a PI may manage NULL-owner tabs; tab events are audited."""
    pi = make_user(email="pi-phone-tabs@example.org")
    pi.name = "Ana"
    member = make_user(email="member-phone-tabs@example.org")
    member.name = "Bruno"
    leaver = make_user(email="leaver-phone-tabs@example.org")
    leaver.name = "Rui"
    study = make_study(title="Phone Tab Rules", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)
    _add_member(session, study, leaver, StudyRole.MEMBER)

    pi_token = _pair(client, study.id, bearer_headers(pi), "Ana Phone")
    member_token = _pair(client, study.id, bearer_headers(member), "Bruno Phone")
    leaver_token = _pair(client, study.id, bearer_headers(leaver), "Rui Phone")

    tab_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/tabs/{tab_id}",
            headers=_team_headers(member_token),
            json={"name": "Campo", "position": 0, "base_version": None},
        ).status_code
        == 201
    )

    # The PI's phone cannot rename or delete Bruno's tab.
    denied_update = client.put(
        f"{TEAM}/diary/tabs/{tab_id}",
        headers=_team_headers(pi_token),
        json={"name": "Alheia", "position": 1, "base_version": 1},
    )
    assert denied_update.status_code == 403
    assert denied_update.json()["error"]["code"] == "diary_tab_not_owner"
    denied_delete = client.delete(
        f"{TEAM}/diary/tabs/{tab_id}", headers=_team_headers(pi_token)
    )
    assert denied_delete.status_code == 403
    assert denied_delete.json()["error"]["code"] == "diary_tab_not_owner"

    own_update = client.put(
        f"{TEAM}/diary/tabs/{tab_id}",
        headers=_team_headers(member_token),
        json={"name": "Campo v2", "position": 1, "base_version": 1},
    )
    assert own_update.status_code == 200
    assert client.delete(
        f"{TEAM}/diary/tabs/{tab_id}", headers=_team_headers(member_token)
    ).status_code == 204

    orphan_id = uuid.uuid4()
    assert (
        client.put(
            f"{TEAM}/diary/tabs/{orphan_id}",
            headers=_team_headers(leaver_token),
            json={"name": "Da saída", "position": 0, "base_version": None},
        ).status_code
        == 201
    )
    session.execute(delete(UserAccount).where(UserAccount.id == leaver.id))
    session.commit()
    session.expire_all()
    stored = session.get(DiaryTab, orphan_id)
    assert stored is not None and stored.owner_user_id is None

    # A non-PI member still cannot touch the orphaned tab; the PI can.
    assert (
        client.put(
            f"{TEAM}/diary/tabs/{orphan_id}",
            headers=_team_headers(member_token),
            json={"name": "Tentativa", "position": 0, "base_version": 1},
        ).status_code
        == 403
    )
    pi_update = client.put(
        f"{TEAM}/diary/tabs/{orphan_id}",
        headers=_team_headers(pi_token),
        json={"name": "Arquivador", "position": 2, "base_version": 1},
    )
    assert pi_update.status_code == 200
    assert pi_update.json()["version"] == 2
    assert (
        client.delete(f"{TEAM}/diary/tabs/{orphan_id}", headers=_team_headers(pi_token)).status_code
        == 204
    )

    tab_actions = list(
        session.scalars(
            select(AuditLog.action)
            .where(AuditLog.action.like("diary_tab_%"))
            .order_by(AuditLog.id)
        ).all()
    )
    assert "diary_tab_created" in tab_actions
    assert "diary_tab_updated" in tab_actions
    assert "diary_tab_deleted" in tab_actions
    pi_updated = session.scalars(
        select(AuditLog).where(
            AuditLog.action == "diary_tab_updated", AuditLog.target == str(orphan_id)
        )
    ).all()
    assert [event.actor_id for event in pi_updated] == [pi.id]
