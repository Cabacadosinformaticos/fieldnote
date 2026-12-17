"""Tests for portal team diary endpoints: tabs, notes, conflicts, media and exports."""

import csv
import io
import uuid
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models import (
    AuditLog,
    DiaryNote,
    DiaryNoteMedia,
    DiaryTab,
    MediaObject,
    OutboxEvent,
    Study,
    StudyMember,
    TeamDevice,
    TeamPairing,
    UserAccount,
)
from app.models.enums import MediaStatus, StudyKind, StudyRole, StudyStatus
from app.security import codes, tokens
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
    assert updated.json()["author_name"] == "Ana"
    assert updated.json()["updated_by_user_id"] == str(member.id)
    assert updated.json()["updated_by_name"] == "Bruno"

    # Stale base_version -> 409 diary_conflict with details.current equal to stored row.
    stored_note = client.get(_diary_url(study.id, f"/notes/{note_id}"), headers=bearer_headers(pi)).json()
    stale = client.put(
        _diary_url(study.id, f"/notes/{note_id}"),
        headers=bearer_headers(pi),
        json=_note_payload(tab_id, title="Stale edit", base_version=1),
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "diary_conflict"
    assert stale.json()["error"]["details"]["current"] == stored_note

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


def test_portal_tab_versions_cross_study_guards_and_closed_study_reads(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Cover tab versioning/conflicts/410, cross-study tab 422, non-member 403, mismatch 409 and closed reads."""
    pi = make_user(email="pi-portal@example.org")
    pi.name = "Carla"
    outsider = make_user(email="outsider-portal@example.org")
    study = make_study(title="Team A", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    other_study = make_study(title="Team B", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    part_study = make_study(title="Participants Study")
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, other_study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, part_study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    headers = bearer_headers(pi)

    # Create tab in other_study; using it for a note in study must fail 422.
    foreign_tab_id = str(uuid.uuid4())
    assert (
        client.put(
            _diary_url(other_study.id, f"/tabs/{foreign_tab_id}"),
            headers=headers,
            json={"name": "Other Study Tab", "position": 0, "base_version": None},
        ).status_code
        == 201
    )
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{uuid.uuid4()}"),
            headers=headers,
            json=_note_payload(foreign_tab_id),
        ).status_code
        == 422
    )

    # Tab lifecycle: create -> update -> null conflict -> stale conflict -> delete -> 410 on update.
    tab_id = str(uuid.uuid4())
    created_tab = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=headers,
        json={"name": "Observações", "position": 0, "base_version": None},
    )
    assert created_tab.status_code == 201

    updated_tab = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=headers,
        json={"name": "Observações v2", "position": 2, "base_version": 1},
    )
    assert updated_tab.status_code == 200
    assert updated_tab.json()["version"] == 2
    assert updated_tab.json()["name"] == "Observações v2"

    null_tab_conflict = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=headers,
        json={"name": "No version", "position": 2, "base_version": None},
    )
    assert null_tab_conflict.status_code == 409
    assert null_tab_conflict.json()["error"]["code"] == "diary_conflict"
    assert null_tab_conflict.json()["error"]["details"]["current"] == updated_tab.json()

    stale_tab_conflict = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=headers,
        json={"name": "Stale", "position": 2, "base_version": 1},
    )
    assert stale_tab_conflict.status_code == 409
    assert stale_tab_conflict.json()["error"]["code"] == "diary_conflict"
    assert stale_tab_conflict.json()["error"]["details"]["current"] == updated_tab.json()

    assert client.delete(_diary_url(study.id, f"/tabs/{tab_id}"), headers=headers).status_code == 204
    deleted_tab_update = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=headers,
        json={"name": "After delete", "position": 0, "base_version": 3},
    )
    assert deleted_tab_update.status_code == 410
    assert deleted_tab_update.json()["error"]["code"] == "diary_deleted"

    # Non-member 403 and participants study 409 study_kind_mismatch across all portal diary endpoints.
    dummy_id = str(uuid.uuid4())
    portal_checks = [
        ("post", "/pairings", {}),
        ("get", "/devices", None),
        ("delete", f"/devices/{dummy_id}", None),
        ("get", "", None),
        ("get", f"/notes/{dummy_id}", None),
        ("put", f"/tabs/{dummy_id}", {"name": "X", "position": 0, "base_version": None}),
        ("delete", f"/tabs/{dummy_id}", None),
        ("put", f"/notes/{dummy_id}", _note_payload(dummy_id)),
        ("delete", f"/notes/{dummy_id}", None),
        (
            "post",
            "/media/upload-url",
            {"note_id": dummy_id, "mime_type": "image/jpeg", "size_bytes": 100, "sha256": "a" * 64},
        ),
        ("get", "/export.json", None),
        ("get", "/export.csv", None),
    ]
    for method, suffix, payload in portal_checks:
        non_member = client.request(
            method.upper(), _diary_url(study.id, suffix), headers=bearer_headers(outsider), json=payload
        )
        assert non_member.status_code == 403, f"outsider {method} {suffix} -> {non_member.status_code}"

        mismatch = client.request(
            method.upper(), _diary_url(part_study.id, suffix), headers=headers, json=payload
        )
        assert mismatch.status_code == 409, f"mismatch {method} {suffix} -> {mismatch.status_code}"
        assert mismatch.json()["error"]["code"] == "study_kind_mismatch"

    # Closed study: writes return 409 study_closed while reads keep working.
    live_tab = client.get(_diary_url(study.id), headers=headers).json()["tabs"][0]["id"]
    live_note_id = str(uuid.uuid4())
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{live_note_id}"),
            headers=headers,
            json=_note_payload(live_tab, title="Before close"),
        ).status_code
        == 201
    )
    study.status = StudyStatus.CLOSED
    session.commit()

    closed_writes = [
        ("post", "/pairings", {}),
        ("put", f"/tabs/{uuid.uuid4()}", {"name": "New", "position": 0, "base_version": None}),
        ("delete", f"/tabs/{live_tab}", None),
        ("put", f"/notes/{uuid.uuid4()}", _note_payload(live_tab)),
        ("delete", f"/notes/{live_note_id}", None),
        (
            "post",
            "/media/upload-url",
            {"note_id": live_note_id, "mime_type": "image/jpeg", "size_bytes": 100, "sha256": "a" * 64},
        ),
    ]
    for method, suffix, payload in closed_writes:
        res = client.request(method.upper(), _diary_url(study.id, suffix), headers=headers, json=payload)
        assert res.status_code == 409, f"closed {method} {suffix} -> {res.status_code}"
        assert res.json()["error"]["code"] == "study_closed"

    for suffix in ("", f"/notes/{live_note_id}", "/devices", "/export.json", "/export.csv"):
        res = client.get(_diary_url(study.id, suffix), headers=headers)
        assert res.status_code == 200, f"closed read {suffix} -> {res.status_code}"


def test_portal_diary_filters_pagination_and_search(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """GET /diary filters by author_user_id, tab_id, q (escaping %_), include_deleted and paginates."""
    ana = make_user(email="ana-filter@example.org")
    ana.name = "Ana"
    bruno = make_user(email="bruno-filter@example.org")
    bruno.name = "Bruno"
    study = make_study(title="Filter Study", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, ana, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, bruno, StudyRole.MEMBER)

    tab_a = str(uuid.uuid4())
    tab_b = str(uuid.uuid4())
    assert (
        client.put(
            _diary_url(study.id, f"/tabs/{tab_a}"),
            headers=bearer_headers(ana),
            json={"name": "Rio", "position": 0, "base_version": None},
        ).status_code
        == 201
    )
    assert (
        client.put(
            _diary_url(study.id, f"/tabs/{tab_b}"),
            headers=bearer_headers(bruno),
            json={"name": "Praça", "position": 0, "base_version": None},
        ).status_code
        == 201
    )

    n1 = str(uuid.uuid4())
    n2 = str(uuid.uuid4())
    n3 = str(uuid.uuid4())
    client.put(
        _diary_url(study.id, f"/notes/{n1}"),
        headers=bearer_headers(ana),
        json=_note_payload(tab_a, title="100%_humidade", taken_at="2026-12-10T10:00:00+00:00"),
    )
    client.put(
        _diary_url(study.id, f"/notes/{n2}"),
        headers=bearer_headers(ana),
        json=_note_payload(tab_a, title="Normal note", taken_at="2026-12-10T09:00:00+00:00"),
    )
    client.put(
        _diary_url(study.id, f"/notes/{n3}"),
        headers=bearer_headers(bruno),
        json=_note_payload(tab_b, title="Deleted note", taken_at="2026-12-10T11:00:00+00:00"),
    )
    client.delete(_diary_url(study.id, f"/notes/{n3}"), headers=bearer_headers(bruno))

    by_search = client.get(
        _diary_url(study.id), headers=bearer_headers(ana), params={"q": "%_"}
    ).json()
    assert [n["id"] for n in by_search["notes"]] == [n1]

    by_author = client.get(
        _diary_url(study.id),
        headers=bearer_headers(ana),
        params={"author_user_id": str(ana.id), "limit": 1, "offset": 1},
    ).json()
    assert by_author["total"] == 2
    assert [n["id"] for n in by_author["notes"]] == [n2]

    with_deleted = client.get(
        _diary_url(study.id),
        headers=bearer_headers(bruno),
        params={"tab_id": tab_b, "include_deleted": "true"},
    ).json()
    assert [n["id"] for n in with_deleted["notes"]] == [n3]
    assert with_deleted["notes"][0]["deleted_at"] is not None


def test_account_deletion_sets_null_allows_member_edit_and_study_deletion_cascades(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Deleting a researcher sets diary author/tab owner to NULL (remaining editable by members); deleting study cascades."""
    author = make_user(email="author-del@example.org")
    author.name = "Autora"
    colleague = make_user(email="colleague-del@example.org")
    colleague.name = "Colega"
    study = make_study(title="Cascade Study", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, colleague, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, author, StudyRole.MEMBER)

    tab_id = uuid.uuid4()
    note_id = uuid.uuid4()
    assert (
        client.put(
            _diary_url(study.id, f"/tabs/{tab_id}"),
            headers=bearer_headers(author),
            json={"name": "Aba da Autora", "position": 0, "base_version": None},
        ).status_code
        == 201
    )
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{note_id}"),
            headers=bearer_headers(author),
            json=_note_payload(str(tab_id), title="Nota preservada"),
        ).status_code
        == 201
    )

    colleague_tab_id = uuid.uuid4()
    assert (
        client.put(
            _diary_url(study.id, f"/tabs/{colleague_tab_id}"),
            headers=bearer_headers(colleague),
            json={"name": "Aba do Colega", "position": 0, "base_version": None},
        ).status_code
        == 201
    )

    # Also seed a pairing, a device, and a media attachment to verify full FK behavior.
    pairing = TeamPairing(
        study_id=study.id,
        user_id=author.id,
        code_hash=codes.hash_code(codes.generate_personal_code()),
        expires_at=datetime.now(UTC),
    )
    device = TeamDevice(
        study_id=study.id,
        user_id=author.id,
        label="Author phone",
        token_hash=tokens.hash_token(codes.generate_device_token()),
    )
    media = _make_diary_media(session, study.id, note_id)
    session.add_all([pairing, device])
    session.flush()
    session.add(DiaryNoteMedia(note_id=note_id, media_object_id=media.id, position=0))
    session.commit()
    pairing_id = pairing.id
    device_id = device.id
    author_id = author.id
    study_id = study.id

    # Deleting the author account cascades pairing/device and SET NULLs tab owner + note author.
    session.execute(delete(UserAccount).where(UserAccount.id == author_id))
    session.commit()
    session.expire_all()

    assert session.get(TeamPairing, pairing_id) is None
    assert session.get(TeamDevice, device_id) is None
    stored_tab = session.get(DiaryTab, tab_id)
    stored_note = session.get(DiaryNote, note_id)
    assert stored_tab is not None and stored_tab.owner_user_id is None
    assert stored_note is not None and stored_note.author_user_id is None
    assert stored_note.updated_by_user_id is None

    # Another member can read and still edit the deleted author's note inside the deleted author's tab.
    edited = client.put(
        _diary_url(study_id, f"/notes/{note_id}"),
        headers=bearer_headers(colleague),
        json=_note_payload(str(tab_id), title="Atualizada pelo colega", base_version=1),
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["author_user_id"] is None
    assert edited.json()["author_name"] is None
    assert edited.json()["updated_by_user_id"] == str(colleague.id)
    assert edited.json()["updated_by_name"] == "Colega"

    # Moving a deleted author's note into another live user's tab is still refused 422.
    moved = client.put(
        _diary_url(study_id, f"/notes/{note_id}"),
        headers=bearer_headers(colleague),
        json=_note_payload(str(colleague_tab_id), title="Wrong tab", base_version=2),
    )
    assert moved.status_code == 422

    # Deleting the study cascades all remaining diary rows.
    session.execute(delete(Study).where(Study.id == study_id))
    session.commit()
    assert session.scalar(select(func.count()).select_from(DiaryTab).where(DiaryTab.study_id == study_id)) == 0
    assert session.scalar(select(func.count()).select_from(DiaryNote).where(DiaryNote.study_id == study_id)) == 0
    assert (
        session.scalar(
            select(func.count()).select_from(DiaryNoteMedia).where(DiaryNoteMedia.note_id == note_id)
        )
        == 0
    )


def test_portal_tab_mutations_only_owner_or_pi_for_null_owner_and_audit(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
) -> None:
    """Only the owner may rename/reorder/delete a tab; a PI may manage an orphaned (NULL owner) tab; tab events are audited."""
    pi = make_user(email="pi-tabs@example.org")
    pi.name = "Ana"
    co = make_user(email="co-tabs@example.org")
    co.name = "Carla"
    member = make_user(email="member-tabs@example.org")
    member.name = "Bruno"
    leaver = make_user(email="leaver-tabs@example.org")
    leaver.name = "Rui"
    study = make_study(title="Tab rules", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, pi, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, co, StudyRole.CO_INVESTIGATOR)
    _add_member(session, study, member, StudyRole.MEMBER)
    _add_member(session, study, leaver, StudyRole.MEMBER)

    tab_id = str(uuid.uuid4())
    created = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=bearer_headers(member),
        json={"name": "Campo", "position": 0, "base_version": None},
    )
    assert created.status_code == 201
    assert created.json()["owner_user_id"] == str(member.id)

    # PI, co-investigator and other members cannot rename or delete someone else's tab.
    for other in (pi, co):
        denied_update = client.put(
            _diary_url(study.id, f"/tabs/{tab_id}"),
            headers=bearer_headers(other),
            json={"name": "Alheio", "position": 1, "base_version": 1},
        )
        assert denied_update.status_code == 403
        assert denied_update.json()["error"]["code"] == "diary_tab_not_owner"
        denied_delete = client.delete(
            _diary_url(study.id, f"/tabs/{tab_id}"), headers=bearer_headers(other)
        )
        assert denied_delete.status_code == 403
        assert denied_delete.json()["error"]["code"] == "diary_tab_not_owner"

    own_update = client.put(
        _diary_url(study.id, f"/tabs/{tab_id}"),
        headers=bearer_headers(member),
        json={"name": "Campo v2", "position": 3, "base_version": 1},
    )
    assert own_update.status_code == 200
    assert own_update.json()["version"] == 2
    assert client.delete(
        _diary_url(study.id, f"/tabs/{tab_id}"), headers=bearer_headers(member)
    ).status_code == 204

    # A member leaves the study: their tab keeps a NULL owner and the PI may manage it.
    orphan_id = uuid.uuid4()
    assert (
        client.put(
            _diary_url(study.id, f"/tabs/{orphan_id}"),
            headers=bearer_headers(leaver),
            json={"name": "Da saída", "position": 0, "base_version": None},
        ).status_code
        == 201
    )
    session.execute(delete(UserAccount).where(UserAccount.id == leaver.id))
    session.commit()
    session.expire_all()
    stored = session.get(DiaryTab, orphan_id)
    assert stored is not None and stored.owner_user_id is None

    # Non-PI members still cannot touch the orphaned tab.
    assert (
        client.put(
            _diary_url(study.id, f"/tabs/{orphan_id}"),
            headers=bearer_headers(member),
            json={"name": "Tentativa", "position": 0, "base_version": 1},
        ).status_code
        == 403
    )
    assert (
        client.delete(
            _diary_url(study.id, f"/tabs/{orphan_id}"), headers=bearer_headers(member)
        ).status_code
        == 403
    )

    pi_update = client.put(
        _diary_url(study.id, f"/tabs/{orphan_id}"),
        headers=bearer_headers(pi),
        json={"name": "Arquivador", "position": 1, "base_version": 1},
    )
    assert pi_update.status_code == 200
    assert pi_update.json()["version"] == 2
    assert pi_update.json()["owner_user_id"] is None
    assert (
        client.delete(
            _diary_url(study.id, f"/tabs/{orphan_id}"), headers=bearer_headers(pi)
        ).status_code
        == 204
    )

    actions = list(
        session.scalars(
            select(AuditLog.action)
            .where(AuditLog.action.like("diary_tab_%"))
            .order_by(AuditLog.id)
        ).all()
    )
    assert "diary_tab_created" in actions
    assert "diary_tab_updated" in actions
    assert "diary_tab_deleted" in actions
    # The orphaned tab's events were written for the member who created it, then the PI who adopted it.
    orphan_created = session.scalars(
        select(AuditLog).where(
            AuditLog.action == "diary_tab_created", AuditLog.target == str(orphan_id)
        )
    ).all()
    assert len(orphan_created) == 1
    assert orphan_created[0].details is not None
    assert orphan_created[0].details.get("study_id") == str(study.id)
    pi_updated = session.scalars(
        select(AuditLog).where(
            AuditLog.action == "diary_tab_updated", AuditLog.target == str(orphan_id)
        )
    ).all()
    assert [event.actor_id for event in pi_updated] == [pi.id]
    pi_deleted = session.scalars(
        select(AuditLog).where(
            AuditLog.action == "diary_tab_deleted", AuditLog.target == str(orphan_id)
        )
    ).all()
    assert [event.actor_id for event in pi_deleted] == [pi.id]
