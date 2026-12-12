"""Tests for Wave 3 schema, Alembic upgrade/downgrade safety, and route/weather validators."""

import os
import subprocess
import sys
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import (
    Activity,
    ActivityTemplate,
    Entry,
    FieldNote,
    FieldNoteMedia,
    MediaObject,
    Study,
    UserAccount,
)
from app.models.enums import EntryType, MediaStatus
from app.schemas.activities import ActivityCreate
from app.schemas.entries_upload import EntrySubmitRequest
from app.schemas.entry_context import (
    RouteIn,
    RoutePoint,
    Weather,
    route_to_json,
    weather_to_json,
)

API_DIR = Path(__file__).resolve().parents[1]


def _migration(
    database_url: str, revision: str, command: str = "upgrade"
) -> subprocess.CompletedProcess[str]:
    """Run Alembic in a subprocess against the temporary migration database."""
    environment = os.environ.copy()
    environment["FIELDNOTE_DATABASE_URL"] = database_url
    return subprocess.run(
        [
            sys.executable,
            "-m",
            "alembic",
            "-c",
            str(API_DIR / "alembic.ini"),
            command,
            revision,
        ],
        cwd=API_DIR,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )


def test_wave3_migration_upgrades_downgrades_and_refuses_drawing_loss() -> None:
    """Verify Wave 3 Alembic upgrade/downgrade round-trip and guard against dropping 'drawing' data."""
    # Yes, this spins up a real _mig database; slowest test in the suite by far.
    base_url = make_url(settings.database_url)
    database_name = f"{base_url.database}_mig"
    maintenance_database = base_url.database if base_url.database != database_name else "postgres"
    maintenance_engine = create_engine(
        base_url.set(database=maintenance_database),
        isolation_level="AUTOCOMMIT",
    )
    migration_url = base_url.set(database=database_name)
    quoted_name = database_name.replace('"', '""')
    engine = None

    try:
        with maintenance_engine.connect() as connection:
            connection.execute(text(f'DROP DATABASE IF EXISTS "{quoted_name}"'))
            connection.execute(text(f'CREATE DATABASE "{quoted_name}"'))

        result = _migration(
            migration_url.render_as_string(hide_password=False),
            "0013_participant_left_at",
        )
        assert result.returncode == 0, result.stderr

        engine = create_engine(migration_url)
        study_id = uuid.uuid4()
        activity_id = uuid.uuid4()
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO study (id, title, timezone, max_prompts_per_day, "
                    "max_prompts_per_slot, schedule_style, device_salt) "
                    "VALUES (:id, 'Migration study', 'UTC', 4, 2, 'balanced', :salt)"
                ),
                {"id": study_id, "salt": b"x" * 32},
            )
            connection.execute(
                text(
                    "INSERT INTO activity (id, study_id, title, entry_types, prompts_per_day, "
                    "window_start, window_end, min_gap_minutes, expected_minutes) "
                    "VALUES (:id, :study_id, 'Existing activity', ARRAY['photo'], 1, "
                    "'09:00', '10:00', 0, 5)"
                ),
                {"id": activity_id, "study_id": study_id},
            )

        # Seed a row with 'drawing' on activity and on entry to verify downgrade aborts rather than losing data.
        result = _migration(migration_url.render_as_string(hide_password=False), "head")
        assert result.returncode == 0, result.stderr

        with engine.connect() as connection:
            assert {
                "route",
                "weather",
                "from_gallery",
                "captured_at",
            } <= {column["name"] for column in inspect(connection).get_columns("entry")}
            assert "track_route" in {
                column["name"] for column in inspect(connection).get_columns("activity")
            }
            assert {
                "field_note",
                "field_note_media",
                "activity_template",
            } <= set(inspect(connection).get_table_names())
            enum_value = connection.scalar(
                text(
                    "SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid "
                    "WHERE t.typname = 'entry_type' AND e.enumlabel = 'drawing'"
                )
            )
            assert enum_value == 1
            constraint = connection.scalar(
                text(
                    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                    "WHERE conname = 'ck_activity_entry_types_valid'"
                )
            )
            assert "drawing" in constraint

        result = _migration(
            migration_url.render_as_string(hide_password=False),
            "0013_participant_left_at",
            "downgrade",
        )
        assert result.returncode == 0, result.stderr
        with engine.connect() as connection:
            assert {
                "route",
                "weather",
                "from_gallery",
                "captured_at",
            }.isdisjoint(
                {column["name"] for column in inspect(connection).get_columns("entry")}
            )
            assert "track_route" not in {
                column["name"] for column in inspect(connection).get_columns("activity")
            }
            assert {
                "field_note",
                "field_note_media",
                "activity_template",
            }.isdisjoint(set(inspect(connection).get_table_names()))
            assert connection.scalar(
                text("SELECT title FROM activity WHERE id = :id"), {"id": activity_id}
            ) == "Existing activity"

        # Seed a row with 'drawing' on activity and on entry to verify downgrade aborts rather than losing data.
        result = _migration(migration_url.render_as_string(hide_password=False), "head")
        assert result.returncode == 0, result.stderr
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE activity SET entry_types = ARRAY['drawing'] WHERE id = :id"),
                {"id": activity_id},
            )
        result = _migration(
            migration_url.render_as_string(hide_password=False),
            "0013_participant_left_at",
            "downgrade",
        )
        assert result.returncode != 0
        assert "drawing" in result.stderr.lower()
        with engine.begin() as connection:
            connection.execute(
                text("UPDATE activity SET entry_types = ARRAY['photo'] WHERE id = :id"),
                {"id": activity_id},
            )
        participant_id = uuid.uuid4()
        with engine.begin() as connection:
            connection.execute(
                text("INSERT INTO participant (id, study_id) VALUES (:id, :study_id)"),
                {"id": participant_id, "study_id": study_id},
            )
            connection.execute(
                text(
                    "INSERT INTO entry (id, participant_id, entry_type, content_sha256, "
                    "recorded_at) VALUES (:id, :participant_id, 'drawing', :hash, now())"
                ),
                {
                    "id": uuid.uuid4(),
                    "participant_id": participant_id,
                    "hash": "a" * 64,
                },
            )
        result = _migration(
            migration_url.render_as_string(hide_password=False),
            "0013_participant_left_at",
            "downgrade",
        )
        assert result.returncode != 0
        assert "drawing" in result.stderr.lower()
    finally:
        # esta base de dados temporária é apagada no finally mesmo se falhar
        if engine is not None:
            engine.dispose()
        with maintenance_engine.connect() as connection:
            connection.execute(text(f'DROP DATABASE IF EXISTS "{quoted_name}"'))
        maintenance_engine.dispose()


