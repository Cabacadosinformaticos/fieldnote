"""Tests for streamed ZIP export (BK-004): chunked streaming, ZIP_STORED media and NoSuchKey."""

import csv
import io
import uuid
import zipfile
from collections.abc import Iterator
from datetime import UTC, datetime, time

from botocore.exceptions import ClientError
from sqlalchemy.orm import Session

from app.models import Activity, Entry, MediaObject, Participant, Study
from app.models.enums import EntryType, MediaStatus
from app.services import storage
from app.services.export import build_export


class _FakeStreamingBody:
    """Mimics boto3 StreamingBody with iter_chunks and close tracking."""

    def __init__(self, payload: bytes) -> None:
        self._payload = payload
        self.closed = False

    def iter_chunks(self, chunk_size: int = 1024) -> Iterator[bytes]:
        """Yield fixed-size slices to simulate chunked S3 reads."""
        for offset in range(0, len(self._payload), chunk_size):
            yield self._payload[offset : offset + chunk_size]

    def close(self) -> None:
        """Record whether the exporter closed the stream (even on errors)."""
        self.closed = True


def _make_activity(session: Session, study: Study) -> Activity:
    """Create a video+photo activity for streaming export tests."""
    activity = Activity(
        study_id=study.id,
        title="Video diary",
        entry_types=[EntryType.VIDEO.value, EntryType.PHOTO.value],
        prompts_per_day=1,
        window_start=time(8, 0),
        window_end=time(20, 0),
        min_gap_minutes=30,
        expected_minutes=3,
    )
    session.add(activity)
    session.commit()
    return activity


def _make_entry(
    session: Session, participant: Participant, activity: Activity, entry_type: EntryType
) -> Entry:
    """Create a minimal media entry for build_export."""
    entry = Entry(
        participant_id=participant.id,
        activity_id=activity.id,
        entry_type=entry_type,
        content_sha256="a" * 64,
        recorded_at=datetime(2026, 1, 5, 9, 0, tzinfo=UTC),
        received_at=datetime(2026, 1, 5, 9, 0, 5, tzinfo=UTC),
    )
    session.add(entry)
    session.commit()
    return entry


def _make_media(
    session: Session,
    entry: Entry,
    *,
    mime_type: str,
    size_bytes: int = 16,
    status: MediaStatus = MediaStatus.PROCESSED,
) -> MediaObject:
    """Attach a processed MediaObject to the entry."""
    media = MediaObject(
        entry_id=entry.id,
        object_key=f"entries/{entry.participant_id}/{entry.id}/{uuid.uuid4()}",
        mime_type=mime_type,
        size_bytes=size_bytes,
        sha256="b" * 64,
        status=status,
    )
    session.add(media)
    session.commit()
    return media


def test_five_mib_media_streams_in_multiple_chunks_with_zip_stored(
    session: Session, make_study, make_participant, monkeypatch
) -> None:
    """Stream a 5 MiB video without buffering or HEAD requests, storing media uncompressed and CSVs deflated."""
    study = make_study(title="Streamed video study")
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)
    entry = _make_entry(session, participant, activity, EntryType.VIDEO)
    # 5 MiB is large enough to span multiple stream chunks without slowing down pytest.
    payload = bytes(range(256)) * (5 * 1024 * 1024 // 256)
    media = _make_media(session, entry, mime_type="video/mp4", size_bytes=len(payload))
    fake_body = _FakeStreamingBody(payload)

    def _forbid_head(_key: str) -> bool:
        raise AssertionError("export must not issue per-file HEAD checks")

    def _open(key: str) -> _FakeStreamingBody:
        assert key == media.object_key
        return fake_body

    monkeypatch.setattr(storage, "object_exists", _forbid_head)
    monkeypatch.setattr(storage, "open_object", _open)

    built = build_export(
        session,
        study.id,
        include_media=True,
        media_types=[EntryType.VIDEO],
        include_csv=True,
    )

    chunks: list[bytes] = []
    # Pull the generator step by step to prove chunks arrive before the archive completes.
    for chunk in built.chunks:
        assert isinstance(chunk, bytes)
        assert len(chunk) > 0
        chunks.append(chunk)

    assert len(chunks) > 5
    assert fake_body.closed is True

    raw_zip = b"".join(chunks)
    with zipfile.ZipFile(io.BytesIO(raw_zip)) as archive:
        assert archive.testzip() is None
        video_path = f"media/video/{entry.id}.mp4"
        assert archive.getinfo(video_path).compress_type == zipfile.ZIP_STORED
        assert archive.getinfo("entries.csv").compress_type == zipfile.ZIP_DEFLATED
        assert archive.getinfo("study_answers.csv").compress_type == zipfile.ZIP_DEFLATED
        assert archive.getinfo("README.txt").compress_type == zipfile.ZIP_DEFLATED
        assert archive.read(video_path) == payload


def test_nosuchkey_during_streaming_writes_valid_zip_with_indisponiveis_at_end(
    session: Session, make_study, make_participant, monkeypatch
) -> None:
    """If an S3 object disappears mid-stream (NoSuchKey), skip it cleanly and append indisponiveis.csv."""
    study = make_study(title="Partial media study")
    participant = make_participant(study, alias="P01")
    activity = _make_activity(session, study)
    entry = _make_entry(session, participant, activity, EntryType.PHOTO)
    present = _make_media(session, entry, mime_type="image/jpeg")
    missing = _make_media(session, entry, mime_type="image/jpeg")

    def _forbid_head(_key: str) -> bool:
        raise AssertionError("export must not issue per-file HEAD checks")

    def _open(key: str) -> _FakeStreamingBody:
        if key == present.object_key:
            return _FakeStreamingBody(b"jpeg-bytes")
        raise ClientError(
            {"Error": {"Code": "NoSuchKey", "Message": "The specified key does not exist."}},
            "GetObject",
        )

    monkeypatch.setattr(storage, "object_exists", _forbid_head)
    monkeypatch.setattr(storage, "open_object", _open)

    built = build_export(
        session,
        study.id,
        include_media=True,
        media_types=[EntryType.PHOTO],
        include_csv=True,
    )
    raw_zip = b"".join(built.chunks)

    with zipfile.ZipFile(io.BytesIO(raw_zip)) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert names[-2:] == ["media/indisponiveis.csv", "README.txt"]
        assert f"media/photo/{entry.id}.jpg" in names
        assert f"media/photo/{entry.id}-2.jpg" not in names
        assert archive.getinfo(f"media/photo/{entry.id}.jpg").compress_type == zipfile.ZIP_STORED
        assert archive.getinfo("media/indisponiveis.csv").compress_type == zipfile.ZIP_DEFLATED
        assert archive.read(f"media/photo/{entry.id}.jpg") == b"jpeg-bytes"

        entry_rows = list(csv.DictReader(io.StringIO(archive.read("entries.csv").decode())))
        assert entry_rows[0]["media_file"] == f"media/photo/{entry.id}.jpg"

        rows = list(csv.DictReader(io.StringIO(archive.read("media/indisponiveis.csv").decode())))
        assert len(rows) == 1
        assert rows[0] == {
            "entry_id": str(entry.id),
            "media_id": str(missing.id),
            "tipo": "photo",
            "motivo": "ficheiro em falta",
        }
