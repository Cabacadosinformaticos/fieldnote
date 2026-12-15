"""Tests for team diary JSON and CSV exports: content, filters, deleted exclusion and formula safety."""

import csv
import io
import uuid
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import MediaObject, Study, StudyMember, UserAccount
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
        "title": "Observation",
        "body": "Details",
        "taken_at": "2026-12-12T10:00:00+00:00",
        "marks": [],
        "media_ids": [],
        "base_version": None,
    }
    payload.update(overrides)
    return payload


def test_export_json_and_csv_filters_deleted_exclusion_and_formula_safety(
    client: TestClient,
    session: Session,
    make_user,
    make_study,
    bearer_headers,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exports include author, tab, marks and media; author/tab/q filters work; deleted notes excluded by default."""
    ana = make_user(email="ana-exp@example.org")
    ana.name = "Ana Costa"
    bruno = make_user(email="bruno-exp@example.org")
    bruno.name = "Bruno Dias"
    study = make_study(title="Export Study", kind=StudyKind.TEAM, status=StudyStatus.RUNNING)
    _add_member(session, study, ana, StudyRole.PRINCIPAL_INVESTIGATOR)
    _add_member(session, study, bruno, StudyRole.MEMBER)

    tab_ana_1 = str(uuid.uuid4())
    tab_ana_2 = str(uuid.uuid4())
    tab_bruno = str(uuid.uuid4())
    for user, tid, name in (
        (ana, tab_ana_1, "Entrevistas"),
        (ana, tab_ana_2, "Observações"),
        (bruno, tab_bruno, "Campo"),
    ):
        assert (
            client.put(
                _diary_url(study.id, f"/tabs/{tid}"),
                headers=bearer_headers(user),
                json={"name": name, "position": 0, "base_version": None},
            ).status_code
            == 201
        )

    n1 = uuid.uuid4()
    audio = MediaObject(
        id=uuid.uuid4(),
        entry_id=None,
        object_key=storage.diary_object_key(study.id, n1, uuid.uuid4()),
        mime_type="audio/mp4",
        size_bytes=1024,
        sha256="a" * 64,
        status=MediaStatus.PENDING,
    )
    session.add(audio)
    session.commit()
    monkeypatch.setattr(storage, "object_exists", lambda _key: True)
    monkeypatch.setattr(
        storage,
        "presign_get",
        lambda key, *, endpoint=None: (f"https://dash.test/{key}", datetime.now(UTC)),
    )

    assert (
        client.put(
            _diary_url(study.id, f"/notes/{n1}"),
            headers=bearer_headers(ana),
            json=_note_payload(
                tab_ana_1,
                kind="conversation",
                title="Conversa no mercado",
                body="Texto 1",
                taken_at="2026-12-12T12:00:00+00:00",
                latitude=38.71,
                longitude=-9.14,
                weather={"temperature_c": 18.0},
                marks=[{"media_id": str(audio.id), "offset_ms": 125_000, "text": "Início"}],
                media_ids=[str(audio.id)],
            ),
        ).status_code
        == 201
    )
    audio.status = MediaStatus.PROCESSED
    session.commit()

    n2 = uuid.uuid4()
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{n2}"),
            headers=bearer_headers(ana),
            json=_note_payload(
                tab_ana_2,
                title="=HYPERLINK(\"http://evil\")",
                body="+SUM(A1:A2)",
                taken_at="2026-12-12T11:00:00+00:00",
            ),
        ).status_code
        == 201
    )

    n3 = uuid.uuid4()
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{n3}"),
            headers=bearer_headers(bruno),
            json=_note_payload(
                tab_bruno,
                title="Nota do Bruno",
                body="Na praça",
                taken_at="2026-12-12T10:00:00+00:00",
            ),
        ).status_code
        == 201
    )

    n_deleted = uuid.uuid4()
    assert (
        client.put(
            _diary_url(study.id, f"/notes/{n_deleted}"),
            headers=bearer_headers(bruno),
            json=_note_payload(tab_bruno, title="Apagada"),
        ).status_code
        == 201
    )
    assert (
        client.delete(_diary_url(study.id, f"/notes/{n_deleted}"), headers=bearer_headers(bruno)).status_code
        == 204
    )

    headers = bearer_headers(ana)

    # Full JSON export excludes deleted note.
    full_json = client.get(_diary_url(study.id, "/export.json"), headers=headers)
    assert full_json.status_code == 200
    assert full_json.headers["cache-control"] == "no-store"
    assert f"diary-{study.id}.json" in full_json.headers["content-disposition"]
    assert full_json.json()["total"] == 3
    assert [n["id"] for n in full_json.json()["notes"]] == [str(n1), str(n2), str(n3)]

    # Full CSV export excludes deleted note and neutralises spreadsheet formulas.
    full_csv = client.get(_diary_url(study.id, "/export.csv"), headers=headers)
    assert full_csv.status_code == 200
    assert full_csv.headers["cache-control"] == "no-store"
    assert f"diary-{study.id}.csv" in full_csv.headers["content-disposition"]
    csv_rows = list(csv.DictReader(io.StringIO(full_csv.text)))
    assert [r["id"] for r in csv_rows] == [str(n1), str(n2), str(n3)]
    assert csv_rows[0]["author"] == "Ana Costa"
    assert csv_rows[0]["tab"] == "Entrevistas"
    assert csv_rows[0]["weather"] == "18.0 C"
    assert csv_rows[0]["marks"] == "[02:05] Início"
    assert csv_rows[1]["title"].startswith("'=")
    assert csv_rows[1]["body"].startswith("'+")

    # Filter by author_user_id on both JSON and CSV.
    by_bruno_json = client.get(
        _diary_url(study.id, "/export.json"),
        headers=headers,
        params={"author_user_id": str(bruno.id)},
    ).json()
    assert [n["id"] for n in by_bruno_json["notes"]] == [str(n3)]
    assert by_bruno_json["notes"][0]["author_name"] == "Bruno Dias"
    assert by_bruno_json["notes"][0]["tab_name"] == "Campo"

    by_bruno_csv = list(
        csv.DictReader(
            io.StringIO(
                client.get(
                    _diary_url(study.id, "/export.csv"),
                    headers=headers,
                    params={"author_user_id": str(bruno.id)},
                ).text
            )
        )
    )
    assert [r["id"] for r in by_bruno_csv] == [str(n3)]

    # Filter by tab_id on both JSON and CSV.
    by_tab_json = client.get(
        _diary_url(study.id, "/export.json"),
        headers=headers,
        params={"tab_id": tab_ana_1},
    ).json()
    assert [n["id"] for n in by_tab_json["notes"]] == [str(n1)]
    assert by_tab_json["notes"][0]["marks"][0]["text"] == "Início"
    assert by_tab_json["notes"][0]["media"][0]["url"].startswith("https://dash.test/diary/")

    by_tab_csv = list(
        csv.DictReader(
            io.StringIO(
                client.get(
                    _diary_url(study.id, "/export.csv"),
                    headers=headers,
                    params={"tab_id": tab_ana_1},
                ).text
            )
        )
    )
    assert [r["id"] for r in by_tab_csv] == [str(n1)]