def test_field_note_media_cascades_and_cannot_be_reused(
    session: Session, make_user
) -> None:
    """Enforce 1-to-1 media ownership across field notes and cascade link deletion on note delete."""
    owner: UserAccount = make_user()
    note = FieldNote(owner_user_id=owner.id, title="Field observation", taken_at=datetime.now(UTC))
    media = [
        MediaObject(
            entry_id=None,
            object_key=f"notes/{index}.jpg",
            mime_type="image/jpeg",
            size_bytes=10,
            sha256=f"{index:064x}",
            status=MediaStatus.UPLOADED,
        )
        for index in (1, 2)
    ]
    session.add_all([note, *media])
    session.flush()
    links = [
        FieldNoteMedia(field_note_id=note.id, media_object_id=item.id, position=index)
        for index, item in enumerate(media)
    ]
    session.add_all(links)
    session.commit()

    other_note = FieldNote(
        owner_user_id=owner.id,
        title="Another observation",
        taken_at=datetime.now(UTC),
    )
    session.add(other_note)
    session.flush()
    session.add(
        FieldNoteMedia(field_note_id=other_note.id, media_object_id=media[0].id, position=0)
    )
    with pytest.raises(IntegrityError):
        session.flush()
    session.rollback()

    note = session.get(FieldNote, note.id)
    assert note is not None
    session.delete(note)
    session.commit()
    assert session.query(FieldNoteMedia).count() == 0
    assert session.get(MediaObject, media[0].id) is not None


def test_entry_context_round_trips_and_route_length_is_constrained(
    session: Session, make_study, make_participant
) -> None:
    """Check route/weather JSON columns round-trip and DB rejects routes over 2000 points."""
    study: Study = make_study()
    participant = make_participant(study)
    route = [{"lat": 38.7, "lon": -9.1, "t": "2026-12-09T06:00:00Z", "acc": None}]
    weather = {
        "temperature_c": 18.5,
        "precipitation_mm": 0.0,
        "wind_kmh": 4.0,
        "weather_code": 1,
        "source": "open-meteo",
        "fetched_at": "2026-12-09T06:01:00Z",
    }
    entry = Entry(
        participant_id=participant.id,
        entry_type=EntryType.PHOTO,
        content_sha256="b" * 64,
        recorded_at=datetime.now(UTC),
        route=route,
        weather=weather,
        from_gallery=True,
        captured_at=datetime.now(UTC),
    )
    session.add(entry)
    session.commit()
    session.refresh(entry)

    assert entry.route == route
    assert entry.weather == weather
    assert entry.from_gallery is True
    assert entry.captured_at is not None

    invalid = Entry(
        participant_id=participant.id,
        entry_type=EntryType.PHOTO,
        content_sha256="c" * 64,
        recorded_at=datetime.now(UTC),
        route=[{"lat": 0, "lon": 0, "t": "2026-12-09T06:00:00Z", "acc": None}] * 2001,
    )
    session.add(invalid)
    with pytest.raises(IntegrityError):
        session.flush()


def test_activity_track_route_defaults_to_false(session: Session, make_study) -> None:
    """Ensure new Activity rows default track_route to False in the database."""
    study: Study = make_study()
    activity = Activity(
        study_id=study.id,
        title="Walk",
        entry_types=["text"],
        prompts_per_day=1,
        window_start="09:00",
        window_end="10:00",
        min_gap_minutes=0,
        expected_minutes=5,
    )
    session.add(activity)
    session.commit()
    assert activity.track_route is False


def test_activity_template_name_is_case_insensitive_per_owner(
    session: Session, make_user
) -> None:
    """Enforce case-insensitive unique template names per owner while allowing reuse across owners."""
    owner: UserAccount = make_user()
    another_owner: UserAccount = make_user(email="another@example.org")
    template = ActivityTemplate(
        owner_user_id=owner.id,
        name="Morning walk",
        payload={"title": "Walk", "entry_types": ["text"]},
    )
    session.add(template)
    session.commit()
    session.refresh(template)
    assert template.payload["title"] == "Walk"

    session.add(
        ActivityTemplate(
            owner_user_id=owner.id,
            name="MORNING WALK",
            payload={"title": "Other", "entry_types": ["text"]},
        )
    )
    with pytest.raises(IntegrityError):
        session.flush()
    session.rollback()

    session.add(
        ActivityTemplate(
            owner_user_id=another_owner.id,
            name="MORNING WALK",
            payload={"title": "Other", "entry_types": ["text"]},
        )
    )
    session.commit()


def test_route_point_bounds_and_route_order_are_validated() -> None:
    """Validate GPS lat/lon/acc bounds, UTC timestamps, monotonic ordering, and <=2000 length."""
    point = RoutePoint(
        lat=90,
        lon=-180,
        t=datetime(2026, 12, 9, tzinfo=UTC),
        acc=100_000,
    )
    assert point.lat == 90
    assert route_to_json([point])[0]["t"] == "2026-12-09T00:00:00Z"
    with pytest.raises(ValidationError):
        RoutePoint(lat=90.1, lon=0, t=datetime.now(UTC), acc=None)
    with pytest.raises(ValidationError):
        RoutePoint(lat=0, lon=180.1, t=datetime.now(UTC), acc=None)
    with pytest.raises(ValidationError):
        RoutePoint(lat=0, lon=0, t=datetime.now(UTC), acc=100_001)

    route_adapter = TypeAdapter(RouteIn)
    timestamp = datetime(2026, 12, 9, tzinfo=UTC)
    assert len(
        route_adapter.validate_python(
            [
                {"lat": 0, "lon": 0, "t": timestamp, "acc": None},
                {
                    "lat": 1,
                    "lon": 1,
                    "t": timestamp + timedelta(seconds=1),
                    "acc": None,
                },
            ]
        )
    ) == 2
    with pytest.raises(ValidationError):
        route_adapter.validate_python(
            [
                {
                    "lat": 0,
                    "lon": 0,
                    "t": timestamp + timedelta(seconds=1),
                    "acc": None,
                },
                {"lat": 1, "lon": 1, "t": timestamp, "acc": None},
            ]
        )
    with pytest.raises(ValidationError):
        route_adapter.validate_python(
            [{"lat": 0, "lon": 0, "t": "2026-12-09T06:00:00", "acc": None}]
        )
    with pytest.raises(ValidationError):
        route_adapter.validate_python(
            [{"lat": 0, "lon": 0, "t": timestamp, "acc": None}] * 2001
        )


def test_weather_bounds_and_extra_fields_are_validated() -> None:
    """Reject out-of-range weather telemetry values and extra unexpected fields."""
    values = {
        "temperature_c": -90,
        "precipitation_mm": 1000,
        "wind_kmh": 500,
        "weather_code": 99,
        "source": "open-meteo",
        "fetched_at": "2026-12-09T06:00:00Z",
    }
    weather = Weather(**values)
    assert weather.weather_code == 99
    assert weather_to_json(weather)["source"] == "open-meteo"
    for key, value in (
        ("temperature_c", 70.1),
        ("precipitation_mm", -0.1),
        ("wind_kmh", 501),
        ("weather_code", 100),
    ):
        with pytest.raises(ValidationError):
            Weather(**{**values, key: value})
    with pytest.raises(ValidationError):
        Weather(**{**values, "unexpected": True})


def test_entry_submit_accepts_legacy_payload_and_defaults_route_capture() -> None:
    """Keep EntrySubmitRequest backwards-compatible when Wave 3 fields are omitted."""
    payload = EntrySubmitRequest(
        id=uuid.uuid4(),
        activity_id=uuid.uuid4(),
        entry_type=EntryType.TEXT,
        content_sha256="d" * 64,
        recorded_at=datetime.now(UTC),
    )
    assert payload.route is None
    assert payload.weather is None
    assert payload.from_gallery is False
    assert payload.captured_at is None


def test_activity_create_defaults_track_route_to_false() -> None:
    """Ensure ActivityCreate defaults track_route to False when omitted by older clients."""
    activity = ActivityCreate(
        title="Walk",
        entry_types=[EntryType.TEXT],
        prompts_per_day=1,
        window_start="09:00",
        window_end="10:00",
        min_gap_minutes=0,
        expected_minutes=5,
    )
    assert activity.track_route is False
